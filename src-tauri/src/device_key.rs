//! This computer's own key for decisions that only a person may release - money first (spec section 5.2, owner
//! 12-12: "денежные подтверждения через ключ устройства под Touch ID"). The private key never leaves the machine:
//! it lives in the macOS Keychain, and every signature asks the person first (Touch ID, or the Mac's password when
//! there is no finger reader). The gateway holds only the public key, in this device's session.
//!
//! An agent, the terminal or MCP has no such key, so it cannot release money even with the app's sign-in.
//! The text that is signed is built HERE from the decision's fields with a fresh one-time number and the time, so
//! the window cannot have any other text signed.
//!
//! key_kind "keychain": a software P-256 key in the Keychain behind the person's check. With a Developer ID
//! signature (spec step 8) the same doors take a Secure Enclave key ("secure_enclave").

use base64::Engine;
use p256::ecdsa::{signature::Signer, Signature, SigningKey};
use p256::pkcs8::{DecodePrivateKey, EncodePrivateKey, EncodePublicKey};
use rand_core::{OsRng, RngCore};
use serde::Serialize;

const SERVICE: &str = "io.imperal.webbee.device-key";
pub const KEY_KIND: &str = "keychain";
pub const PREFIX: &str = "imperal-decide-v1";

fn b64() -> base64::engine::GeneralPurpose {
    base64::engine::general_purpose::STANDARD
}

fn account_slot(account: &str) -> String {
    let a: String = account.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-').take(80).collect();
    if a.is_empty() { "default".to_string() } else { a }
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn load_or_create(account: &str) -> Result<SigningKey, String> {
    let entry = keyring::Entry::new(SERVICE, &account_slot(account)).map_err(|e| e.to_string())?;
    // a new key only when there is none: a refused or unanswered keychain window must not replace this Mac's key
    // (the server would take the new one for a second device and ask for approval)
    match entry.get_password() {
        Ok(stored) => {
            if let Ok(der) = b64().decode(stored.trim()) {
                if let Ok(k) = SigningKey::from_pkcs8_der(&der) {
                    return Ok(k);
                }
            }
            // an unreadable record cannot sign anything: it is replaced below
        }
        Err(keyring::Error::NoEntry) => {}
        Err(e) => {
            return Err(format!(
                "The keychain did not give this device's key ({}). Nothing was signed - allow access and try again.",
                e
            ))
        }
    }
    let key = SigningKey::random(&mut OsRng);
    let der = key.to_pkcs8_der().map_err(|e| e.to_string())?;
    entry.set_password(&b64().encode(der.as_bytes())).map_err(|e| e.to_string())?;
    Ok(key)
}

#[cfg(any(target_os = "ios", target_os = "android"))]
fn load_or_create(_account: &str) -> Result<SigningKey, String> {
    Err("device keys are not on this platform yet".into())
}

/// The exact text a decision's signature covers (the gateway builds the same and checks it).
pub fn decision_text(confirmation_id: &str, action: &str, decision: &str, nonce: &str, ts: u64) -> String {
    format!("{}\n{}\n{}\n{}\n{}\n{}", PREFIX, confirmation_id, action, decision, nonce, ts)
}

/// Ask the person: Touch ID, or the Mac's password. Ok(()) only when they confirmed.
#[cfg(target_os = "macos")]
fn ask_person_blocking(reason: &str) -> Result<(), String> {
    use objc2::runtime::Bool;
    use objc2_foundation::{NSError, NSString};
    use objc2_local_authentication::{LAContext, LAPolicy};
    use std::sync::{mpsc, Mutex};

    let (tx, rx) = mpsc::channel::<Result<(), String>>();
    let tx = Mutex::new(Some(tx));
    let reason = NSString::from_str(reason);
    let block = block2::RcBlock::new(move |ok: Bool, err: *mut NSError| {
        let res = if ok.as_bool() {
            Ok(())
        } else if err.is_null() {
            Err("not confirmed".to_string())
        } else {
            Err(unsafe { (*err).localizedDescription() }.to_string())
        };
        if let Some(t) = tx.lock().ok().and_then(|mut g| g.take()) {
            let _ = t.send(res);
        }
    });
    // the context stays alive on this thread until the person answered
    let ctx = unsafe { LAContext::new() };
    unsafe {
        // the owner's own check of the Mac: the finger when there is a reader, else the password
        ctx.evaluatePolicy_localizedReason_reply(LAPolicy::DeviceOwnerAuthentication, &reason, &block);
    }
    let res = rx
        .recv_timeout(std::time::Duration::from_secs(180))
        .unwrap_or_else(|_| Err("the check timed out".to_string()));
    drop(ctx);
    res
}

#[cfg(target_os = "macos")]
async fn ask_person(reason: &str) -> Result<(), String> {
    let reason = reason.to_string();
    tokio::task::spawn_blocking(move || ask_person_blocking(&reason))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(not(target_os = "macos"))]
async fn ask_person(_reason: &str) -> Result<(), String> {
    Err("the device check (Touch ID / Windows Hello) is not on this system yet".into())
}

/// Only this app's own pages may use the device key - never a remote page (the web panel opens in the main
/// window and may call app commands): a signature always starts here.
fn local_caller<R: tauri::Runtime>(webview: &tauri::Webview<R>) -> Result<(), String> {
    let url = webview.url().map_err(|e| e.to_string())?;
    if is_app_origin(url.scheme(), url.host_str().unwrap_or(""), url.port()) {
        Ok(())
    } else {
        Err("the device key answers only this app's own window".into())
    }
}

/// The app's own origin exactly - scheme, host and port (security review 12-13): tauri://localhost on macOS and
/// Linux, http(s)://tauri.localhost without a port on Windows, the dev server 127.0.0.1:1420 / localhost:1420 only
/// in a debug build.
pub fn is_app_origin(scheme: &str, host: &str, port: Option<u16>) -> bool {
    match (scheme, host, port) {
        ("tauri", "localhost", None) => true,
        ("http" | "https", "tauri.localhost", None) => cfg!(target_os = "windows"),
        ("http", "127.0.0.1" | "localhost", Some(1420)) => cfg!(debug_assertions),
        _ => false,
    }
}

/// The fields of a decision as they may be shown and signed: a strict alphabet, no spaces, line breaks, control
/// or invisible characters - so what is shown is exactly what is signed and no field can carry another.
fn plain_field(v: &str, extra: &[char], max: usize) -> Result<String, String> {
    if v.is_empty() || v.len() > max || !v.chars().all(|c| c.is_ascii_alphanumeric() || extra.contains(&c)) {
        return Err("this decision has a field that cannot be signed".into());
    }
    Ok(v.to_string())
}

/// What the system dialog says, built from the very values that are signed (never a text from the window).
pub fn dialog_text(action: &str, decision: &str, lang: &str) -> String {
    // the action exactly as it is signed (it is checked by `plain_field` first)
    let what = action;
    let ru = lang == "ru";
    let verb = match (decision, ru) {
        ("approve", true) => "разрешить",
        ("approve", false) => "allow",
        ("reject", true) => "отклонить",
        ("reject", false) => "reject",
        (_, true) => "ответить на",
        (_, false) => "answer",
    };
    if ru {
        format!("Webbee: {} «{}»", verb, what)
    } else {
        format!("Webbee: {} \"{}\"", verb, what)
    }
}

#[derive(Serialize)]
pub struct DevicePublicKey {
    /// SubjectPublicKeyInfo, DER, base64
    pub public_key: String,
    pub key_kind: String,
}

fn public_of(key: &SigningKey) -> Result<String, String> {
    let spki = key.verifying_key().to_public_key_der().map_err(|e| e.to_string())?;
    Ok(b64().encode(spki.as_bytes()))
}

/// This device's public key for `account` (made on first use). Nothing secret leaves.
#[tauri::command]
pub fn device_key_public<R: tauri::Runtime>(webview: tauri::Webview<R>, account: String) -> Result<DevicePublicKey, String> {
    local_caller(&webview)?;
    let key = load_or_create(&account)?;
    Ok(DevicePublicKey { public_key: public_of(&key)?, key_kind: KEY_KIND.to_string() })
}

#[derive(Serialize)]
pub struct RegistrationProof {
    pub public_key: String,
    pub key_kind: String,
    /// signature over "imperal-device-key-v1\n{challenge}\n{public_key}"
    pub proof: String,
}

/// Linking this Mac for approvals: the person confirms with Touch ID, then the key signs the gateway's one-time
/// challenge - so a bare sign-in (an agent holding the app's token) cannot attach a key of its own.
#[tauri::command]
pub async fn device_key_register_proof<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    account: String,
    challenge: String,
    lang: String,
) -> Result<RegistrationProof, String> {
    local_caller(&webview)?;
    let ch = challenge.trim().to_string();
    if ch.len() < 16 || ch.len() > 200 || !ch.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("not a challenge of the gateway".into());
    }
    let reason = if lang == "ru" {
        "Webbee: подключить этот Mac для подтверждений".to_string()
    } else {
        "Webbee: link this Mac for approvals".to_string()
    };
    ask_person(&reason).await?;
    let key = load_or_create(&account)?;
    let public_key = public_of(&key)?;
    let text = format!("imperal-device-key-v1\n{}\n{}", ch, public_key);
    let sig: Signature = key.sign(text.as_bytes());
    Ok(RegistrationProof { public_key, key_kind: KEY_KIND.to_string(), proof: b64().encode(sig.to_der().as_bytes()) })
}

#[derive(Serialize)]
pub struct DecisionAssertion {
    /// ECDSA P-256 SHA-256 signature, DER, base64, over `decision_text(...)`
    pub device_assertion: String,
    pub nonce: String,
    pub ts: u64,
    pub key_kind: String,
}

/// Sign one decision after the person confirmed it with Touch ID (or the Mac's password). The dialog names the
/// same action and decision that are signed.
#[tauri::command(rename_all = "snake_case")]
pub async fn device_key_sign_decision<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    account: String,
    confirmation_id: String,
    action: String,
    decision: String,
    lang: String,
) -> Result<DecisionAssertion, String> {
    local_caller(&webview)?;
    let cid = plain_field(&confirmation_id, &['_', '-'], 128)?;
    let action = plain_field(&action, &['_', '-', '.'], 120)?;
    let decision = decision.as_str();
    if !matches!(decision, "approve" | "reject" | "answer") {
        return Err("nothing to sign".into());
    }
    let decision = decision.to_string();
    ask_person(&dialog_text(&action, &decision, &lang)).await?;
    let key = load_or_create(&account)?;
    let mut raw = [0u8; 16];
    OsRng.fill_bytes(&mut raw);
    let nonce = hex::encode(raw);
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let text = decision_text(&cid, &action, &decision, &nonce, ts);
    let sig: Signature = key.sign(text.as_bytes());
    Ok(DecisionAssertion {
        device_assertion: b64().encode(sig.to_der().as_bytes()),
        nonce,
        ts,
        key_kind: KEY_KIND.to_string(),
    })
}

/// The exact text an approval of another device's waiting key covers (gateway device_keys.py builds the same).
pub fn approve_text(pending_id: &str, public_key: &str, nonce: &str, ts: u64) -> String {
    format!("imperal-device-key-approve-v1\n{}\n{}\n{}\n{}", pending_id, public_key, nonce, ts)
}

/// The waiting key as it may be signed: base64 of its SubjectPublicKeyInfo, nothing else.
fn waiting_key_field(v: &str) -> Result<String, String> {
    let v = v.trim();
    if v.len() < 40 || v.len() > 400 || !v.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '/' | '=')) {
        return Err("this is not a device key that can be approved".into());
    }
    Ok(v.to_string())
}

/// Approve another device's waiting key from this Mac (owner 12-18: the security center approves in place): the
/// person confirms with Touch ID, then this Mac's own key signs the waiting key's id and public key. The dialog
/// names the end of that public key, the same value that is signed (never a name from the window).
#[tauri::command(rename_all = "snake_case")]
pub async fn device_key_sign_approve<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    account: String,
    pending_id: String,
    public_key: String,
    lang: String,
) -> Result<DecisionAssertion, String> {
    local_caller(&webview)?;
    let pid = plain_field(pending_id.trim(), &['_', '-'], 128)?;
    let waiting = waiting_key_field(&public_key)?;
    let tail: String = waiting.trim_end_matches('=').chars().rev().take(8).collect::<Vec<_>>().into_iter().rev().collect();
    let reason = if lang == "ru" {
        format!("Webbee: одобрить ключ нового устройства …{}", tail)
    } else {
        format!("Webbee: approve the new device's key …{}", tail)
    };
    ask_person(&reason).await?;
    let key = load_or_create(&account)?;
    let mut raw = [0u8; 16];
    OsRng.fill_bytes(&mut raw);
    let nonce = hex::encode(raw);
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let sig: Signature = key.sign(approve_text(&pid, &waiting, &nonce, ts).as_bytes());
    Ok(DecisionAssertion {
        device_assertion: b64().encode(sig.to_der().as_bytes()),
        nonce,
        ts,
        key_kind: KEY_KIND.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_approval_signs_the_waiting_keys_id_and_key_only() {
        assert_eq!(
            approve_text("pk_1", "MFkw", "abcd", 1_797_000_000),
            "imperal-device-key-approve-v1\npk_1\nMFkw\nabcd\n1797000000"
        );
        assert!(waiting_key_field("not a key\nwith a line").is_err());
        assert!(waiting_key_field("short").is_err());
        let key = SigningKey::random(&mut OsRng);
        assert!(waiting_key_field(&public_of(&key).unwrap()).is_ok());
    }
    use p256::ecdsa::{signature::Verifier, VerifyingKey};
    use p256::pkcs8::DecodePublicKey;

    #[test]
    fn a_signed_decision_verifies_with_the_public_key_and_nothing_else() {
        let key = SigningKey::random(&mut OsRng);
        let text = decision_text("cf_1", "billing.pay", "approve", "abcd", 1_797_000_000);
        assert_eq!(text, "imperal-decide-v1\ncf_1\nbilling.pay\napprove\nabcd\n1797000000");
        let sig: Signature = key.sign(text.as_bytes());
        let der = sig.to_der();
        let spki = key.verifying_key().to_public_key_der().unwrap();
        let vk = VerifyingKey::from_public_key_der(spki.as_bytes()).unwrap();
        let back = Signature::from_der(der.as_bytes()).unwrap();
        assert!(vk.verify(text.as_bytes(), &back).is_ok());
        let other = decision_text("cf_1", "billing.pay", "reject", "abcd", 1_797_000_000);
        assert!(vk.verify(other.as_bytes(), &back).is_err());
    }

    #[test]
    fn the_key_survives_its_own_encoding() {
        let key = SigningKey::random(&mut OsRng);
        let der = key.to_pkcs8_der().unwrap();
        let again = SigningKey::from_pkcs8_der(der.as_bytes()).unwrap();
        assert_eq!(key.verifying_key(), again.verifying_key());
        assert_eq!(account_slot("imp_u_tE-J9c_NxX"), "imp_u_tE-J9c_NxX");
        assert_eq!(account_slot("../x y"), "xy");
    }

    #[test]
    fn the_dialog_names_what_is_signed_and_nothing_from_outside() {
        assert_eq!(dialog_text("billing.pay_invoice", "approve", "ru"), "Webbee: разрешить «billing.pay_invoice»");
        assert!(plain_field("billing.pay_invoice", &['_', '-', '.'], 120).is_ok());
        assert!(plain_field("x\ny", &['_', '-', '.'], 120).is_err());
        assert!(plain_field("pay\u{202e}eci", &['_', '-', '.'], 120).is_err());
        assert!(plain_field("a b", &['_', '-', '.'], 120).is_err());
        assert!(plain_field("", &['_'], 10).is_err());
        assert!(plain_field(&"a".repeat(121), &['_'], 120).is_err());
    }

    #[test]
    fn only_the_apps_own_origin_may_sign() {
        assert!(is_app_origin("tauri", "localhost", None));
        assert!(!is_app_origin("tauri", "localhost", Some(8080)));
        assert!(!is_app_origin("https", "panel.imperal.io", None));
        assert!(!is_app_origin("https", "tauri.localhost.evil.com", None));
        assert!(!is_app_origin("http", "localhost", Some(3000)));
        assert_eq!(is_app_origin("http", "tauri.localhost", None), cfg!(target_os = "windows"));
    }
}
