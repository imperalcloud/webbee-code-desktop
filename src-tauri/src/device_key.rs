//! This computer's own key for decisions that only a person may release - money first (spec section 5.2, owner
//! 12-12: "денежные подтверждения через ключ устройства под Touch ID") and post-quantum hybrid device identity
//! (`imperal-pq-auth-v1`, `P256-MLDSA65` + `X25519-MLKEM768`).
//!
//! The private keys never leave the machine:
//! - Classical ECDSA P-256 key lives in the OS keyring (`SERVICE`).
//! - Post-quantum ML-DSA-65 key is deterministically derived from a 32-byte seed in the OS keyring
//!   (`PQ_SEED_SERVICE`, 44 chars base64 — safely under the Windows Credential Manager ~2560B limit)
//!   via `fips204::ml_dsa_65::KG::keygen_from_seed`.
//!
//! Every human-release signature asks the person first (Touch ID, or the Mac's password when there is no
//! finger reader). The text that is signed is built HERE from the decision's fields with a fresh one-time
//! number and timestamp, so the window cannot have any other text signed.

use base64::Engine;
use fips203::ml_kem_768;
use fips203::traits::{Encaps as KemEncaps, SerDes as KemSerDes};
use fips204::ml_dsa_65;
use fips204::traits::{KeyGen as DsaKeyGen, SerDes as DsaSerDes, Signer as DsaSigner, Verifier as DsaVerifier};
use hkdf::Hkdf;
use p256::ecdsa::{signature::Signer, signature::Verifier, Signature, SigningKey, VerifyingKey};
use p256::pkcs8::{DecodePrivateKey, DecodePublicKey, EncodePrivateKey, EncodePublicKey};
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use x25519_dalek::{EphemeralSecret, PublicKey as X25519PublicKey};

const SERVICE: &str = "io.imperal.webbee.device-key";
const PQ_SEED_SERVICE: &str = "io.imperal.webbee.device-key-pq-seed";
pub const KEY_KIND: &str = "keychain";
pub const HYBRID_SIG_ALG: &str = "ES256+ML-DSA-65";
pub const CLASSICAL_SIG_ALG: &str = "ES256";
pub const HYBRID_KEM_ALG: &str = "X25519-MLKEM768";
pub const PQ_HKDF_SALT: &[u8] = b"imperal-pq-v1";
pub const PQ_KEM_HKDF_INFO: &[u8] = b"X25519-MLKEM768";
pub const PREFIX: &str = "imperal-decide-v1";
pub const POP_PREFIX: &str = "imperal-pop-v1";

fn b64() -> base64::engine::GeneralPurpose {
    base64::engine::general_purpose::STANDARD
}

fn b64url() -> base64::engine::GeneralPurpose {
    base64::engine::general_purpose::URL_SAFE_NO_PAD
}

fn account_slot(account: &str) -> String {
    let a: String = account.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-').take(80).collect();
    if a.is_empty() { "default".to_string() } else { a }
}

/// Hybrid `P256-MLDSA65` device keypair (classical ECDSA P-256 + FIPS 204 ML-DSA-65).
pub struct HybridKeyPair {
    pub p256: SigningKey,
    pub mldsa65_pk: ml_dsa_65::PublicKey,
    pub mldsa65_sk: ml_dsa_65::PrivateKey,
    pq_seed: [u8; 32],
}

impl Clone for HybridKeyPair {
    fn clone(&self) -> Self {
        let (mldsa65_pk, mldsa65_sk) = ml_dsa_65::KG::keygen_from_seed(&self.pq_seed);
        Self {
            p256: self.p256.clone(),
            mldsa65_pk,
            mldsa65_sk,
            pq_seed: self.pq_seed,
        }
    }
}

/// Pure deterministic hybrid keypair derivation from a single 32-byte seed:
/// - P-256 signing key derived via HKDF-SHA256 (`imperal-pq-v1` / `p256-seed`)
/// - ML-DSA-65 keypair derived via `fips204::ml_dsa_65::KG::keygen_from_seed`
pub fn hybrid_keypair_from_seed(seed: &[u8; 32]) -> Result<HybridKeyPair, String> {
    let hk = Hkdf::<Sha256>::new(Some(PQ_HKDF_SALT), seed);
    let mut p256_bytes = [0u8; 32];
    hk.expand(b"imperal-device-p256-v1", &mut p256_bytes)
        .map_err(|_| "HKDF expand failed for P-256 key".to_string())?;
    let p256 = SigningKey::from_slice(&p256_bytes)
        .map_err(|e| format!("Invalid P-256 key material: {}", e))?;
    let mut dsa_seed = [0u8; 32];
    hk.expand(b"imperal-device-mldsa65-v1", &mut dsa_seed)
        .map_err(|_| "HKDF expand failed for ML-DSA-65 key".to_string())?;
    let (mldsa65_pk, mldsa65_sk) = ml_dsa_65::KG::keygen_from_seed(&dsa_seed);
    Ok(HybridKeyPair {
        p256,
        mldsa65_pk,
        mldsa65_sk,
        pq_seed: dsa_seed,
    })
}

/// Hybrid signature pair (`sig_p256_b64` + `sig_mldsa65_b64`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HybridSignature {
    pub alg: String,
    pub sig_p256_b64: String,
    pub sig_mldsa65_b64: String,
}

impl HybridKeyPair {
    pub fn p256_pk_b64(&self) -> Result<String, String> {
        public_of(&self.p256)
    }

    pub fn mldsa65_pk_b64(&self) -> String {
        b64().encode(self.mldsa65_pk.clone().into_bytes())
    }

    pub fn sign_hybrid(&self, message: &[u8]) -> Result<HybridSignature, String> {
        let p256_sig: Signature = self.p256.sign(message);
        let dsa_sig = self
            .mldsa65_sk
            .try_sign(message, b"")
            .map_err(|e| format!("ML-DSA-65 signing failed: {}", e))?;
        Ok(HybridSignature {
            alg: HYBRID_SIG_ALG.to_string(),
            sig_p256_b64: b64().encode(p256_sig.to_der().as_bytes()),
            sig_mldsa65_b64: b64().encode(dsa_sig),
        })
    }
}

/// Verifies a hybrid `P256-MLDSA65` signature over `message`. BOTH classical P-256 AND post-quantum
/// ML-DSA-65 signatures must pass (fail-closed hybrid verification).
pub fn verify_hybrid_signature(
    p256_pk_b64: &str,
    mldsa65_pk_b64: &str,
    message: &[u8],
    sig: &HybridSignature,
) -> Result<(), String> {
    if sig.alg != HYBRID_SIG_ALG {
        return Err(format!("Unsupported hybrid signature alg: {}", sig.alg));
    }
    let spki = b64()
        .decode(p256_pk_b64.trim())
        .map_err(|e| format!("Invalid P-256 public key base64: {}", e))?;
    let vk = VerifyingKey::from_public_key_der(&spki)
        .map_err(|e| format!("Invalid P-256 SPKI DER: {}", e))?;
    let p256_sig_der = b64()
        .decode(sig.sig_p256_b64.trim())
        .map_err(|e| format!("Invalid P-256 signature base64: {}", e))?;
    let p256_sig = Signature::from_der(&p256_sig_der)
        .map_err(|e| format!("Invalid P-256 DER signature: {}", e))?;
    vk.verify(message, &p256_sig)
        .map_err(|_| "P-256 signature verification failed".to_string())?;

    let dsa_pk_raw = b64()
        .decode(mldsa65_pk_b64.trim())
        .map_err(|e| format!("Invalid ML-DSA-65 public key base64: {}", e))?;
    let dsa_pk_arr: [u8; ml_dsa_65::PK_LEN] = dsa_pk_raw
        .try_into()
        .map_err(|_| format!("ML-DSA-65 public key must be {} bytes", ml_dsa_65::PK_LEN))?;
    let dsa_pk = ml_dsa_65::PublicKey::try_from_bytes(dsa_pk_arr)
        .map_err(|e| format!("Invalid ML-DSA-65 public key: {}", e))?;

    let dsa_sig_raw = b64()
        .decode(sig.sig_mldsa65_b64.trim())
        .map_err(|e| format!("Invalid ML-DSA-65 signature base64: {}", e))?;
    let dsa_sig_arr: [u8; ml_dsa_65::SIG_LEN] = dsa_sig_raw
        .try_into()
        .map_err(|_| format!("ML-DSA-65 signature must be {} bytes", ml_dsa_65::SIG_LEN))?;
    if !dsa_pk.verify(message, &dsa_sig_arr, b"") {
        return Err("ML-DSA-65 signature verification failed".to_string());
    }
    Ok(())
}

/// In-memory cache of persistent per-account PoP hybrid keypairs (`ES256+ML-DSA-65`),
/// backed by `keychain::load_or_create_pop_seed` (`pop.<slot>.sealed` on Desktop, sandbox `0600` on mobile).
/// Survives cold restarts with identical public keys (preventing gateway `pop_required` / `pop_key_mismatch`
/// anti-strip rejections) while never triggering extra OS Keychain dialogs and staying isolated from the
/// Touch ID approval device key.
fn pop_hybrid_cache() -> &'static Mutex<HashMap<String, HybridKeyPair>> {
    static CACHE: OnceLock<Mutex<HashMap<String, HybridKeyPair>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn load_or_create_pop_hybrid(account: &str) -> Option<HybridKeyPair> {
    let slot = account_slot(account);
    if let Ok(guard) = pop_hybrid_cache().lock() {
        if let Some(kp) = guard.get(&slot) {
            return Some(kp.clone());
        }
    }
    let seed = crate::keychain::load_or_create_pop_seed(&slot)?;
    let kp = hybrid_keypair_from_seed(&seed).ok()?;
    if let Ok(mut guard) = pop_hybrid_cache().lock() {
        guard.insert(slot, kp.clone());
    }
    Some(kp)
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

#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn load_or_create_pq_seed(account: &str) -> Result<[u8; 32], String> {
    let entry = keyring::Entry::new(PQ_SEED_SERVICE, &account_slot(account)).map_err(|e| e.to_string())?;
    match entry.get_password() {
        Ok(stored) => {
            if let Ok(raw) = b64().decode(stored.trim()) {
                if let Ok(arr) = <[u8; 32]>::try_from(raw.as_slice()) {
                    return Ok(arr);
                }
            }
        }
        Err(keyring::Error::NoEntry) => {}
        Err(e) => {
            return Err(format!(
                "The keychain did not give this device's PQ seed ({}). Nothing was signed - allow access and try again.",
                e
            ))
        }
    }
    let mut seed = [0u8; 32];
    OsRng.fill_bytes(&mut seed);
    // 32 bytes base64 = 44 bytes: always fits inside Windows Credential Manager (~2560B) limit
    entry.set_password(&b64().encode(seed)).map_err(|e| e.to_string())?;
    Ok(seed)
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn load_or_create_hybrid(account: &str) -> Result<HybridKeyPair, String> {
    let p256 = load_or_create(account)?;
    let pq_seed = load_or_create_pq_seed(account)?;
    let (mldsa65_pk, mldsa65_sk) = ml_dsa_65::KG::keygen_from_seed(&pq_seed);
    Ok(HybridKeyPair {
        p256,
        mldsa65_pk,
        mldsa65_sk,
        pq_seed,
    })
}

#[cfg(any(target_os = "ios", target_os = "android"))]
fn load_or_create_hybrid(_account: &str) -> Result<HybridKeyPair, String> {
    Err("device keys are not on this platform yet".into())
}

/// Output of `X25519-MLKEM768` hybrid encapsulation (`imperal-pq-auth-v1`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PqKemEncapResult {
    pub alg: String,
    pub ct_x25519_b64: String,
    pub ct_mlkem768_b64: String,
    /// Derived 32-byte hybrid shared secret (base64), via HKDF-SHA256 with salt `"imperal-pq-v1"`.
    pub ss_b64: String,
}

/// Hybrid `X25519-MLKEM768` encapsulation (pure Rust: `x25519-dalek` + `fips203::ml_kem_768` + HKDF-SHA256).
/// Combines `ss_x25519 || ss_mlkem768` through HKDF-SHA256 with salt `"imperal-pq-v1"` and info `"X25519-MLKEM768"`.
pub fn pq_kem_encapsulate(
    server_x25519_pk_b64: &str,
    server_mlkem768_pk_b64: &str,
) -> Result<PqKemEncapResult, String> {
    let x_pk_raw = b64()
        .decode(server_x25519_pk_b64.trim())
        .map_err(|e| format!("Invalid server X25519 public key base64: {}", e))?;
    let x_pk_arr: [u8; 32] = x_pk_raw
        .try_into()
        .map_err(|_| "Server X25519 public key must be 32 bytes".to_string())?;
    let server_x_pk = X25519PublicKey::from(x_pk_arr);

    let kem_ek_raw = b64()
        .decode(server_mlkem768_pk_b64.trim())
        .map_err(|e| format!("Invalid server ML-KEM-768 public key base64: {}", e))?;
    let kem_ek_arr: [u8; ml_kem_768::EK_LEN] = kem_ek_raw
        .try_into()
        .map_err(|_| format!("Server ML-KEM-768 public key must be {} bytes", ml_kem_768::EK_LEN))?;
    let kem_ek = ml_kem_768::EncapsKey::try_from_bytes(kem_ek_arr)
        .map_err(|e| format!("Invalid ML-KEM-768 encapsulation key: {}", e))?;

    let eph_secret = EphemeralSecret::random_from_rng(OsRng);
    let eph_public = X25519PublicKey::from(&eph_secret);
    let x25519_ss = eph_secret.diffie_hellman(&server_x_pk);

    let (mlkem_ss, mlkem_ct) = kem_ek
        .try_encaps()
        .map_err(|e| format!("ML-KEM-768 encapsulation failed: {}", e))?;
    let mlkem_ss_bytes = mlkem_ss.into_bytes();
    let mlkem_ct_bytes = mlkem_ct.into_bytes();

    let ss_bytes = derive_hybrid_kem_ss(x25519_ss.as_bytes(), &mlkem_ss_bytes)?;

    Ok(PqKemEncapResult {
        alg: HYBRID_KEM_ALG.to_string(),
        ct_x25519_b64: b64().encode(eph_public.as_bytes()),
        ct_mlkem768_b64: b64().encode(mlkem_ct_bytes),
        ss_b64: b64().encode(ss_bytes),
    })
}

/// Shared HKDF-SHA256 combiner for `X25519-MLKEM768` (`salt = "imperal-pq-v1"`, `info = "X25519-MLKEM768"`).
pub fn derive_hybrid_kem_ss(x25519_ss: &[u8; 32], mlkem768_ss: &[u8; 32]) -> Result<[u8; 32], String> {
    let mut ikm = [0u8; 64];
    ikm[..32].copy_from_slice(x25519_ss);
    ikm[32..].copy_from_slice(mlkem768_ss);
    let hk = Hkdf::<Sha256>::new(Some(PQ_HKDF_SALT), &ikm);
    let mut okm = [0u8; 32];
    hk.expand(PQ_KEM_HKDF_INFO, &mut okm)
        .map_err(|_| "HKDF-SHA256 expand failed for hybrid KEM".to_string())?;
    Ok(okm)
}

/// Canonical Proof-of-Possession signing text for `X-Imperal-Proof` (`imperal-pop-v1`):
/// `"imperal-pop-v1\n{METHOD}\n{PATH}\n{BODY_SHA256_HEX}\n{TS}\n{NONCE}\n{DEVICE_ID}"`
/// where `PATH` has no query string and `BODY_SHA256_HEX` is lowercase hex SHA-256 of raw body bytes.
pub fn pop_text(
    method: &str,
    path: &str,
    body_sha256_hex: &str,
    ts: u64,
    nonce: &str,
    device_id: &str,
) -> String {
    let clean_path = path.trim().split('?').next().unwrap_or("").trim();
    format!(
        "{}\n{}\n{}\n{}\n{}\n{}\n{}",
        POP_PREFIX,
        method.trim().to_ascii_uppercase(),
        clean_path,
        body_sha256_hex.trim().to_ascii_lowercase(),
        ts,
        nonce.trim(),
        device_id.trim()
    )
}

/// Lowercase hex SHA-256 digest of raw HTTP body bytes for `X-Imperal-Proof`.
pub fn pop_body_digest_hex(body: &[u8]) -> String {
    hex::encode(Sha256::digest(body))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PopHeaderPayload {
    pub v: u8,
    pub alg: String,
    pub device_id: String,
    pub ts: u64,
    pub nonce: String,
    pub p256_pk_b64: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mldsa65_pk_b64: Option<String>,
    pub sig_p256_b64: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sig_mldsa65_b64: Option<String>,
}

/// Build a compact base64url-encoded (no `=` padding) `X-Imperal-Proof` header using a hybrid
/// `ES256+ML-DSA-65` keypair over `imperal-pop-v1\n{METHOD}\n{PATH}\n{BODY_SHA256_HEX}\n{TS}\n{NONCE}\n{DEVICE_ID}`.
pub fn build_pop_header_with_keypair(
    kp: &HybridKeyPair,
    method: &str,
    path: &str,
    body: &[u8],
    device_id: &str,
) -> Result<String, String> {
    let mut raw = [0u8; 16];
    OsRng.fill_bytes(&mut raw);
    let nonce = hex::encode(raw);
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let body_hash = pop_body_digest_hex(body);
    let text = pop_text(method, path, &body_hash, ts, &nonce, device_id);
    let sig = kp.sign_hybrid(text.as_bytes())?;
    let p256_pk_b64 = kp.p256_pk_b64()?;
    let mldsa65_pk_b64 = kp.mldsa65_pk_b64();
    let payload = PopHeaderPayload {
        v: 1,
        alg: sig.alg,
        device_id: device_id.to_string(),
        ts,
        nonce,
        p256_pk_b64,
        mldsa65_pk_b64: Some(mldsa65_pk_b64),
        sig_p256_b64: sig.sig_p256_b64,
        sig_mldsa65_b64: Some(sig.sig_mldsa65_b64),
    };
    let json_bytes = serde_json::to_vec(&payload).map_err(|e| e.to_string())?;
    Ok(b64url().encode(json_bytes))
}

/// Verify an `X-Imperal-Proof` header value against a device's registered `ES256+ML-DSA-65` public keys.
pub fn verify_pop_header(
    header_val: &str,
    method: &str,
    path: &str,
    body: &[u8],
    p256_pk_b64: &str,
    mldsa65_pk_b64: &str,
) -> Result<PopHeaderPayload, String> {
    let raw = b64url()
        .decode(header_val.trim())
        .map_err(|e| format!("Invalid X-Imperal-Proof base64url: {}", e))?;
    let payload: PopHeaderPayload =
        serde_json::from_slice(&raw).map_err(|e| format!("Invalid X-Imperal-Proof JSON: {}", e))?;
    if payload.p256_pk_b64.trim() != p256_pk_b64.trim() {
        return Err("X-Imperal-Proof p256_pk_b64 does not match expected device key".to_string());
    }
    let sig_mldsa = payload
        .sig_mldsa65_b64
        .as_deref()
        .ok_or_else(|| "Missing sig_mldsa65_b64 in hybrid X-Imperal-Proof".to_string())?;
    if let Some(pk_dsa) = payload.mldsa65_pk_b64.as_deref() {
        if pk_dsa.trim() != mldsa65_pk_b64.trim() {
            return Err("X-Imperal-Proof mldsa65_pk_b64 does not match expected device key".to_string());
        }
    }
    let body_hash = pop_body_digest_hex(body);
    let text = pop_text(method, path, &body_hash, payload.ts, &payload.nonce, &payload.device_id);
    let sig = HybridSignature {
        alg: payload.alg.clone(),
        sig_p256_b64: payload.sig_p256_b64.clone(),
        sig_mldsa65_b64: sig_mldsa.to_string(),
    };
    verify_hybrid_signature(p256_pk_b64, mldsa65_pk_b64, text.as_bytes(), &sig)?;
    Ok(payload)
}

/// Non-interactive PoP header builder for background requests (`/v1/auth/refresh`, protected endpoints).
/// Loads (or creates once) the persistent sealed hybrid PoP keypair (`pop.<slot>.sealed`) so the exact
/// same `ES256+ML-DSA-65` public key survives cold restarts without opening any OS Keychain popup.
pub fn try_build_pop_header_for_account(
    account: &str,
    method: &str,
    path: &str,
    body: &[u8],
    device_id: &str,
) -> Option<String> {
    let kp = load_or_create_pop_hybrid(account)?;
    build_pop_header_with_keypair(&kp, method, path, body, device_id).ok()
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
    /// SubjectPublicKeyInfo, DER, base64 (classical P-256, kept for backward compatibility)
    pub public_key: String,
    pub key_kind: String,
    /// Hybrid signature algorithm identifier (`P256-MLDSA65`)
    pub alg: String,
    /// Classical P-256 public key (SPKI DER base64)
    pub p256_pk_b64: String,
    /// Post-quantum FIPS 204 ML-DSA-65 public key (raw bytes base64)
    pub mldsa65_pk_b64: String,
}

fn public_of(key: &SigningKey) -> Result<String, String> {
    let spki = key.verifying_key().to_public_key_der().map_err(|e| e.to_string())?;
    Ok(b64().encode(spki.as_bytes()))
}

/// This device's hybrid `P256-MLDSA65` public key for `account` (made on first use). Nothing secret leaves.
#[tauri::command]
pub fn device_key_public<R: tauri::Runtime>(webview: tauri::Webview<R>, account: String) -> Result<DevicePublicKey, String> {
    local_caller(&webview)?;
    let kp = load_or_create_hybrid(&account)?;
    let p256_pk = kp.p256_pk_b64()?;
    let mldsa65_pk = kp.mldsa65_pk_b64();
    Ok(DevicePublicKey {
        public_key: p256_pk.clone(),
        key_kind: KEY_KIND.to_string(),
        alg: HYBRID_SIG_ALG.to_string(),
        p256_pk_b64: p256_pk,
        mldsa65_pk_b64: mldsa65_pk,
    })
}

#[derive(Serialize)]
pub struct RegistrationProof {
    pub public_key: String,
    pub key_kind: String,
    /// Classical P-256 signature over "imperal-device-key-v1\n{challenge}\n{public_key}"
    pub proof: String,
    /// Hybrid algorithm (`P256-MLDSA65`)
    pub alg: String,
    pub p256_pk_b64: String,
    pub mldsa65_pk_b64: String,
    pub sig_p256_b64: String,
    pub sig_mldsa65_b64: String,
}

/// Linking this Mac for approvals: the person confirms with Touch ID, then the hybrid key signs the gateway's one-time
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
    let kp = load_or_create_hybrid(&account)?;
    let public_key = kp.p256_pk_b64()?;
    let mldsa65_pk_b64 = kp.mldsa65_pk_b64();
    let text = format!("imperal-device-key-v1\n{}\n{}", ch, public_key);
    let sig = kp.sign_hybrid(text.as_bytes())?;
    Ok(RegistrationProof {
        public_key: public_key.clone(),
        key_kind: KEY_KIND.to_string(),
        proof: sig.sig_p256_b64.clone(),
        alg: sig.alg,
        p256_pk_b64: public_key,
        mldsa65_pk_b64,
        sig_p256_b64: sig.sig_p256_b64,
        sig_mldsa65_b64: sig.sig_mldsa65_b64,
    })
}

#[derive(Serialize)]
pub struct DecisionAssertion {
    /// ECDSA P-256 SHA-256 signature, DER, base64, over `decision_text(...)`
    pub device_assertion: String,
    pub nonce: String,
    pub ts: u64,
    pub key_kind: String,
    /// Hybrid signature fields (`P256-MLDSA65`)
    pub alg: String,
    pub sig_p256_b64: String,
    pub sig_mldsa65_b64: String,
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
    let kp = load_or_create_hybrid(&account)?;
    let mut raw = [0u8; 16];
    OsRng.fill_bytes(&mut raw);
    let nonce = hex::encode(raw);
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let text = decision_text(&cid, &action, &decision, &nonce, ts);
    let sig = kp.sign_hybrid(text.as_bytes())?;
    Ok(DecisionAssertion {
        device_assertion: sig.sig_p256_b64.clone(),
        nonce,
        ts,
        key_kind: KEY_KIND.to_string(),
        alg: sig.alg,
        sig_p256_b64: sig.sig_p256_b64,
        sig_mldsa65_b64: sig.sig_mldsa65_b64,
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
/// person confirms with Touch ID, then this Mac's own hybrid key signs the waiting key's id and public key.
/// The dialog names the end of that public key, the same value that is signed (never a name from the window).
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
    let kp = load_or_create_hybrid(&account)?;
    let mut raw = [0u8; 16];
    OsRng.fill_bytes(&mut raw);
    let nonce = hex::encode(raw);
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let sig = kp.sign_hybrid(approve_text(&pid, &waiting, &nonce, ts).as_bytes())?;
    Ok(DecisionAssertion {
        device_assertion: sig.sig_p256_b64.clone(),
        nonce,
        ts,
        key_kind: KEY_KIND.to_string(),
        alg: sig.alg,
        sig_p256_b64: sig.sig_p256_b64,
        sig_mldsa65_b64: sig.sig_mldsa65_b64,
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

    #[test]
    fn pop_text_canonical_format_strips_query_and_normalizes_case() {
        let body_hash = pop_body_digest_hex(br#"{"refresh_token":"rt_1","device_id":"dev_1"}"#);
        assert_eq!(body_hash.len(), 64);
        assert!(body_hash.chars().all(|c| !c.is_ascii_uppercase()));
        let text = pop_text(
            "post",
            "/v1/auth/refresh?foo=bar&baz=1",
            &body_hash.to_uppercase(),
            1_766_180_000,
            "nonce123",
            "dev_abc",
        );
        assert_eq!(
            text,
            format!(
                "imperal-pop-v1\nPOST\n/v1/auth/refresh\n{}\n1766180000\nnonce123\ndev_abc",
                body_hash
            )
        );
    }

    #[test]
    fn hybrid_es256_mldsa65_pop_header_roundtrip_and_tamper_rejection() {
        let mut seed = [0u8; 32];
        OsRng.fill_bytes(&mut seed);
        let (mldsa65_pk, mldsa65_sk) = ml_dsa_65::KG::keygen_from_seed(&seed);
        let kp = HybridKeyPair {
            p256: SigningKey::random(&mut OsRng),
            mldsa65_pk,
            mldsa65_sk,
            pq_seed: seed,
        };
        let p256_pk = kp.p256_pk_b64().expect("p256 pk");
        let mldsa_pk = kp.mldsa65_pk_b64();
        let body = br#"{"refresh_token":"rt_xyz","device_id":"dev_mac_01"}"#;

        let header = build_pop_header_with_keypair(
            &kp,
            "POST",
            "/v1/auth/refresh?ignored=1",
            body,
            "dev_mac_01",
        )
        .expect("build X-Imperal-Proof");
        assert!(!header.contains('='), "base64url must be unpadded");
        assert!(!header.contains('+') && !header.contains('/'), "must be URL-safe base64url");

        let parsed = verify_pop_header(
            &header,
            "POST",
            "/v1/auth/refresh",
            body,
            &p256_pk,
            &mldsa_pk,
        )
        .expect("valid X-Imperal-Proof must verify");
        assert_eq!(parsed.v, 1);
        assert_eq!(parsed.alg, "ES256+ML-DSA-65");
        assert_eq!(parsed.device_id, "dev_mac_01");
        assert_eq!(parsed.p256_pk_b64, p256_pk);
        assert_eq!(parsed.mldsa65_pk_b64.as_deref(), Some(mldsa_pk.as_str()));
        assert!(parsed.sig_mldsa65_b64.is_some());

        // Tampered body, path, or method must fail verification
        assert!(verify_pop_header(&header, "POST", "/v1/auth/refresh", b"{}", &p256_pk, &mldsa_pk).is_err());
        assert!(verify_pop_header(&header, "GET", "/v1/auth/refresh", body, &p256_pk, &mldsa_pk).is_err());
        assert!(verify_pop_header(&header, "POST", "/v1/auth/me", body, &p256_pk, &mldsa_pk).is_err());
    }

    #[test]
    fn hybrid_x25519_mlkem768_kem_encapsulate_matches_server_decapsulate() {
        use fips203::traits::{Decaps, KeyGen, SerDes};
        use x25519_dalek::StaticSecret;

        let server_x_sk = StaticSecret::random_from_rng(OsRng);
        let server_x_pk = X25519PublicKey::from(&server_x_sk);
        let (server_kem_ek, server_kem_dk) = ml_kem_768::KG::try_keygen().expect("ml-kem-768 keygen");

        let encap = pq_kem_encapsulate(
            &b64().encode(server_x_pk.as_bytes()),
            &b64().encode(server_kem_ek.into_bytes()),
        )
        .expect("pq_kem_encapsulate");
        assert_eq!(encap.alg, "X25519-MLKEM768");

        let client_x_pk_raw: [u8; 32] = b64()
            .decode(&encap.ct_x25519_b64)
            .expect("decode ct_x25519")
            .try_into()
            .expect("32-byte x25519 pk");
        let server_x_ss = server_x_sk.diffie_hellman(&X25519PublicKey::from(client_x_pk_raw));

        let ct_arr: [u8; ml_kem_768::CT_LEN] = b64()
            .decode(&encap.ct_mlkem768_b64)
            .expect("decode ct_mlkem768")
            .try_into()
            .expect("ml-kem-768 ct len");
        let ct = ml_kem_768::CipherText::try_from_bytes(ct_arr).expect("parse ct");
        let server_mlkem_ss = server_kem_dk.try_decaps(&ct).expect("decaps");
        let server_combined = derive_hybrid_kem_ss(server_x_ss.as_bytes(), &server_mlkem_ss.into_bytes())
            .expect("derive server hybrid ss");

        assert_eq!(b64().encode(server_combined), encap.ss_b64);
    }

    #[test]
    fn hybrid_pop_keypair_from_seed_is_deterministic_across_cold_restarts() {
        let seed = [0x42u8; 32];
        let kp_first = hybrid_keypair_from_seed(&seed).expect("first boot derivation");
        let kp_restart = hybrid_keypair_from_seed(&seed).expect("cold restart derivation");

        let p256_pk = kp_first.p256_pk_b64().expect("p256 pk");
        let mldsa_pk = kp_first.mldsa65_pk_b64();
        assert_eq!(p256_pk, kp_restart.p256_pk_b64().expect("restart p256 pk"));
        assert_eq!(mldsa_pk, kp_restart.mldsa65_pk_b64());

        // Proof signed after a simulated cold restart verifies against the keys bound on first boot.
        let body = br#"{"refresh_token":"imp_rt_cold","device_id":"dev_mac_01"}"#;
        let header = build_pop_header_with_keypair(
            &kp_restart,
            "POST",
            "/v1/auth/refresh",
            body,
            "dev_mac_01",
        )
        .expect("build post-restart X-Imperal-Proof");
        let parsed = verify_pop_header(&header, "POST", "/v1/auth/refresh", body, &p256_pk, &mldsa_pk)
            .expect("post-restart proof must verify against first-boot bound keys");
        assert_eq!(parsed.alg, HYBRID_SIG_ALG);
        assert_eq!(parsed.device_id, "dev_mac_01");
    }
}
