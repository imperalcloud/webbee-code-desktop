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
    if let Ok(stored) = entry.get_password() {
        if let Ok(der) = b64().decode(stored.trim()) {
            if let Ok(k) = SigningKey::from_pkcs8_der(&der) {
                return Ok(k);
            }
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

#[derive(Serialize)]
pub struct DevicePublicKey {
    /// SubjectPublicKeyInfo, DER, base64
    pub public_key: String,
    pub key_kind: String,
}

/// This device's public key for `account` (made on first use). Nothing secret leaves.
#[tauri::command]
pub fn device_key_public(account: String) -> Result<DevicePublicKey, String> {
    let key = load_or_create(&account)?;
    let spki = key.verifying_key().to_public_key_der().map_err(|e| e.to_string())?;
    Ok(DevicePublicKey { public_key: b64().encode(spki.as_bytes()), key_kind: KEY_KIND.to_string() })
}

#[derive(Serialize)]
pub struct DecisionAssertion {
    /// ECDSA P-256 SHA-256 signature, DER, base64, over `decision_text(...)`
    pub device_assertion: String,
    pub nonce: String,
    pub ts: u64,
    pub key_kind: String,
}

/// Sign one decision after the person confirmed it with Touch ID (or the Mac's password). `reason` is what the
/// system dialog shows ("Release a payment of 25 credits to …").
#[tauri::command]
pub async fn device_key_sign_decision(
    account: String,
    confirmation_id: String,
    action: String,
    decision: String,
    reason: String,
) -> Result<DecisionAssertion, String> {
    if confirmation_id.trim().is_empty() || decision.trim().is_empty() {
        return Err("nothing to sign".into());
    }
    ask_person(reason.trim()).await?;
    let key = load_or_create(&account)?;
    let mut raw = [0u8; 16];
    OsRng.fill_bytes(&mut raw);
    let nonce = hex::encode(raw);
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let text = decision_text(confirmation_id.trim(), action.trim(), decision.trim(), &nonce, ts);
    let sig: Signature = key.sign(text.as_bytes());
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
}
