//! Native Embedded Browser Child WebView & Real Agent Browser Control (#17).
//!
//! Creates a real native child WebView (`WKWebView` on macOS, `WebView2` on Windows,
//! `WebKitGTK` on Linux) attached directly inside the `main` window at the exact
//! logical bounds of the right-hand browser sidebar stage:
//! - Completely bypasses `X-Frame-Options` / `CSP frame-ancestors` (no white screen).
//! - Intercepts `target="_blank"` / `window.open` (`on_new_window`) and navigates inside
//!   the same embedded child WebView instead of redirecting to the OS system browser.
//! - Strictly lazy: the child WebView is created ONLY when opened and destroyed via
//!   `wv.close()` immediately on close (zero idle RAM/CPU/GPU footprint).
//! - Exposes real live agent control (`browser_open`, `browser_navigate`, `browser_read`,
//!   `browser_click`, `browser_type`, `browser_scroll`, `browser_close`) so Webbee can
//!   drive the browser live while the user watches and can click "Take control" anytime.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{
    webview::NewWindowResponse, AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Rect,
    WebviewBuilder, WebviewUrl,
};
use tokio::sync::oneshot;
use url::Url;

pub const BROWSER_WEBVIEW_LABEL: &str = "desktop_browser";
pub const BROWSER_AGENT_TOOLS: &[&str] = &[
    "browser_open",
    "browser_navigate",
    "browser_read",
    "browser_click",
    "browser_type",
    "browser_scroll",
    "browser_close",
];

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct BrowserBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Default)]
struct BrowserRuntimeState {
    last_url: String,
    last_bounds: BrowserBounds,
    visible: bool,
}

static STATE: Mutex<Option<BrowserRuntimeState>> = Mutex::new(None);

fn with_state<R>(f: impl FnOnce(&mut BrowserRuntimeState) -> R) -> R {
    let mut guard = STATE.lock().unwrap_or_else(|e| e.into_inner());
    let st = guard.get_or_insert_with(BrowserRuntimeState::default);
    f(st)
}

pub fn is_browser_tool(tool: &str) -> bool {
    BROWSER_AGENT_TOOLS.iter().any(|t| *t == tool)
}

pub fn validate_http_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("URL cannot be empty".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    for blocked in [
        "javascript:",
        "data:",
        "vbscript:",
        "file:",
        "blob:",
        "about:",
        "chrome:",
        "tauri:",
        "ipc:",
    ] {
        if lower.starts_with(blocked) {
            return Err(format!("Blocked URL scheme: {blocked}"));
        }
    }
    let candidate = if lower.starts_with("http://") || lower.starts_with("https://") {
        trimmed.to_string()
    } else if lower.starts_with("localhost")
        || lower.starts_with("127.0.0.1")
        || lower.starts_with("0.0.0.0")
        || lower.starts_with("[::1]")
    {
        format!("http://{trimmed}")
    } else {
        format!("https://{trimmed}")
    };
    let parsed = Url::parse(&candidate).map_err(|e| format!("Invalid URL: {e}"))?;
    match parsed.scheme() {
        "http" | "https" => {}
        other => return Err(format!("Unsupported URL scheme: {other}")),
    }
    if parsed.host_str().is_none() {
        return Err("URL must include a hostname".to_string());
    }
    Ok(parsed)
}

fn sanitize_bounds(b: &BrowserBounds) -> (f64, f64, f64, f64) {
    let x = if b.x.is_finite() { b.x.max(0.0) } else { 0.0 };
    let y = if b.y.is_finite() { b.y.max(0.0) } else { 0.0 };
    let w = if b.width.is_finite() { b.width.max(1.0) } else { 480.0 };
    let h = if b.height.is_finite() { b.height.max(1.0) } else { 600.0 };
    (x, y, w, h)
}

fn ensure_or_navigate_child(
    app: &AppHandle,
    url: &Url,
    bounds: Option<&BrowserBounds>,
) -> Result<(), String> {
    let (x, y, w, h) = with_state(|st| {
        if let Some(b) = bounds {
            st.last_bounds = b.clone();
        }
        if st.last_bounds.width < 10.0 || st.last_bounds.height < 10.0 {
            st.last_bounds = BrowserBounds {
                x: 680.0,
                y: 96.0,
                width: 500.0,
                height: 680.0,
            };
        }
        st.last_url = url.to_string();
        st.visible = true;
        sanitize_bounds(&st.last_bounds)
    });

    if let Some(existing) = app.get_webview(BROWSER_WEBVIEW_LABEL) {
        let rect = Rect {
            position: LogicalPosition::new(x, y).into(),
            size: LogicalSize::new(w, h).into(),
        };
        let _ = existing.set_bounds(rect);
        let _ = existing.show();
        existing
            .navigate(url.clone())
            .map_err(|e| format!("Failed to navigate embedded browser: {e}"))?;
        let _ = app.emit(
            "desktop-browser-navigated",
            json!({ "url": url.as_str() }),
        );
        return Ok(());
    }

    let main_win = app
        .get_window("main")
        .ok_or_else(|| "Main window is not available".to_string())?;

    let app_for_nav = app.clone();
    let app_for_new_win = app.clone();
    let app_for_load = app.clone();

    let builder = WebviewBuilder::new(BROWSER_WEBVIEW_LABEL, WebviewUrl::External(url.clone()))
        .auto_resize()
        .on_navigation(move |nav_url| {
            let scheme = nav_url.scheme();
            if scheme != "http" && scheme != "https" && scheme != "about" {
                return false;
            }
            if scheme == "http" || scheme == "https" {
                let s = nav_url.to_string();
                with_state(|st| {
                    st.last_url = s.clone();
                });
                let _ = app_for_nav.emit("desktop-browser-navigated", json!({ "url": s }));
            }
            true
        })
        .on_new_window(move |new_url, _features| {
            // Keep target="_blank" / window.open strictly inside our embedded browser WebView
            // instead of spawning the OS system browser.
            let scheme = new_url.scheme();
            if scheme == "http" || scheme == "https" {
                let s = new_url.to_string();
                with_state(|st| {
                    st.last_url = s.clone();
                });
                if let Some(wv) = app_for_new_win.get_webview(BROWSER_WEBVIEW_LABEL) {
                    let _ = wv.navigate(new_url);
                }
                let _ = app_for_new_win.emit("desktop-browser-navigated", json!({ "url": s }));
            }
            NewWindowResponse::Deny
        })
        .on_page_load(move |_wv, payload| {
            let phase = match payload.event() {
                tauri::webview::PageLoadEvent::Started => "started",
                tauri::webview::PageLoadEvent::Finished => "finished",
            };
            let u = payload.url().to_string();
            if payload.url().scheme() == "http" || payload.url().scheme() == "https" {
                with_state(|st| {
                    st.last_url = u.clone();
                });
            }
            let _ = app_for_load.emit(
                "desktop-browser-page-load",
                json!({ "phase": phase, "url": u }),
            );
        });

    main_win
        .add_child(builder, LogicalPosition::new(x, y), LogicalSize::new(w, h))
        .map_err(|e| format!("Failed to mount native embedded browser: {e}"))?;

    let _ = app.emit(
        "desktop-browser-navigated",
        json!({ "url": url.as_str() }),
    );
    Ok(())
}

async fn eval_json_in_browser(app: &AppHandle, js: &str, timeout_ms: u64) -> Result<Value, String> {
    let wv = app
        .get_webview(BROWSER_WEBVIEW_LABEL)
        .ok_or_else(|| "Embedded browser is not open. Call browser_open first.".to_string())?;

    let (tx, rx) = oneshot::channel::<String>();
    let tx_slot = std::sync::Arc::new(Mutex::new(Some(tx)));
    let tx_cb = tx_slot.clone();

    wv.eval_with_callback(js, move |res| {
        if let Ok(mut guard) = tx_cb.lock() {
            if let Some(sender) = guard.take() {
                let _ = sender.send(res);
            }
        }
    })
    .map_err(|e| format!("Browser script evaluation failed: {e}"))?;

    let raw = tokio::time::timeout(Duration::from_millis(timeout_ms), rx)
        .await
        .map_err(|_| "Timed out waiting for embedded browser response".to_string())?
        .map_err(|_| "Embedded browser callback channel closed".to_string())?;

    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(json!({ "ok": true }));
    }
    match serde_json::from_str::<Value>(trimmed) {
        Ok(Value::String(inner)) => Ok(serde_json::from_str::<Value>(&inner).unwrap_or(Value::String(inner))),
        Ok(v) => Ok(v),
        Err(_) => Ok(Value::String(trimmed.to_string())),
    }
}

#[tauri::command]
pub async fn desktop_browser_open(
    app: AppHandle,
    url: String,
    bounds: BrowserBounds,
) -> Result<Value, String> {
    let parsed = validate_http_url(&url)?;
    ensure_or_navigate_child(&app, &parsed, Some(&bounds))?;
    Ok(json!({ "ok": true, "url": parsed.as_str() }))
}

#[tauri::command]
pub async fn desktop_browser_set_bounds(
    app: AppHandle,
    bounds: BrowserBounds,
    visible: Option<bool>,
) -> Result<Value, String> {
    let (x, y, w, h) = with_state(|st| {
        st.last_bounds = bounds.clone();
        if let Some(v) = visible {
            st.visible = v;
        }
        sanitize_bounds(&st.last_bounds)
    });

    if let Some(wv) = app.get_webview(BROWSER_WEBVIEW_LABEL) {
        if visible == Some(false) {
            let _ = wv.hide();
        } else {
            let rect = Rect {
                position: LogicalPosition::new(x, y).into(),
                size: LogicalSize::new(w, h).into(),
            };
            wv.set_bounds(rect)
                .map_err(|e| format!("Failed to update browser bounds: {e}"))?;
            if visible == Some(true) {
                let _ = wv.show();
            }
        }
    }
    Ok(json!({ "ok": true }))
}

#[tauri::command]
pub async fn desktop_browser_navigate(app: AppHandle, url: String) -> Result<Value, String> {
    let parsed = validate_http_url(&url)?;
    ensure_or_navigate_child(&app, &parsed, None)?;
    Ok(json!({ "ok": true, "url": parsed.as_str() }))
}

#[tauri::command]
pub async fn desktop_browser_nav_action(app: AppHandle, action: String) -> Result<Value, String> {
    let wv = match app.get_webview(BROWSER_WEBVIEW_LABEL) {
        Some(w) => w,
        None => return Ok(json!({ "ok": false, "error": "browser_not_open" })),
    };
    let script = match action.as_str() {
        "back" => "window.history.back();",
        "forward" => "window.history.forward();",
        "reload" => "window.location.reload();",
        other => return Err(format!("Unsupported nav action: {other}")),
    };
    wv.eval(script)
        .map_err(|e| format!("Failed to execute browser nav action: {e}"))?;
    Ok(json!({ "ok": true }))
}

#[tauri::command]
pub async fn desktop_browser_hide(app: AppHandle) -> Result<Value, String> {
    with_state(|st| {
        st.visible = false;
    });
    if let Some(wv) = app.get_webview(BROWSER_WEBVIEW_LABEL) {
        let _ = wv.hide();
    }
    Ok(json!({ "ok": true }))
}

#[tauri::command]
pub async fn desktop_browser_close(app: AppHandle) -> Result<Value, String> {
    with_state(|st| {
        st.visible = false;
    });
    if let Some(wv) = app.get_webview(BROWSER_WEBVIEW_LABEL) {
        let _ = wv.close();
    }
    Ok(json!({ "ok": true }))
}

#[tauri::command]
pub async fn desktop_browser_read_page(app: AppHandle) -> Result<Value, String> {
    let js = r#"(() => {
      try {
        const title = document.title || '';
        const url = window.location.href || '';
        const text = (document.body ? (document.body.innerText || '') : '').replace(/\s+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 12000);
        const interactive = [];
        const nodes = document.querySelectorAll('a[href], button, input, textarea, select, [role="button"]');
        for (let i = 0; i < nodes.length && interactive.length < 40; i++) {
          const el = nodes[i];
          const rect = el.getBoundingClientRect();
          if (rect.width < 2 || rect.height < 2) continue;
          const label = (el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder') || el.getAttribute('name') || el.value || '').replace(/\s+/g, ' ').trim().slice(0, 80);
          let sel = el.tagName.toLowerCase();
          if (el.id) sel = '#' + CSS.escape(el.id);
          else if (el.getAttribute('data-testid')) sel = '[data-testid="' + el.getAttribute('data-testid') + '"]';
          else if (el.getAttribute('name')) sel = el.tagName.toLowerCase() + '[name="' + el.getAttribute('name') + '"]';
          interactive.push({ tag: el.tagName.toLowerCase(), selector: sel, label, type: el.getAttribute('type') || undefined });
        }
        return JSON.stringify({ ok: true, title, url, text, interactive });
      } catch (e) {
        return JSON.stringify({ ok: false, error: String(e) });
      }
    })()"#;
    eval_json_in_browser(&app, js, 8_000).await
}

fn emit_agent_browser_event(
    app: &AppHandle,
    session_id: &str,
    action: &str,
    action_kind: &str,
    action_label: &str,
    url: Option<&str>,
) {
    let _ = app.emit(
        "desktop-browser-agent-command",
        json!({
            "action": action,
            "url": url,
            "actionKind": action_kind,
            "actionLabel": action_label,
            "sessionId": session_id,
            "agentName": "Webbee",
            "autoOpen": true,
        }),
    );
}

/// Real native tool execution invoked by `agent.rs` when Webbee calls a desktop browser tool.
pub async fn execute_agent_tool(
    app: &AppHandle,
    session_id: &str,
    tool: &str,
    args: &Value,
) -> Value {
    match tool {
        "browser_open" | "browser_navigate" => {
            let raw_url = args
                .get("url")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let parsed = match validate_http_url(raw_url) {
                Ok(u) => u,
                Err(e) => return json!({ "ok": false, "content": e }),
            };
            emit_agent_browser_event(
                app,
                session_id,
                "navigate",
                "navigate",
                &format!("Navigating to {}", parsed.host_str().unwrap_or(parsed.as_str())),
                Some(parsed.as_str()),
            );
            // Give the frontend layout a short beat to open the browser sidebar and report exact stage bounds
            tokio::time::sleep(Duration::from_millis(120)).await;
            if let Err(e) = ensure_or_navigate_child(app, &parsed, None) {
                return json!({ "ok": false, "content": e });
            }
            tokio::time::sleep(Duration::from_millis(450)).await;
            let page = desktop_browser_read_page(app.clone()).await.unwrap_or_else(|_| json!({}));
            json!({
                "ok": true,
                "url": parsed.as_str(),
                "title": page.get("title").and_then(|v| v.as_str()).unwrap_or(""),
                "content": format!(
                    "Opened {} in the embedded browser.\nTitle: {}\nPreview:\n{}",
                    parsed.as_str(),
                    page.get("title").and_then(|v| v.as_str()).unwrap_or(""),
                    page.get("text").and_then(|v| v.as_str()).unwrap_or("").chars().take(1800).collect::<String>()
                ),
            })
        }
        "browser_read" => {
            let cur_url = with_state(|st| st.last_url.clone());
            emit_agent_browser_event(
                app,
                session_id,
                "open",
                "read",
                "Reading page DOM & visible content",
                if cur_url.is_empty() { None } else { Some(cur_url.as_str()) },
            );
            match desktop_browser_read_page(app.clone()).await {
                Ok(v) => {
                    let title = v.get("title").and_then(|x| x.as_str()).unwrap_or("");
                    let url = v.get("url").and_then(|x| x.as_str()).unwrap_or(&cur_url);
                    let text = v.get("text").and_then(|x| x.as_str()).unwrap_or("");
                    let interactive = v.get("interactive").cloned().unwrap_or_else(|| json!([]));
                    json!({
                        "ok": true,
                        "url": url,
                        "title": title,
                        "interactive": interactive,
                        "content": format!("URL: {url}\nTitle: {title}\n\n{text}"),
                    })
                }
                Err(e) => json!({ "ok": false, "content": e }),
            }
        }
        "browser_click" => {
            let selector = args.get("selector").and_then(|v| v.as_str()).unwrap_or("").trim();
            let text_match = args.get("text").and_then(|v| v.as_str()).unwrap_or("").trim();
            if selector.is_empty() && text_match.is_empty() {
                return json!({ "ok": false, "content": "Provide selector or text to click" });
            }
            let cur_url = with_state(|st| st.last_url.clone());
            emit_agent_browser_event(
                app,
                session_id,
                "open",
                "click",
                &format!("Clicking {}", if !text_match.is_empty() { text_match } else { selector }),
                if cur_url.is_empty() { None } else { Some(cur_url.as_str()) },
            );
            let sel_json = serde_json::to_string(selector).unwrap_or_else(|_| "\"\"".into());
            let txt_json = serde_json::to_string(text_match).unwrap_or_else(|_| "\"\"".into());
            let js = format!(
                r#"(() => {{
                  const sel = {sel_json};
                  const txt = {txt_json}.toLowerCase();
                  let el = sel ? document.querySelector(sel) : null;
                  if (!el && txt) {{
                    const cands = document.querySelectorAll('a, button, [role="button"], input[type="submit"], input[type="button"]');
                    for (const c of cands) {{
                      const label = (c.innerText || c.getAttribute('aria-label') || c.value || '').trim().toLowerCase();
                      if (label.includes(txt)) {{ el = c; break; }}
                    }}
                  }}
                  if (!el) return JSON.stringify({{ ok: false, error: 'Element not found' }});
                  el.scrollIntoView({{ block: 'center', behavior: 'instant' }});
                  el.click();
                  return JSON.stringify({{ ok: true, tag: el.tagName, text: (el.innerText || '').trim().slice(0, 120), url: window.location.href }});
                }})()"#
            );
            match eval_json_in_browser(app, &js, 8_000).await {
                Ok(v) => {
                    let ok = v.get("ok").and_then(|x| x.as_bool()).unwrap_or(false);
                    json!({
                        "ok": ok,
                        "result": v,
                        "content": if ok {
                            format!("Clicked element in embedded browser: {}", v)
                        } else {
                            format!("Click failed: {}", v.get("error").and_then(|x| x.as_str()).unwrap_or("element not found"))
                        }
                    })
                }
                Err(e) => json!({ "ok": false, "content": e }),
            }
        }
        "browser_type" => {
            let selector = args.get("selector").and_then(|v| v.as_str()).unwrap_or("").trim();
            let text = args.get("text").and_then(|v| v.as_str()).unwrap_or("");
            let submit = args.get("submit").and_then(|v| v.as_bool()).unwrap_or(false);
            if selector.is_empty() {
                return json!({ "ok": false, "content": "Provide selector for browser_type" });
            }
            let cur_url = with_state(|st| st.last_url.clone());
            emit_agent_browser_event(
                app,
                session_id,
                "open",
                "type",
                &format!("Typing into {selector}"),
                if cur_url.is_empty() { None } else { Some(cur_url.as_str()) },
            );
            let sel_json = serde_json::to_string(selector).unwrap_or_else(|_| "\"\"".into());
            let txt_json = serde_json::to_string(text).unwrap_or_else(|_| "\"\"".into());
            let js = format!(
                r#"(() => {{
                  const el = document.querySelector({sel_json});
                  if (!el) return JSON.stringify({{ ok: false, error: 'Input element not found' }});
                  el.focus();
                  const val = {txt_json};
                  if ('value' in el) {{
                    const proto = Object.getPrototypeOf(el);
                    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
                    if (desc && desc.set) desc.set.call(el, val);
                    else el.value = val;
                    el.dispatchEvent(new Event('input', {{ bubbles: true }}));
                    el.dispatchEvent(new Event('change', {{ bubbles: true }}));
                  }} else if (el.isContentEditable) {{
                    el.textContent = val;
                    el.dispatchEvent(new Event('input', {{ bubbles: true }}));
                  }}
                  if ({submit}) {{
                    if (el.form && typeof el.form.requestSubmit === 'function') el.form.requestSubmit();
                    else el.dispatchEvent(new KeyboardEvent('keydown', {{ key: 'Enter', code: 'Enter', bubbles: true }}));
                  }}
                  return JSON.stringify({{ ok: true, selector: {sel_json}, length: val.length }});
                }})()"#
            );
            match eval_json_in_browser(app, &js, 8_000).await {
                Ok(v) => {
                    let ok = v.get("ok").and_then(|x| x.as_bool()).unwrap_or(false);
                    json!({
                        "ok": ok,
                        "result": v,
                        "content": if ok { format!("Typed into {selector}") } else { format!("Type failed: {v}") }
                    })
                }
                Err(e) => json!({ "ok": false, "content": e }),
            }
        }
        "browser_scroll" => {
            let delta_y = args.get("delta_y").and_then(|v| v.as_f64()).unwrap_or(500.0);
            let cur_url = with_state(|st| st.last_url.clone());
            emit_agent_browser_event(
                app,
                session_id,
                "open",
                "browsing",
                "Scrolling page",
                if cur_url.is_empty() { None } else { Some(cur_url.as_str()) },
            );
            let js = format!(
                "(() => {{ window.scrollBy(0, {}); return JSON.stringify({{ ok: true, scrollY: window.scrollY }}); }})()",
                delta_y.clamp(-5000.0, 5000.0)
            );
            match eval_json_in_browser(app, &js, 5_000).await {
                Ok(v) => json!({ "ok": true, "result": v, "content": format!("Scrolled page: {v}") }),
                Err(e) => json!({ "ok": false, "content": e }),
            }
        }
        "browser_close" => {
            emit_agent_browser_event(app, session_id, "close", "browsing", "Closing browser", None);
            let _ = desktop_browser_close(app.clone()).await;
            json!({ "ok": true, "content": "Closed embedded browser." })
        }
        other => json!({ "ok": false, "content": format!("Unknown desktop browser tool: {other}") }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_http_and_blocks_unsafe_schemes() {
        assert_eq!(
            validate_http_url("https://panel.imperal.io").unwrap().as_str(),
            "https://panel.imperal.io/"
        );
        assert_eq!(
            validate_http_url("localhost:5173").unwrap().as_str(),
            "http://localhost:5173/"
        );
        assert_eq!(
            validate_http_url("example.com/docs").unwrap().as_str(),
            "https://example.com/docs"
        );
        assert!(validate_http_url("javascript:alert(1)").is_err());
        assert!(validate_http_url("file:///etc/passwd").is_err());
        assert!(validate_http_url("data:text/html,hi").is_err());
        assert!(validate_http_url("").is_err());
    }

    #[test]
    fn recognizes_browser_agent_tools() {
        assert!(is_browser_tool("browser_open"));
        assert!(is_browser_tool("browser_navigate"));
        assert!(is_browser_tool("browser_read"));
        assert!(is_browser_tool("browser_click"));
        assert!(is_browser_tool("browser_type"));
        assert!(is_browser_tool("browser_scroll"));
        assert!(is_browser_tool("browser_close"));
        assert!(!is_browser_tool("read_file"));
    }
}
