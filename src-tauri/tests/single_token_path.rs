//! Architectural guard tests for Webbee Desktop authentication.
//!
//! Enforces two non-negotiable invariants across the entire desktop codebase:
//! 1. Single Token Holder: `keychain.rs` is the ONLY owner of stored/cached access tokens in Rust
//!    (and `WatchAuthStore.swift` on Apple Watch). No runtime struct (`ActiveRun`, etc.) caches
//!    a copy of the JWT, and no child process receives a token via environment variables.
//! 2. Single Request Path: `gateway.rs` is the ONLY place in Rust that attaches a Bearer token
//!    to an HTTP request (exactly ONE `.bearer_auth(` call, ZERO manual `Authorization: Bearer`
//!    headers). On Apple Watch, `WatchGatewayClient.swift` has at most ONE Bearer header site.

use std::fs;
use std::path::{Path, PathBuf};

fn repo_root() -> PathBuf {
    // CARGO_MANIFEST_DIR is `<repo>/src-tauri`
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("src-tauri has parent directory")
        .to_path_buf()
}

fn collect_files(dir: &Path, ext: &str, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_files(&path, ext, out);
        } else if path.extension().and_then(|e| e.to_str()) == Some(ext) {
            out.push(path);
        }
    }
}

/// Strip `#[cfg(test)]` tail and single-line `//` comments so guard checks inspect live prod code.
fn rust_prod_lines(src: &str) -> Vec<(usize, String)> {
    let mut out = Vec::new();
    for (idx, raw) in src.lines().enumerate() {
        let trimmed = raw.trim();
        if trimmed == "#[cfg(test)]" || trimmed.starts_with("#[cfg(test)]") {
            break;
        }
        // Strip `//` line comments outside string literals (simple state machine).
        let mut code = String::with_capacity(raw.len());
        let mut in_str = false;
        let mut escape = false;
        let chars: Vec<char> = raw.chars().collect();
        let mut i = 0;
        while i < chars.len() {
            let c = chars[i];
            if in_str {
                code.push(c);
                if escape {
                    escape = false;
                } else if c == '\\' {
                    escape = true;
                } else if c == '"' {
                    in_str = false;
                }
                i += 1;
            } else if c == '"' {
                in_str = true;
                code.push(c);
                i += 1;
            } else if c == '/' && i + 1 < chars.len() && chars[i + 1] == '/' {
                break;
            } else {
                code.push(c);
                i += 1;
            }
        }
        out.push((idx + 1, code));
    }
    out
}

#[test]
fn single_request_path_in_rust_gateway_only() {
    let src_dir = repo_root().join("src-tauri").join("src");
    let mut rs_files = Vec::new();
    collect_files(&src_dir, "rs", &mut rs_files);
    rs_files.sort();

    let mut bearer_auth_sites: Vec<String> = Vec::new();
    let mut manual_bearer_sites: Vec<String> = Vec::new();

    for path in &rs_files {
        let rel = path
            .strip_prefix(&src_dir)
            .unwrap()
            .to_string_lossy()
            .replace('\\', "/");
        let content = fs::read_to_string(path).expect("read rust source");
        for (line_no, code) in rust_prod_lines(&content) {
            if code.contains(".bearer_auth(") {
                bearer_auth_sites.push(format!("{rel}:{line_no}: {}", code.trim()));
            }
            if code.contains("Bearer ") || code.contains("Bearer{") {
                manual_bearer_sites.push(format!("{rel}:{line_no}: {}", code.trim()));
            }
        }
    }

    assert!(
        manual_bearer_sites.is_empty(),
        "Manual `Authorization: Bearer ...` header construction is forbidden in Rust (found {}):\n{}",
        manual_bearer_sites.len(),
        manual_bearer_sites.join("\n")
    );

    assert_eq!(
        bearer_auth_sites.len(),
        1,
        "Expected EXACTLY ONE `.bearer_auth(` call in all of src-tauri/src (inside gateway.rs), found {}:\n{}",
        bearer_auth_sites.len(),
        bearer_auth_sites.join("\n")
    );

    assert!(
        bearer_auth_sites[0].starts_with("gateway.rs:"),
        "The single `.bearer_auth(` call must live in `gateway.rs`, found: {}",
        bearer_auth_sites[0]
    );
}

#[test]
fn single_token_holder_in_rust_keychain_only() {
    let src_dir = repo_root().join("src-tauri").join("src");
    let mut rs_files = Vec::new();
    collect_files(&src_dir, "rs", &mut rs_files);
    rs_files.sort();

    let mut violations: Vec<String> = Vec::new();

    for path in &rs_files {
        let rel = path
            .strip_prefix(&src_dir)
            .unwrap()
            .to_string_lossy()
            .replace('\\', "/");
        let content = fs::read_to_string(path).expect("read rust source");
        let lines = rust_prod_lines(&content);

        // 1. No module outside keychain.rs and gateway.rs may call refresh_credentials_if_needed
        //    or get_credentials directly (or register get_credentials as a Tauri IPC command).
        if rel != "keychain.rs" && rel != "gateway.rs" {
            for (line_no, code) in &lines {
                if code.contains("refresh_credentials_if_needed(") {
                    violations.push(format!(
                        "[direct-refresh] {rel}:{line_no}: {}",
                        code.trim()
                    ));
                }
                if code.contains("get_credentials") {
                    violations.push(format!(
                        "[direct-credentials-read] {rel}:{line_no}: {}",
                        code.trim()
                    ));
                }
            }
        }
        if rel == "keychain.rs" {
            for idx in 0..lines.len() {
                if lines[idx].1.contains("pub async fn get_credentials(")
                    && idx > 0
                    && lines[idx - 1].1.contains("tauri::command")
                {
                    violations.push(format!(
                        "[ipc-raw-token-leak] {rel}:{}: get_credentials must not be a #[tauri::command]",
                        lines[idx].0
                    ));
                }
            }
        }

        // 2. Runtime modules must not cache a copy of the JWT in a struct field (`token: String`).
        if matches!(
            rel.as_str(),
            "agent.rs" | "rooms.rs" | "hub_events.rs" | "tray.rs" | "chat_files.rs" | "http_proxy.rs" | "tools_runner.rs"
        ) {
            for (line_no, code) in &lines {
                let compact: String = code.chars().filter(|c| !c.is_whitespace()).collect();
                if compact.contains("token:String,")
                    || compact.contains("pubtoken:String,")
                    || compact.contains("access_token:String,")
                    || compact.contains("pubaccess_token:String,")
                {
                    violations.push(format!(
                        "[cached-token-field] {rel}:{line_no}: {}",
                        code.trim()
                    ));
                }
            }
        }

        // 3. tools_runner.rs must never pass any token in child process env vars or accept token in spawn/for_step.
        if rel == "tools_runner.rs" {
            for (line_no, code) in &lines {
                if (code.contains(".env(") && code.to_lowercase().contains("token"))
                    || (code.contains("fn spawn(") && code.contains("token"))
                    || (code.contains("fn for_step(") && code.contains("token"))
                {
                    violations.push(format!(
                        "[tools-runner-token] {rel}:{line_no}: {}",
                        code.trim()
                    ));
                }
            }
        }
    }

    assert!(
        violations.is_empty(),
        "Single-token-holder violations found in Rust ({}):\n{}",
        violations.len(),
        violations.join("\n")
    );
}

#[test]
fn single_request_path_in_apple_watch_swift() {
    let watch_dir = repo_root()
        .join("src-tauri")
        .join("gen")
        .join("apple")
        .join("WebbeeWatch");
    if !watch_dir.exists() {
        return;
    }
    let mut swift_files = Vec::new();
    collect_files(&watch_dir, "swift", &mut swift_files);
    swift_files.sort();

    let mut bearer_sites: Vec<String> = Vec::new();
    let mut watch_violations: Vec<String> = Vec::new();
    for path in &swift_files {
        let rel = path
            .strip_prefix(&watch_dir)
            .unwrap()
            .to_string_lossy()
            .replace('\\', "/");
        let content = fs::read_to_string(path).expect("read swift source");
        for (idx, raw) in content.lines().enumerate() {
            let trimmed = raw.trim();
            if trimmed.starts_with("//") {
                continue;
            }
            if trimmed.contains("Bearer ") || trimmed.contains("\"Authorization\"") {
                bearer_sites.push(format!("{rel}:{}: {trimmed}", idx + 1));
            }
            if rel != "WatchAuthStore.swift" && rel != "WatchGatewayClient.swift" {
                if trimmed.contains("ensureFreshAccessToken")
                    || trimmed.contains("accessToken")
                    || trimmed.contains("refreshToken")
                {
                    watch_violations.push(format!("[watch-token-leak] {rel}:{}: {trimmed}", idx + 1));
                }
            }
        }
    }

    assert!(
        bearer_sites.len() == 1 && bearer_sites[0].starts_with("WatchGatewayClient.swift:"),
        "Expected EXACTLY ONE Bearer Authorization site in WatchGatewayClient.swift, found {}:\n{}",
        bearer_sites.len(),
        bearer_sites.join("\n")
    );
    assert!(
        watch_violations.is_empty(),
        "Apple Watch callers outside WatchAuthStore/WatchGatewayClient must not access raw tokens ({}):\n{}",
        watch_violations.len(),
        watch_violations.join("\n")
    );
}

#[test]
fn single_config_source_and_no_duplication_in_rust() {
    let src_dir = repo_root().join("src-tauri").join("src");
    let mut rs_files = Vec::new();
    collect_files(&src_dir, "rs", &mut rs_files);
    rs_files.sort();

    let mut violations: Vec<String> = Vec::new();
    let forbidden_literals = [
        "\"https://auth.imperal.io\"",
        "\"https://panel.imperal.io\"",
        "\"auth.imperal.io\"",
        "\"panel.imperal.io\"",
        "ends_with(\".imperal.io\")",
    ];
    let forbidden_dup_fns = [
        "fn base64_encode(",
        "fn base64_decode(",
        "fn b64_encode(",
        "fn b64_decode(",
        "fn sha256_hex(",
        "struct StreamingSha256",
        "fn build_tree_snapshot(",
        "fn detect_verify_cmd(",
    ];

    for path in &rs_files {
        let rel = path
            .strip_prefix(&src_dir)
            .unwrap()
            .to_string_lossy()
            .replace('\\', "/");
        if rel == "gateway.rs" {
            continue;
        }
        let content = fs::read_to_string(path).expect("read rust source");
        for (line_no, code) in rust_prod_lines(&content) {
            for pat in forbidden_literals {
                if code.contains(pat) {
                    violations.push(format!(
                        "[hardcoded-imperal-url] {rel}:{line_no}: {}",
                        code.trim()
                    ));
                }
            }
            for pat in forbidden_dup_fns {
                if code.contains(pat) {
                    violations.push(format!(
                        "[duplicated-helper] {rel}:{line_no}: {}",
                        code.trim()
                    ));
                }
            }
            if rel != "mcp.rs" && code.contains("Client::builder(") {
                violations.push(format!(
                    "[ad-hoc-http-client] {rel}:{line_no}: {}",
                    code.trim()
                ));
            }
            if code.contains("\"desktop-0.") {
                violations.push(format!(
                    "[hardcoded-version] {rel}:{line_no}: {}",
                    code.trim()
                ));
            }
        }
    }

    assert!(
        violations.is_empty(),
        "Hardcoded Imperal URLs/versions or duplicated crypto/HTTP/Base64 helpers found outside gateway.rs ({}):\n{}",
        violations.len(),
        violations.join("\n")
    );
}
