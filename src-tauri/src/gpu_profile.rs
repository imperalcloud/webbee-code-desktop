//! Cross-platform GPU detection and WebView rendering optimization profiles
//! for NVIDIA, AMD Radeon (`amdgpu` / `radeon`), Intel, and Apple GPUs.
//!
//! Responsibilities:
//! 1. Detect GPU vendors and display backend (Linux sysfs PCI vendor IDs + kernel driver
//!    modules + Wayland/X11, Windows PCI `VEN_` registry strings, macOS target arch).
//! 2. Compute deterministic, user-overridable optimization policies (`WEBBEE_GPU_PROFILE`,
//!    `WEBBEE_ENABLE_DMABUF`, `WEBKIT_DISABLE_DMABUF_RENDERER`, `WEBKIT_DISABLE_COMPOSITING_MODE`).
//! 3. Apply Linux WebKitGTK environment variables *before* GTK/Tauri initializes and configure
//!    `webkit2gtk::Settings` (hardware acceleration policy + smooth scrolling) per window.
//! 4. Build Windows WebView2 `additional_browser_args` preserving wry's default disabled features
//!    while avoiding AMD Radeon / NVIDIA MPO swapchain flicker and unstable backends.
//! 5. Expose structured `GpuRuntimeProfile` telemetry via `get_desktop_info` so the frontend
//!    adapts expensive CSS effects (`backdrop-filter`) when running in safe-compositing/software mode.

use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

/// Canonical PCI vendor IDs (hex, lowercase, with or without `0x`).
pub const PCI_VENDOR_NVIDIA: &str = "10de";
pub const PCI_VENDOR_AMD: &str = "1002";
pub const PCI_VENDOR_INTEL: &str = "8086";

/// Default WebView2 disabled features passed by `wry` that must be preserved when
/// supplying custom `additional_browser_args`.
pub const WRY_DEFAULT_DISABLED_FEATURES: &str =
    "msWebOOUI,msPdfOOUI,msSmartScreenProtection";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum GpuVendor {
    Nvidia,
    Amd,
    Intel,
    Apple,
    Other,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum DisplayServer {
    Wayland,
    X11,
    Windows,
    Macos,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum GpuOptimizationMode {
    Hardware,
    SafeCompositing,
    Software,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GpuProfileOverride {
    Auto,
    Hardware,
    SafeCompositing,
    Software,
}

/// Raw detected hardware & display environment snapshot (pure data for unit testing).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GpuDetectionSnapshot {
    pub has_nvidia: bool,
    pub has_amd: bool,
    pub has_intel: bool,
    pub has_apple: bool,
    pub has_other: bool,
    /// True when legacy Linux `radeon` kernel module is active without `amdgpu`.
    pub legacy_radeon_driver: bool,
    pub display_server: DisplayServer,
}

/// Environment overrides supplied by the user or outer wrapper.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct GpuEnvOverrides {
    pub profile_override: Option<String>,
    pub existing_dmabuf_env: Option<String>,
    pub allow_dmabuf_override: Option<String>,
    pub existing_compositing_env: Option<String>,
    pub existing_gl_threaded_env: Option<String>,
    pub existing_libgl_software_env: Option<String>,
}

/// Actionable Linux WebKitGTK environment plan computed from `GpuDetectionSnapshot` + overrides.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinuxWebKitPlan {
    pub set_disable_dmabuf: bool,
    pub set_disable_compositing: bool,
    pub set_gl_threaded_off: bool,
    pub set_libgl_software: bool,
    pub webkit_hw_accel: WebKitHwAccelPolicy,
    pub mode: GpuOptimizationMode,
    pub dmabuf_disabled_effective: bool,
    pub reduced_effects: bool,
    pub reason: &'static str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum WebKitHwAccelPolicy {
    OnDemand,
    Always,
    Never,
}

/// Runtime GPU optimization summary returned in `DesktopInfo`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GpuRuntimeProfile {
    pub vendor: GpuVendor,
    pub vendors: Vec<GpuVendor>,
    pub is_hybrid: bool,
    pub display_server: DisplayServer,
    pub mode: GpuOptimizationMode,
    pub dmabuf_disabled: bool,
    pub reduced_effects: bool,
    pub backend: String,
    pub reason: String,
}

/// Parse a PCI vendor string from Linux sysfs (`/sys/class/drm/card*/device/vendor`, e.g. `"0x1002\n"`)
/// or a Windows PnP / PCI device string (e.g. `"PCI\\VEN_10DE&DEV_2684..."`).
pub fn parse_pci_vendor(raw: &str) -> Option<GpuVendor> {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return None;
    }

    // Check Windows-style `ven_XXXX` tokens first
    if let Some(pos) = lower.find("ven_") {
        let hex = &lower[pos + 4..];
        let code: String = hex.chars().take(4).collect();
        return classify_pci_vendor_hex(&code);
    }

    // Check Linux sysfs hex format (`0x1002`, `10de`, etc.)
    let stripped = lower.strip_prefix("0x").unwrap_or(&lower);
    if stripped.len() == 4 && stripped.chars().all(|c| c.is_ascii_hexdigit()) {
        return classify_pci_vendor_hex(stripped);
    }

    // Keyword fallback for descriptive adapter strings
    if lower.contains("nvidia") || lower.contains("geforce") || lower.contains("rtx") || lower.contains("quadro") {
        return Some(GpuVendor::Nvidia);
    }
    if lower.contains("radeon") || lower.contains("amd") || lower.contains("advanced micro devices") {
        return Some(GpuVendor::Amd);
    }
    if lower.contains("intel") || lower.contains("iris") || lower.contains("uhd graphics") {
        return Some(GpuVendor::Intel);
    }
    if lower.contains("apple") {
        return Some(GpuVendor::Apple);
    }
    None
}

fn classify_pci_vendor_hex(hex4: &str) -> Option<GpuVendor> {
    match hex4 {
        PCI_VENDOR_NVIDIA => Some(GpuVendor::Nvidia),
        PCI_VENDOR_AMD => Some(GpuVendor::Amd),
        PCI_VENDOR_INTEL => Some(GpuVendor::Intel),
        // Known virtual GPU PCI vendors (VirtIO, QEMU/Bochs, VMware, VirtualBox, Red Hat QXL)
        "1af4" | "1234" | "15ad" | "80ee" | "1b36" => Some(GpuVendor::Other),
        s if s.len() == 4 && s.chars().all(|c| c.is_ascii_hexdigit()) => Some(GpuVendor::Other),
        _ => None,
    }
}

pub fn parse_profile_override(raw: Option<&str>) -> GpuProfileOverride {
    match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("hardware" | "hw" | "full" | "gpu") => GpuProfileOverride::Hardware,
        Some("safe" | "safe-compositing" | "compat" | "compatibility") => {
            GpuProfileOverride::SafeCompositing
        }
        Some("software" | "sw" | "cpu") => GpuProfileOverride::Software,
        _ => GpuProfileOverride::Auto,
    }
}

pub fn detect_linux_display_server_from_env(
    xdg_session_type: Option<&str>,
    wayland_display: Option<&str>,
    x11_display: Option<&str>,
) -> DisplayServer {
    if let Some(st) = xdg_session_type {
        let clean = st.trim().to_ascii_lowercase();
        if clean == "wayland" {
            return DisplayServer::Wayland;
        }
        if clean == "x11" {
            return DisplayServer::X11;
        }
    }
    if wayland_display.is_some_and(|v| !v.trim().is_empty()) {
        return DisplayServer::Wayland;
    }
    if x11_display.is_some_and(|v| !v.trim().is_empty()) {
        return DisplayServer::X11;
    }
    DisplayServer::Unknown
}

fn is_truthy_env(v: Option<&str>) -> bool {
    matches!(
        v.map(|s| s.trim().to_ascii_lowercase()).as_deref(),
        Some("1" | "true" | "yes" | "on")
    )
}

/// Choose primary GPU vendor for reporting & policy precedence.
/// Discrete NVIDIA / AMD Radeon take precedence over integrated Intel when hybrid.
pub fn primary_vendor(snap: &GpuDetectionSnapshot) -> GpuVendor {
    if snap.has_nvidia {
        GpuVendor::Nvidia
    } else if snap.has_amd {
        GpuVendor::Amd
    } else if snap.has_apple {
        GpuVendor::Apple
    } else if snap.has_intel {
        GpuVendor::Intel
    } else if snap.has_other {
        GpuVendor::Other
    } else {
        GpuVendor::Unknown
    }
}

pub fn detected_vendors(snap: &GpuDetectionSnapshot) -> Vec<GpuVendor> {
    let mut out = Vec::new();
    if snap.has_nvidia {
        out.push(GpuVendor::Nvidia);
    }
    if snap.has_amd {
        out.push(GpuVendor::Amd);
    }
    if snap.has_intel {
        out.push(GpuVendor::Intel);
    }
    if snap.has_apple {
        out.push(GpuVendor::Apple);
    }
    if snap.has_other {
        out.push(GpuVendor::Other);
    }
    if out.is_empty() {
        out.push(GpuVendor::Unknown);
    }
    out
}

pub fn is_hybrid_gpu(snap: &GpuDetectionSnapshot) -> bool {
    let count = usize::from(snap.has_nvidia)
        + usize::from(snap.has_amd)
        + usize::from(snap.has_intel)
        + usize::from(snap.has_apple);
    count > 1
}

/// Compute the deterministic Linux WebKitGTK rendering & GPU safety plan.
///
/// Key GPU optimizations:
/// - **NVIDIA** (Wayland & X11): disables WebKitGTK DMA-BUF renderer to eliminate
///   `anon_inode:sync_file` FD leaks, 100% WebKitWebProcess CPU spin, and black Wayland frames;
///   sets `__GL_THREADED_OPTIMIZATIONS=0` to prevent EGL/WebKit multi-process deadlocks.
/// - **AMD Radeon** (`amdgpu` on Wayland, or legacy `radeon` on Wayland/X11): disables
///   WebKitGTK DMA-BUF renderer on Wayland (fixes Mesa radeonsi GBM flicker, garbled frames,
///   and resize artifacts under KDE/GNOME Wayland) while keeping `HardwareAccelerationPolicy::OnDemand`
///   and smooth scrolling enabled. On `amdgpu` + X11, keeps full hardware acceleration enabled.
/// - **User overrides**: respects `WEBBEE_GPU_PROFILE` (`hardware` | `safe` | `software`),
///   `WEBBEE_ENABLE_DMABUF=1`, and any pre-existing `WEBKIT_DISABLE_DMABUF_RENDERER` /
///   `WEBKIT_DISABLE_COMPOSITING_MODE` environment variables.
pub fn compute_linux_webkit_plan(
    snap: &GpuDetectionSnapshot,
    overrides: &GpuEnvOverrides,
) -> LinuxWebKitPlan {
    let explicit_profile = parse_profile_override(overrides.profile_override.as_deref());
    let user_enabled_dmabuf = is_truthy_env(overrides.allow_dmabuf_override.as_deref());
    let existing_dmabuf_set = overrides.existing_dmabuf_env.is_some();
    let existing_dmabuf_disabled = is_truthy_env(overrides.existing_dmabuf_env.as_deref());

    if explicit_profile == GpuProfileOverride::Software {
        let set_disable_dmabuf = !existing_dmabuf_set;
        let set_disable_compositing = overrides.existing_compositing_env.is_none();
        let set_libgl_software = overrides.existing_libgl_software_env.is_none();
        return LinuxWebKitPlan {
            set_disable_dmabuf,
            set_disable_compositing,
            set_gl_threaded_off: false,
            set_libgl_software,
            webkit_hw_accel: WebKitHwAccelPolicy::Never,
            mode: GpuOptimizationMode::Software,
            dmabuf_disabled_effective: existing_dmabuf_disabled || set_disable_dmabuf,
            reduced_effects: true,
            reason: "user override: WEBBEE_GPU_PROFILE=software",
        };
    }

    if explicit_profile == GpuProfileOverride::Hardware {
        return LinuxWebKitPlan {
            set_disable_dmabuf: false,
            set_disable_compositing: false,
            set_gl_threaded_off: false,
            set_libgl_software: false,
            webkit_hw_accel: WebKitHwAccelPolicy::Always,
            mode: GpuOptimizationMode::Hardware,
            dmabuf_disabled_effective: existing_dmabuf_disabled,
            reduced_effects: false,
            reason: "user override: WEBBEE_GPU_PROFILE=hardware",
        };
    }

    if explicit_profile == GpuProfileOverride::SafeCompositing {
        let set_disable_dmabuf = !existing_dmabuf_set && !user_enabled_dmabuf;
        let set_gl_threaded_off = snap.has_nvidia && overrides.existing_gl_threaded_env.is_none();
        return LinuxWebKitPlan {
            set_disable_dmabuf,
            set_disable_compositing: false,
            set_gl_threaded_off,
            set_libgl_software: false,
            webkit_hw_accel: WebKitHwAccelPolicy::OnDemand,
            mode: GpuOptimizationMode::SafeCompositing,
            dmabuf_disabled_effective: existing_dmabuf_disabled || set_disable_dmabuf,
            reduced_effects: true,
            reason: "user override: WEBBEE_GPU_PROFILE=safe-compositing",
        };
    }

    // Automatic vendor + display server heuristics
    let is_wayland = snap.display_server == DisplayServer::Wayland;

    if snap.has_nvidia {
        let want_disable_dmabuf = !existing_dmabuf_set && !user_enabled_dmabuf;
        let dmabuf_disabled_effective = existing_dmabuf_disabled || want_disable_dmabuf;
        let set_gl_threaded_off = overrides.existing_gl_threaded_env.is_none();
        return LinuxWebKitPlan {
            set_disable_dmabuf: want_disable_dmabuf,
            set_disable_compositing: false,
            set_gl_threaded_off,
            set_libgl_software: false,
            webkit_hw_accel: WebKitHwAccelPolicy::OnDemand,
            mode: if dmabuf_disabled_effective {
                GpuOptimizationMode::SafeCompositing
            } else {
                GpuOptimizationMode::Hardware
            },
            dmabuf_disabled_effective,
            reduced_effects: dmabuf_disabled_effective && is_wayland,
            reason: if is_wayland {
                "nvidia-wayland: disable WebKitGTK DMA-BUF & threaded GL for leak-free, flicker-free rendering"
            } else {
                "nvidia-x11: disable WebKitGTK DMA-BUF & threaded GL to prevent sync_file FD leaks"
            },
        };
    }

    if snap.has_amd {
        let need_safe_dmabuf = is_wayland || snap.legacy_radeon_driver;
        let want_disable_dmabuf = need_safe_dmabuf && !existing_dmabuf_set && !user_enabled_dmabuf;
        let dmabuf_disabled_effective = existing_dmabuf_disabled || want_disable_dmabuf;
        return LinuxWebKitPlan {
            set_disable_dmabuf: want_disable_dmabuf,
            set_disable_compositing: false,
            set_gl_threaded_off: false,
            set_libgl_software: false,
            webkit_hw_accel: WebKitHwAccelPolicy::OnDemand,
            mode: if dmabuf_disabled_effective {
                GpuOptimizationMode::SafeCompositing
            } else {
                GpuOptimizationMode::Hardware
            },
            dmabuf_disabled_effective,
            reduced_effects: snap.legacy_radeon_driver || (dmabuf_disabled_effective && is_wayland),
            reason: if snap.legacy_radeon_driver {
                "amd-legacy-radeon: disable WebKitGTK DMA-BUF and reduce blur layers for stable compositing"
            } else if is_wayland {
                "amd-radeon-wayland: disable WebKitGTK DMA-BUF to prevent Mesa GBM flicker & resize artifacts"
            } else {
                "amd-radeon-x11: native amdgpu/Mesa hardware compositing (OnDemand)"
            },
        };
    }

    if snap.has_other && !snap.has_intel && !snap.has_apple {
        let want_disable_dmabuf = is_wayland && !existing_dmabuf_set && !user_enabled_dmabuf;
        let dmabuf_disabled_effective = existing_dmabuf_disabled || want_disable_dmabuf;
        return LinuxWebKitPlan {
            set_disable_dmabuf: want_disable_dmabuf,
            set_disable_compositing: false,
            set_gl_threaded_off: false,
            set_libgl_software: false,
            webkit_hw_accel: WebKitHwAccelPolicy::OnDemand,
            mode: if dmabuf_disabled_effective {
                GpuOptimizationMode::SafeCompositing
            } else {
                GpuOptimizationMode::Hardware
            },
            dmabuf_disabled_effective,
            reduced_effects: dmabuf_disabled_effective,
            reason: "virtual/other-gpu: safe WebKitGTK compositing",
        };
    }

    // Intel iGPU or unknown desktop GPU
    LinuxWebKitPlan {
        set_disable_dmabuf: false,
        set_disable_compositing: false,
        set_gl_threaded_off: false,
        set_libgl_software: false,
        webkit_hw_accel: WebKitHwAccelPolicy::OnDemand,
        mode: if existing_dmabuf_disabled {
            GpuOptimizationMode::SafeCompositing
        } else {
            GpuOptimizationMode::Hardware
        },
        dmabuf_disabled_effective: existing_dmabuf_disabled,
        reduced_effects: existing_dmabuf_disabled,
        reason: "default-linux: WebKitGTK OnDemand hardware acceleration",
    }
}

/// Build deterministic Windows WebView2 Chromium arguments for AMD Radeon & NVIDIA GPUs.
///
/// Always preserves `WRY_DEFAULT_DISABLED_FEATURES` (`msWebOOUI,msPdfOOUI,msSmartScreenProtection`)
/// as required by `tauri::WebviewWindowBuilder::additional_browser_args`.
pub fn build_windows_webview2_args(
    vendor: GpuVendor,
    override_mode: GpuProfileOverride,
) -> String {
    match override_mode {
        GpuProfileOverride::Software => format!(
            "--disable-gpu --disable-gpu-compositing --disable-features={}",
            WRY_DEFAULT_DISABLED_FEATURES
        ),
        GpuProfileOverride::SafeCompositing => format!(
            "--use-angle=d3d11 --disable-direct-composition --disable-features={},DirectCompositionUseNV12DecodeSwapChain",
            WRY_DEFAULT_DISABLED_FEATURES
        ),
        GpuProfileOverride::Hardware => format!(
            "--use-angle=d3d11 --enable-gpu-rasterization --disable-features={}",
            WRY_DEFAULT_DISABLED_FEATURES
        ),
        GpuProfileOverride::Auto => match vendor {
            // AMD Radeon & NVIDIA on Windows 10/11 frequently suffer from MPO (Multi-Plane Overlay)
            // black-screen flicker and checkerboard artifacts on Chromium/WebView2 with NV12/DComp swapchains.
            // Pinning ANGLE D3D11 while disabling NV12 decode swapchain (without forcing --enable-gpu-rasterization
            // past Chromium's driver blocklist) avoids black canvas frames on affected Windows GPUs.
            GpuVendor::Amd | GpuVendor::Nvidia => format!(
                "--use-angle=d3d11 --disable-features={},DirectCompositionUseNV12DecodeSwapChain",
                WRY_DEFAULT_DISABLED_FEATURES
            ),
            _ => format!(
                "--use-angle=d3d11 --disable-features={}",
                WRY_DEFAULT_DISABLED_FEATURES
            ),
        },
    }
}

/// Parse Windows `reg query` output from the Display Adapter class key to detect GPU vendors.
pub fn parse_windows_display_reg_vendors(reg_stdout: &str) -> GpuDetectionSnapshot {
    let mut snap = GpuDetectionSnapshot {
        has_nvidia: false,
        has_amd: false,
        has_intel: false,
        has_apple: false,
        has_other: false,
        legacy_radeon_driver: false,
        display_server: DisplayServer::Windows,
    };
    for line in reg_stdout.lines() {
        if let Some(v) = parse_pci_vendor(line) {
            match v {
                GpuVendor::Nvidia => snap.has_nvidia = true,
                GpuVendor::Amd => snap.has_amd = true,
                GpuVendor::Intel => snap.has_intel = true,
                GpuVendor::Apple => snap.has_apple = true,
                GpuVendor::Other => snap.has_other = true,
                GpuVendor::Unknown => {}
            }
        }
    }
    snap
}

#[cfg(target_os = "linux")]
fn detect_linux_gpu_snapshot() -> GpuDetectionSnapshot {
    let mut snap = GpuDetectionSnapshot {
        has_nvidia: std::path::Path::new("/dev/nvidiactl").exists()
            || std::path::Path::new("/proc/driver/nvidia/version").exists(),
        has_amd: std::path::Path::new("/sys/module/amdgpu").exists()
            || std::path::Path::new("/sys/module/radeon").exists(),
        has_intel: std::path::Path::new("/sys/module/i915").exists()
            || std::path::Path::new("/sys/module/xe").exists(),
        has_apple: false,
        has_other: false,
        legacy_radeon_driver: std::path::Path::new("/sys/module/radeon").exists()
            && !std::path::Path::new("/sys/module/amdgpu").exists(),
        display_server: detect_linux_display_server_from_env(
            std::env::var("XDG_SESSION_TYPE").ok().as_deref(),
            std::env::var("WAYLAND_DISPLAY").ok().as_deref(),
            std::env::var("DISPLAY").ok().as_deref(),
        ),
    };

    if let Ok(entries) = std::fs::read_dir("/sys/class/drm") {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            // Match `card0`, `card1`, ... (ignore connector entries like `card0-DP-1`)
            if !name_str.starts_with("card") || name_str.contains('-') {
                continue;
            }
            let vendor_path = entry.path().join("device/vendor");
            if let Ok(raw) = std::fs::read_to_string(vendor_path) {
                if let Some(v) = parse_pci_vendor(&raw) {
                    match v {
                        GpuVendor::Nvidia => snap.has_nvidia = true,
                        GpuVendor::Amd => snap.has_amd = true,
                        GpuVendor::Intel => snap.has_intel = true,
                        GpuVendor::Apple => snap.has_apple = true,
                        GpuVendor::Other => snap.has_other = true,
                        GpuVendor::Unknown => {}
                    }
                }
            }
        }
    }

    snap
}

#[cfg(target_os = "windows")]
fn detect_windows_gpu_snapshot() -> GpuDetectionSnapshot {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let key = r"HKLM\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}";
    let out = std::process::Command::new("reg")
        .args(["query", key, "/s", "/v", "MatchingDeviceId"])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    if let Ok(o) = out {
        if o.status.success() {
            let stdout = String::from_utf8_lossy(&o.stdout);
            return parse_windows_display_reg_vendors(&stdout);
        }
    }
    GpuDetectionSnapshot {
        has_nvidia: false,
        has_amd: false,
        has_intel: false,
        has_apple: false,
        has_other: false,
        legacy_radeon_driver: false,
        display_server: DisplayServer::Windows,
    }
}

#[cfg(target_os = "macos")]
fn detect_macos_gpu_snapshot() -> GpuDetectionSnapshot {
    let is_apple_silicon = std::env::consts::ARCH == "aarch64";
    GpuDetectionSnapshot {
        has_nvidia: false,
        has_amd: false,
        has_intel: !is_apple_silicon,
        has_apple: is_apple_silicon,
        has_other: false,
        legacy_radeon_driver: false,
        display_server: DisplayServer::Macos,
    }
}

fn current_env_overrides() -> GpuEnvOverrides {
    GpuEnvOverrides {
        profile_override: std::env::var("WEBBEE_GPU_PROFILE").ok(),
        existing_dmabuf_env: std::env::var("WEBKIT_DISABLE_DMABUF_RENDERER").ok(),
        allow_dmabuf_override: std::env::var("WEBBEE_ENABLE_DMABUF").ok(),
        existing_compositing_env: std::env::var("WEBKIT_DISABLE_COMPOSITING_MODE").ok(),
        existing_gl_threaded_env: std::env::var("__GL_THREADED_OPTIMIZATIONS").ok(),
        existing_libgl_software_env: std::env::var("LIBGL_ALWAYS_SOFTWARE").ok(),
    }
}

static ACTIVE_PROFILE: OnceLock<GpuRuntimeProfile> = OnceLock::new();

#[cfg(target_os = "linux")]
static ACTIVE_LINUX_PLAN: OnceLock<LinuxWebKitPlan> = OnceLock::new();

/// Initialize cross-platform GPU runtime optimizations BEFORE GTK/WebKitGTK or WebView2 initializes.
/// Safe to call once on the main thread during startup; caches the resolved `GpuRuntimeProfile`.
pub fn apply_startup_gpu_optimizations() -> &'static GpuRuntimeProfile {
    ACTIVE_PROFILE.get_or_init(|| {
        let overrides = current_env_overrides();

        #[cfg(target_os = "linux")]
        {
            let snap = detect_linux_gpu_snapshot();
            let plan = compute_linux_webkit_plan(&snap, &overrides);
            if plan.set_disable_dmabuf {
                std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
            }
            if plan.set_disable_compositing {
                std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
            }
            if plan.set_gl_threaded_off {
                std::env::set_var("__GL_THREADED_OPTIMIZATIONS", "0");
            }
            if plan.set_libgl_software {
                std::env::set_var("LIBGL_ALWAYS_SOFTWARE", "1");
            }
            let _ = ACTIVE_LINUX_PLAN.set(plan.clone());
            return GpuRuntimeProfile {
                vendor: primary_vendor(&snap),
                vendors: detected_vendors(&snap),
                is_hybrid: is_hybrid_gpu(&snap),
                display_server: snap.display_server,
                mode: plan.mode,
                dmabuf_disabled: plan.dmabuf_disabled_effective,
                reduced_effects: plan.reduced_effects,
                backend: "webkitgtk".to_string(),
                reason: plan.reason.to_string(),
            };
        }

        #[cfg(target_os = "windows")]
        {
            let snap = detect_windows_gpu_snapshot();
            let vendor = primary_vendor(&snap);
            let ov = parse_profile_override(overrides.profile_override.as_deref());
            let (mode, reduced_effects, reason) = match ov {
                GpuProfileOverride::Software => (
                    GpuOptimizationMode::Software,
                    true,
                    "user override: WEBBEE_GPU_PROFILE=software",
                ),
                GpuProfileOverride::SafeCompositing => (
                    GpuOptimizationMode::SafeCompositing,
                    true,
                    "user override: WEBBEE_GPU_PROFILE=safe-compositing (D3D11 without DirectComposition)",
                ),
                GpuProfileOverride::Hardware => (
                    GpuOptimizationMode::Hardware,
                    false,
                    "user override: WEBBEE_GPU_PROFILE=hardware (ANGLE D3D11 + GPU rasterization)",
                ),
                GpuProfileOverride::Auto => match vendor {
                    GpuVendor::Amd => (
                        GpuOptimizationMode::Hardware,
                        false,
                        "amd-radeon-windows: ANGLE D3D11 + GPU rasterization without NV12 MPO swapchain flicker",
                    ),
                    GpuVendor::Nvidia => (
                        GpuOptimizationMode::Hardware,
                        false,
                        "nvidia-windows: ANGLE D3D11 + GPU rasterization without NV12 MPO swapchain flicker",
                    ),
                    _ => (
                        GpuOptimizationMode::Hardware,
                        false,
                        "default-windows: WebView2 ANGLE D3D11 + GPU rasterization",
                    ),
                },
            };
            return GpuRuntimeProfile {
                vendor,
                vendors: detected_vendors(&snap),
                is_hybrid: is_hybrid_gpu(&snap),
                display_server: DisplayServer::Windows,
                mode,
                dmabuf_disabled: false,
                reduced_effects,
                backend: "webview2".to_string(),
                reason: reason.to_string(),
            };
        }

        #[cfg(target_os = "macos")]
        {
            let snap = detect_macos_gpu_snapshot();
            let ov = parse_profile_override(overrides.profile_override.as_deref());
            let (mode, reduced_effects, reason) = match ov {
                GpuProfileOverride::Software => (
                    GpuOptimizationMode::Software,
                    true,
                    "user override: WEBBEE_GPU_PROFILE=software",
                ),
                GpuProfileOverride::SafeCompositing => (
                    GpuOptimizationMode::SafeCompositing,
                    true,
                    "user override: WEBBEE_GPU_PROFILE=safe-compositing",
                ),
                _ => (
                    GpuOptimizationMode::Hardware,
                    false,
                    "macos-wkwebview: native Metal compositing",
                ),
            };
            return GpuRuntimeProfile {
                vendor: primary_vendor(&snap),
                vendors: detected_vendors(&snap),
                is_hybrid: is_hybrid_gpu(&snap),
                display_server: DisplayServer::Macos,
                mode,
                dmabuf_disabled: false,
                reduced_effects,
                backend: "wkwebview".to_string(),
                reason: reason.to_string(),
            };
        }

        #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
        {
            let _ = overrides;
            GpuRuntimeProfile {
                vendor: GpuVendor::Unknown,
                vendors: vec![GpuVendor::Unknown],
                is_hybrid: false,
                display_server: DisplayServer::Unknown,
                mode: GpuOptimizationMode::Hardware,
                dmabuf_disabled: false,
                reduced_effects: false,
                backend: "webview".to_string(),
                reason: "default".to_string(),
            }
        }
    })
}

/// Return the active cached `GpuRuntimeProfile` (initializing it if needed).
pub fn active_gpu_profile() -> GpuRuntimeProfile {
    apply_startup_gpu_optimizations().clone()
}

/// Apply platform-specific WebView builder flags consistently across every Desktop window
/// (main window, tools window, offline fallback) so all WebView2 instances share identical
/// browser arguments and data-directory compatibility.
pub fn configure_webview_builder<'a, R, M>(
    builder: tauri::WebviewWindowBuilder<'a, R, M>,
) -> tauri::WebviewWindowBuilder<'a, R, M>
where
    R: tauri::Runtime,
    M: tauri::Manager<R>,
{
    #[cfg(target_os = "windows")]
    {
        let profile = active_gpu_profile();
        let ov = parse_profile_override(std::env::var("WEBBEE_GPU_PROFILE").ok().as_deref());
        let args = build_windows_webview2_args(profile.vendor, ov);
        return builder.additional_browser_args(&args);
    }

    #[cfg(not(target_os = "windows"))]
    {
        builder
    }
}

/// Apply per-window Linux WebKitGTK settings (`hardware_acceleration_policy`).
#[cfg(target_os = "linux")]
pub fn configure_linux_webview_settings(window: &tauri::WebviewWindow) {
    let policy = ACTIVE_LINUX_PLAN
        .get()
        .map(|p| p.webkit_hw_accel)
        .unwrap_or(WebKitHwAccelPolicy::OnDemand);

    let _ = window.with_webview(move |wv| {
        use webkit2gtk::{HardwareAccelerationPolicy, SettingsExt, WebViewExt};
        let view = wv.inner();
        if let Some(settings) = WebViewExt::settings(&view) {
            let wk_policy = match policy {
                WebKitHwAccelPolicy::OnDemand => HardwareAccelerationPolicy::OnDemand,
                WebKitHwAccelPolicy::Always => HardwareAccelerationPolicy::Always,
                WebKitHwAccelPolicy::Never => HardwareAccelerationPolicy::Never,
            };
            settings.set_hardware_acceleration_policy(wk_policy);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn linux_snap(
        has_nvidia: bool,
        has_amd: bool,
        has_intel: bool,
        legacy_radeon_driver: bool,
        display_server: DisplayServer,
    ) -> GpuDetectionSnapshot {
        GpuDetectionSnapshot {
            has_nvidia,
            has_amd,
            has_intel,
            has_apple: false,
            has_other: false,
            legacy_radeon_driver,
            display_server,
        }
    }

    #[test]
    fn parses_linux_sysfs_and_windows_pci_vendor_ids() {
        assert_eq!(parse_pci_vendor("0x10de\n"), Some(GpuVendor::Nvidia));
        assert_eq!(parse_pci_vendor("0x1002\n"), Some(GpuVendor::Amd));
        assert_eq!(parse_pci_vendor("0x8086"), Some(GpuVendor::Intel));
        assert_eq!(parse_pci_vendor("0x1af4"), Some(GpuVendor::Other));
        assert_eq!(
            parse_pci_vendor(r"PCI\VEN_1002&DEV_744C&SUBSYS_0E3A1002"),
            Some(GpuVendor::Amd)
        );
        assert_eq!(
            parse_pci_vendor(r"PCI\VEN_10DE&DEV_2684&REV_A1"),
            Some(GpuVendor::Nvidia)
        );
        assert_eq!(parse_pci_vendor("AMD Radeon RX 7900 XTX"), Some(GpuVendor::Amd));
        assert_eq!(parse_pci_vendor("NVIDIA GeForce RTX 4090"), Some(GpuVendor::Nvidia));
        assert_eq!(parse_pci_vendor(""), None);
    }

    #[test]
    fn nvidia_linux_wayland_and_x11_disable_dmabuf_and_threaded_gl() {
        let wayland = linux_snap(true, false, false, false, DisplayServer::Wayland);
        let plan_w = compute_linux_webkit_plan(&wayland, &GpuEnvOverrides::default());
        assert!(plan_w.set_disable_dmabuf);
        assert!(!plan_w.set_disable_compositing);
        assert!(plan_w.set_gl_threaded_off);
        assert_eq!(plan_w.mode, GpuOptimizationMode::SafeCompositing);
        assert!(plan_w.reduced_effects);
        assert_eq!(plan_w.webkit_hw_accel, WebKitHwAccelPolicy::OnDemand);

        let x11 = linux_snap(true, false, false, false, DisplayServer::X11);
        let plan_x = compute_linux_webkit_plan(&x11, &GpuEnvOverrides::default());
        assert!(plan_x.set_disable_dmabuf);
        assert!(plan_x.set_gl_threaded_off);
        assert_eq!(plan_x.mode, GpuOptimizationMode::SafeCompositing);
        assert!(!plan_x.reduced_effects);
    }

    #[test]
    fn amd_radeon_linux_wayland_vs_x11_vs_legacy_driver() {
        // Modern amdgpu on Wayland: disable DMABUF to prevent Mesa GBM flicker/black frames
        let radeon_wayland = linux_snap(false, true, false, false, DisplayServer::Wayland);
        let plan_w = compute_linux_webkit_plan(&radeon_wayland, &GpuEnvOverrides::default());
        assert!(plan_w.set_disable_dmabuf);
        assert!(!plan_w.set_disable_compositing);
        assert!(!plan_w.set_gl_threaded_off);
        assert_eq!(plan_w.mode, GpuOptimizationMode::SafeCompositing);
        assert!(plan_w.reduced_effects);

        // Modern amdgpu on X11: native hardware compositing stays enabled
        let radeon_x11 = linux_snap(false, true, false, false, DisplayServer::X11);
        let plan_x = compute_linux_webkit_plan(&radeon_x11, &GpuEnvOverrides::default());
        assert!(!plan_x.set_disable_dmabuf);
        assert_eq!(plan_x.mode, GpuOptimizationMode::Hardware);
        assert!(!plan_x.reduced_effects);

        // Legacy radeon driver on X11: safe compositing + DMABUF disabled
        let legacy_x11 = linux_snap(false, true, false, true, DisplayServer::X11);
        let plan_l = compute_linux_webkit_plan(&legacy_x11, &GpuEnvOverrides::default());
        assert!(plan_l.set_disable_dmabuf);
        assert_eq!(plan_l.mode, GpuOptimizationMode::SafeCompositing);
        assert!(plan_l.reduced_effects);
    }

    #[test]
    fn hybrid_amd_plus_nvidia_prioritizes_nvidia_safety() {
        let hybrid = linux_snap(true, true, false, false, DisplayServer::Wayland);
        assert!(is_hybrid_gpu(&hybrid));
        assert_eq!(primary_vendor(&hybrid), GpuVendor::Nvidia);
        assert_eq!(
            detected_vendors(&hybrid),
            vec![GpuVendor::Nvidia, GpuVendor::Amd]
        );
        let plan = compute_linux_webkit_plan(&hybrid, &GpuEnvOverrides::default());
        assert!(plan.set_disable_dmabuf);
        assert!(plan.set_gl_threaded_off);
    }

    #[test]
    fn user_overrides_are_strictly_respected() {
        let radeon_wayland = linux_snap(false, true, false, false, DisplayServer::Wayland);

        // WEBBEE_ENABLE_DMABUF=1 lets users opt back into Wayland DMABUF
        let opt_in = compute_linux_webkit_plan(
            &radeon_wayland,
            &GpuEnvOverrides {
                allow_dmabuf_override: Some("1".to_string()),
                ..Default::default()
            },
        );
        assert!(!opt_in.set_disable_dmabuf);
        assert_eq!(opt_in.mode, GpuOptimizationMode::Hardware);
        assert!(!opt_in.reduced_effects);

        // WEBBEE_GPU_PROFILE=hardware forces Always HW accel
        let forced_hw = compute_linux_webkit_plan(
            &radeon_wayland,
            &GpuEnvOverrides {
                profile_override: Some("hardware".to_string()),
                ..Default::default()
            },
        );
        assert!(!forced_hw.set_disable_dmabuf);
        assert_eq!(forced_hw.webkit_hw_accel, WebKitHwAccelPolicy::Always);
        assert_eq!(forced_hw.mode, GpuOptimizationMode::Hardware);

        // WEBBEE_GPU_PROFILE=software forces full software fallback
        let forced_sw = compute_linux_webkit_plan(
            &radeon_wayland,
            &GpuEnvOverrides {
                profile_override: Some("software".to_string()),
                ..Default::default()
            },
        );
        assert!(forced_sw.set_disable_dmabuf);
        assert!(forced_sw.set_disable_compositing);
        assert!(forced_sw.set_libgl_software);
        assert_eq!(forced_sw.webkit_hw_accel, WebKitHwAccelPolicy::Never);
        assert_eq!(forced_sw.mode, GpuOptimizationMode::Software);
        assert!(forced_sw.reduced_effects);

        // Pre-existing WEBKIT_DISABLE_DMABUF_RENDERER=0 is never overwritten
        let user_env = compute_linux_webkit_plan(
            &radeon_wayland,
            &GpuEnvOverrides {
                existing_dmabuf_env: Some("0".to_string()),
                ..Default::default()
            },
        );
        assert!(!user_env.set_disable_dmabuf);
        assert!(!user_env.dmabuf_disabled_effective);
    }

    #[test]
    fn windows_webview2_args_preserve_wry_defaults_and_tune_for_radeon_nvidia() {
        let amd_args = build_windows_webview2_args(GpuVendor::Amd, GpuProfileOverride::Auto);
        assert!(amd_args.contains(WRY_DEFAULT_DISABLED_FEATURES));
        assert!(amd_args.contains("--use-angle=d3d11"));
        assert!(!amd_args.contains("--enable-gpu-rasterization"));
        assert!(amd_args.contains("DirectCompositionUseNV12DecodeSwapChain"));

        let nv_args = build_windows_webview2_args(GpuVendor::Nvidia, GpuProfileOverride::Auto);
        assert!(nv_args.contains(WRY_DEFAULT_DISABLED_FEATURES));
        assert!(nv_args.contains("--use-angle=d3d11"));
        assert!(!nv_args.contains("--enable-gpu-rasterization"));

        let hw_args = build_windows_webview2_args(GpuVendor::Amd, GpuProfileOverride::Hardware);
        assert!(hw_args.contains("--enable-gpu-rasterization"));
        assert!(hw_args.contains(WRY_DEFAULT_DISABLED_FEATURES));

        let safe_args =
            build_windows_webview2_args(GpuVendor::Amd, GpuProfileOverride::SafeCompositing);
        assert!(safe_args.contains("--disable-direct-composition"));
        assert!(safe_args.contains(WRY_DEFAULT_DISABLED_FEATURES));

        let sw_args = build_windows_webview2_args(GpuVendor::Nvidia, GpuProfileOverride::Software);
        assert!(sw_args.contains("--disable-gpu"));
        assert!(sw_args.contains("--disable-gpu-compositing"));
        assert!(sw_args.contains(WRY_DEFAULT_DISABLED_FEATURES));
    }

    #[test]
    fn parses_windows_display_registry_output_for_hybrid_systems() {
        let reg_out = r#"
HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}\0000
    MatchingDeviceId    REG_SZ    pci\ven_1002&dev_744c

HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}\0001
    MatchingDeviceId    REG_SZ    pci\ven_8086&dev_a780
"#;
        let snap = parse_windows_display_reg_vendors(reg_out);
        assert!(snap.has_amd);
        assert!(snap.has_intel);
        assert!(!snap.has_nvidia);
        assert!(is_hybrid_gpu(&snap));
        assert_eq!(primary_vendor(&snap), GpuVendor::Amd);
    }

    #[test]
    fn detects_linux_display_server_from_env() {
        assert_eq!(
            detect_linux_display_server_from_env(Some("wayland"), None, Some(":0")),
            DisplayServer::Wayland
        );
        assert_eq!(
            detect_linux_display_server_from_env(Some("x11"), Some("wayland-0"), Some(":0")),
            DisplayServer::X11
        );
        assert_eq!(
            detect_linux_display_server_from_env(None, Some("wayland-0"), None),
            DisplayServer::Wayland
        );
        assert_eq!(
            detect_linux_display_server_from_env(None, None, Some(":0")),
            DisplayServer::X11
        );
        assert_eq!(
            detect_linux_display_server_from_env(None, None, None),
            DisplayServer::Unknown
        );
    }
}
