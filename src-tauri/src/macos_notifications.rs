// Webbee Desktop — Native macOS UserNotifications.framework bridge
//
// Sends notifications directly through `UNUserNotificationCenter` so macOS displays
// the authentic Webbee Desktop app icon (from the `.app` bundle) instead of
// `osascript` / Script Editor, and routes notification clicks straight back into
// the main Webbee window and the originating conversation or agent session.

use serde::{Deserialize, Serialize};
use std::sync::{Mutex, OnceLock};
use tauri::AppHandle;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct NotificationClickPayload {
    pub conversation_id: Option<String>,
    pub agent_id: Option<String>,
    pub kind: Option<String>,
}

static PENDING_CLICK: OnceLock<Mutex<Option<NotificationClickPayload>>> = OnceLock::new();

fn pending_click_store() -> &'static Mutex<Option<NotificationClickPayload>> {
    PENDING_CLICK.get_or_init(|| Mutex::new(None))
}

pub fn record_pending_click(payload: NotificationClickPayload) {
    if let Ok(mut guard) = pending_click_store().lock() {
        *guard = Some(payload);
    }
}

pub fn take_pending_click() -> Option<NotificationClickPayload> {
    pending_click_store()
        .lock()
        .ok()
        .and_then(|mut guard| guard.take())
}

#[cfg(target_os = "macos")]
mod macos_impl {
    use super::{record_pending_click, NotificationClickPayload};
    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, Bool, NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{define_class, AnyThread, DefinedClass};
    use objc2_foundation::{ns_string, NSBundle, NSDictionary, NSError, NSString};
    use objc2_user_notifications::{
        UNAuthorizationOptions, UNMutableNotificationContent, UNNotification,
        UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse,
        UNUserNotificationCenter, UNUserNotificationCenterDelegate,
    };
    use std::sync::OnceLock;
    use tauri::{AppHandle, Emitter, Manager};
    use uuid::Uuid;

    struct DelegateIvars {
        app: AppHandle,
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[name = "WebbeeNotificationCenterDelegate"]
        #[ivars = DelegateIvars]
        struct WebbeeNotificationDelegate;

        unsafe impl NSObjectProtocol for WebbeeNotificationDelegate {}

        unsafe impl UNUserNotificationCenterDelegate for WebbeeNotificationDelegate {
            #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
            fn will_present_notification(
                &self,
                _center: &UNUserNotificationCenter,
                _notification: &UNNotification,
                completion_handler: &block2::DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
            ) {
                // Show banner + list entry even when Webbee Desktop is foregrounded.
                // Sound is handled separately by Webbee's canonical chime setting.
                let opts = UNNotificationPresentationOptions::Banner
                    | UNNotificationPresentationOptions::List;
                completion_handler.call((opts,));
            }

            #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
            fn did_receive_notification_response(
                &self,
                _center: &UNUserNotificationCenter,
                response: &UNNotificationResponse,
                completion_handler: &block2::DynBlock<dyn Fn()>,
            ) {
                let app = self.ivars().app.clone();
                let payload = extract_payload_from_response(response);
                handle_notification_activation(&app, payload);
                completion_handler.call(());
            }
        }
    );

    impl WebbeeNotificationDelegate {
        fn new(app: AppHandle) -> Retained<Self> {
            let this = Self::alloc().set_ivars(DelegateIvars { app });
            unsafe { objc2::msg_send![super(this), init] }
        }
    }

    // `UNUserNotificationCenter.delegate` is weak, so we retain the delegate for the app lifetime.
    // Safety: Objective-C delegate object is created once and called by UserNotifications framework.
    struct RetainedDelegate(Retained<WebbeeNotificationDelegate>);
    unsafe impl Send for RetainedDelegate {}
    unsafe impl Sync for RetainedDelegate {}

    static DELEGATE_CELL: OnceLock<RetainedDelegate> = OnceLock::new();
    static AUTH_REQUESTED: OnceLock<()> = OnceLock::new();

    /// Returns true only when the current process runs inside a proper `.app` bundle
    /// with a bundle identifier. Calling `UNUserNotificationCenter::currentNotificationCenter()`
    /// from an unbundled binary (e.g. `cargo test` or bare CLI binary) throws an
    /// Objective-C `NSInternalInconsistencyException`.
    pub fn has_app_bundle() -> bool {
        let bundle = NSBundle::mainBundle();
        bundle
            .bundleIdentifier()
            .map(|id| !id.to_string().trim().is_empty())
            .unwrap_or(false)
    }

    fn extract_dict_string(dict: &NSDictionary, key: &NSString) -> Option<String> {
        let obj: Retained<AnyObject> = dict.objectForKey(key)?;
        if let Ok(ns_str) = obj.downcast::<NSString>() {
            let s = ns_str.to_string();
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
        None
    }

    fn extract_payload_from_response(response: &UNNotificationResponse) -> NotificationClickPayload {
        let notification = response.notification();
        let request = notification.request();
        let content = request.content();
        let user_info = content.userInfo();

        let conversation_id = extract_dict_string(&user_info, ns_string!("conversation_id"));
        let agent_id = extract_dict_string(&user_info, ns_string!("agent_id"));
        let kind = extract_dict_string(&user_info, ns_string!("kind"));

        NotificationClickPayload {
            conversation_id,
            agent_id,
            kind,
        }
    }

    fn handle_notification_activation(app: &AppHandle, payload: NotificationClickPayload) {
        if let Some(win) = app.get_webview_window(crate::desktop::MAIN_WINDOW_LABEL) {
            let _ = win.unminimize();
            let _ = win.show();
            let _ = win.set_focus();
        }
        record_pending_click(payload.clone());
        let _ = app.emit("notification-clicked", payload);
    }

    fn request_authorization_once(center: &UNUserNotificationCenter) {
        AUTH_REQUESTED.get_or_init(|| {
            let opts = UNAuthorizationOptions::Alert
                | UNAuthorizationOptions::Badge
                | UNAuthorizationOptions::Sound;
            let block = RcBlock::new(|_granted: Bool, _err: *mut NSError| {});
            center.requestAuthorizationWithOptions_completionHandler(opts, &block);
        });
    }

    pub fn init(app: AppHandle) {
        if !has_app_bundle() {
            return;
        }
        let center = UNUserNotificationCenter::currentNotificationCenter();
        let holder = DELEGATE_CELL.get_or_init(|| RetainedDelegate(WebbeeNotificationDelegate::new(app)));
        let proto: &ProtocolObject<dyn UNUserNotificationCenterDelegate> =
            ProtocolObject::from_ref(&*holder.0);
        center.setDelegate(Some(proto));
        request_authorization_once(&center);
    }

    pub fn send_notification(
        app: &AppHandle,
        title: &str,
        body: &str,
        conversation_id: Option<&str>,
        agent_id: Option<&str>,
        kind: Option<&str>,
    ) -> Result<bool, String> {
        if !has_app_bundle() {
            return Ok(false);
        }

        // Ensure delegate and authorization are wired even if called before setup finished.
        init(app.clone());

        let center = UNUserNotificationCenter::currentNotificationCenter();
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(title));
        content.setBody(&NSString::from_str(body));

        let thread_id = conversation_id
            .filter(|s| !s.trim().is_empty())
            .or_else(|| agent_id.filter(|s| !s.trim().is_empty()));
        if let Some(tid) = thread_id {
            content.setThreadIdentifier(&NSString::from_str(tid));
        }

        let mut keys: Vec<&NSString> = Vec::new();
        let mut owned_vals: Vec<Retained<NSString>> = Vec::new();
        if let Some(cid) = conversation_id.map(str::trim).filter(|s| !s.is_empty()) {
            keys.push(ns_string!("conversation_id"));
            owned_vals.push(NSString::from_str(cid));
        }
        if let Some(aid) = agent_id.map(str::trim).filter(|s| !s.is_empty()) {
            keys.push(ns_string!("agent_id"));
            owned_vals.push(NSString::from_str(aid));
        }
        if let Some(k) = kind.map(str::trim).filter(|s| !s.is_empty()) {
            keys.push(ns_string!("kind"));
            owned_vals.push(NSString::from_str(k));
        }

        if !keys.is_empty() {
            let val_refs: Vec<&NSString> = owned_vals.iter().map(|v| &**v).collect();
            let typed_dict: Retained<NSDictionary<NSString, NSString>> =
                NSDictionary::from_slices(&keys, &val_refs);
            // SAFETY: NSDictionary<NSString, NSString> is toll-free layout-compatible with NSDictionary<AnyObject, AnyObject>.
            let untyped_ptr: *mut NSDictionary = Retained::into_raw(typed_dict).cast();
            let untyped_dict: Retained<NSDictionary> =
                unsafe { Retained::from_raw(untyped_ptr).expect("non-null NSDictionary") };
            unsafe {
                content.setUserInfo(&untyped_dict);
            }
        }

        let req_id = NSString::from_str(&format!("webbee-notif-{}", Uuid::new_v4()));
        let request =
            UNNotificationRequest::requestWithIdentifier_content_trigger(&req_id, &content, None);

        let completion = RcBlock::new(|err: *mut NSError| {
            if !err.is_null() {
                let err_ref = unsafe { &*err };
                eprintln!("[notifications] UNUserNotificationCenter delivery error: {:?}", err_ref);
            }
        });
        center.addNotificationRequest_withCompletionHandler(&request, Some(&completion));
        Ok(true)
    }
}

#[cfg(target_os = "macos")]
pub fn init(app: AppHandle) {
    macos_impl::init(app);
}

#[cfg(not(target_os = "macos"))]
pub fn init(_app: AppHandle) {}

#[cfg(target_os = "macos")]
pub fn send_notification(
    app: &AppHandle,
    title: &str,
    body: &str,
    conversation_id: Option<&str>,
    agent_id: Option<&str>,
    kind: Option<&str>,
) -> Result<bool, String> {
    macos_impl::send_notification(app, title, body, conversation_id, agent_id, kind)
}

#[cfg(not(target_os = "macos"))]
pub fn send_notification(
    _app: &AppHandle,
    _title: &str,
    _body: &str,
    _conversation_id: Option<&str>,
    _agent_id: Option<&str>,
    _kind: Option<&str>,
) -> Result<bool, String> {
    Ok(false)
}

#[tauri::command]
pub fn take_pending_notification_click() -> Option<NotificationClickPayload> {
    take_pending_click()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_pending_click_store_roundtrip() {
        let payload = NotificationClickPayload {
            conversation_id: Some("conv_42".to_string()),
            agent_id: None,
            kind: Some("reply".to_string()),
        };
        record_pending_click(payload.clone());
        assert_eq!(take_pending_click(), Some(payload));
        assert_eq!(take_pending_click(), None);
    }
}
