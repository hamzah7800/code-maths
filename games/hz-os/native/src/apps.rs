// HZ OS 0.1 native companion — approved application allowlist, tracked launching and
// host package-manager integration with explicit approval (no shell, no silent elevation).
use crate::procs::ProcessRegistry;
use crate::util::{run_capture, which_binary, ApiErr, ApiResult};
use crate::json;
use crate::json::Value;
use std::path::PathBuf;
use std::time::Duration;

pub struct ApprovedApp {
    pub id: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    pub category: &'static str,
    pub kind: &'static str,
    pub binaries: &'static [&'static str],
}

pub const APPROVED_APPS: &[ApprovedApp] = &[
    ApprovedApp { id: "firefox", name: "Firefox", description: "Mozilla Firefox web browser", category: "Browsers", kind: "native", binaries: &["firefox", "firefox-esr"] },
    ApprovedApp { id: "gimp", name: "GIMP", description: "GNU Image Manipulation Program", category: "Entertainment", kind: "native", binaries: &["gimp"] },
    ApprovedApp { id: "vlc", name: "VLC", description: "VLC media player", category: "Entertainment", kind: "native", binaries: &["vlc"] },
    ApprovedApp { id: "htop", name: "htop", description: "Interactive process viewer (runs with logged output; no TTY is allocated)", category: "Utilities", kind: "native", binaries: &["htop"] },
    ApprovedApp { id: "code", name: "VS Code", description: "Visual Studio Code / VSCodium editor", category: "Development", kind: "native", binaries: &["code", "codium"] },
    ApprovedApp { id: "libreoffice", name: "LibreOffice", description: "LibreOffice office suite", category: "Productivity", kind: "native", binaries: &["libreoffice"] },
    ApprovedApp { id: "supertuxkart", name: "SuperTuxKart", description: "SuperTuxKart native racing game", category: "Games", kind: "native-game", binaries: &["supertuxkart"] },
];

pub fn find_app(id: &str) -> Option<&'static ApprovedApp> {
    APPROVED_APPS.iter().find(|a| a.id == id)
}

fn find_app_binary(app: &ApprovedApp) -> Option<PathBuf> {
    for name in app.binaries {
        if let Some(path) = which_binary(name) {
            return Some(path);
        }
    }
    None
}

pub fn apps_json() -> Value {
    let list: Vec<Value> = APPROVED_APPS
        .iter()
        .map(|app| {
            let binary = find_app_binary(app);
            json!({
                "id": app.id,
                "name": app.name,
                "description": app.description,
                "category": app.category,
                "kind": app.kind,
                "installed": binary.is_some(),
                "allowed": true,
                "binary": binary.map(|p| p.to_string_lossy().to_string()),
            })
        })
        .collect();
    json!({ "apps": list, "scope": "approved allowlist only; arbitrary executables and shell commands are rejected" })
}

pub fn launch_app(registry: &ProcessRegistry, app_id: &str, approve: bool) -> ApiResult<Value> {
    if !approve {
        return Err(ApiErr::new(400, "APPROVAL_REQUIRED", "Explicit approval (approve=true) is required to launch a native application"));
    }
    let app = find_app(app_id).ok_or_else(|| ApiErr::new(403, "APP_NOT_APPROVED", "Application is not in the native runtime approved allowlist"))?;
    let binary = find_app_binary(app).ok_or_else(|| ApiErr::new(404, "APP_NOT_INSTALLED", format!("Approved application '{}' is not installed on this host", app.id)))?;
    let (process_id, pid) = registry.spawn_tracked(&binary, &[], &[], None, &format!("app:{}", app.id), app.name)?;
    Ok(json!({
        "ok": true,
        "appId": app.id,
        "processId": process_id,
        "pid": pid,
        "message": format!("Started approved application {} (pid {})", app.name, pid),
    }))
}

/* ---------- package manager integration ---------- */
const PACKAGE_IDS: &[&str] = &["firefox", "gimp", "vlc", "htop", "code", "libreoffice", "supertuxkart"];

struct Manager {
    id: &'static str,
    binary: PathBuf,
}

fn detect_manager() -> Option<Manager> {
    for (id, candidates) in [
        ("apt", &["apt-get", "apt"][..]),
        ("dnf", &["dnf"][..]),
        ("pacman", &["pacman"][..]),
    ] {
        for name in candidates {
            if let Some(binary) = which_binary(name) {
                return Some(Manager { id, binary });
            }
        }
    }
    None
}

fn is_root() -> bool {
    let id = which_binary("id").unwrap_or_else(|| PathBuf::from("id"));
    run_capture(&id, &["-u"], Duration::from_secs(2)).map(|r| r.success && r.stdout.trim() == "0").unwrap_or(false)
}

fn package_installed(manager: &Manager, pkg: &str) -> Option<(bool, Option<String>)> {
    match manager.id {
        "apt" => {
            let dpkg = which_binary("dpkg-query").unwrap_or_else(|| PathBuf::from("dpkg-query"));
            let res = run_capture(&dpkg, &["-W", "-f=${Status}|${Version}\n", pkg], Duration::from_secs(4))?;
            let line = res.stdout.lines().next().unwrap_or("").trim();
            let installed = res.success && line.contains("install ok installed");
            let version = if installed { line.split('|').nth(1).map(|s| s.to_string()).filter(|s| !s.is_empty()) } else { None };
            Some((installed, version))
        }
        "dnf" => {
            let rpm = which_binary("rpm").unwrap_or_else(|| PathBuf::from("rpm"));
            let res = run_capture(&rpm, &["-q", "--qf", "%{VERSION}-%{RELEASE}\n", pkg], Duration::from_secs(4))?;
            let installed = res.success;
            Some((installed, if installed { res.stdout.lines().next().map(|s| s.trim().to_string()) } else { None }))
        }
        "pacman" => {
            let res = run_capture(&manager.binary, &["-Q", pkg], Duration::from_secs(4))?;
            let installed = res.success;
            let version = if installed { res.stdout.split_whitespace().nth(1).map(|s| s.to_string()) } else { None };
            Some((installed, version))
        }
        _ => None,
    }
}

fn pm_args(action: &str, manager: &Manager, pkg: &str) -> Vec<String> {
    match (manager.id, action) {
        ("apt", "install") => vec!["install".into(), "-y".into(), pkg.into()],
        ("apt", _) => vec!["remove".into(), "-y".into(), pkg.into()],
        ("dnf", "install") => vec!["install".into(), "-y".into(), pkg.into()],
        ("dnf", _) => vec!["remove".into(), "-y".into(), pkg.into()],
        ("pacman", "install") => vec!["-S".into(), "--noconfirm".into(), pkg.into()],
        ("pacman", _) => vec!["-R".into(), "--noconfirm".into(), pkg.into()],
        _ => Vec::new(),
    }
}

pub fn packages_json() -> Value {
    let root = is_root();
    let pkexec = which_binary("pkexec");
    match detect_manager() {
        None => json!({
            "manager": "none",
            "elevated": root,
            "canElevate": false,
            "canInstall": false,
            "packages": PACKAGE_IDS.iter().map(|id| json!({ "id": id, "name": id, "installed": false, "installedVersion": null })).collect::<Vec<_>>(),
            "note": "No supported package manager (apt, dnf or pacman) was detected on PATH.",
        }),
        Some(manager) => {
            let packages: Vec<Value> = PACKAGE_IDS
                .iter()
                .map(|pkg| {
                    let (installed, version) = package_installed(&manager, pkg).unwrap_or((false, None));
                    json!({ "id": pkg, "name": pkg, "installed": installed, "installedVersion": version })
                })
                .collect();
            let can_elevate = root || pkexec.is_some();
            json!({
                "manager": manager.id,
                "managerPath": manager.binary.to_string_lossy(),
                "elevated": root,
                "canElevate": can_elevate,
                "canInstall": can_elevate,
                "pkexecAvailable": pkexec.is_some(),
                "packages": packages,
                "note": if root {
                    "Runtime is running as root; package actions still require explicit approval for each package."
                } else if pkexec.is_some() {
                    "Package actions use pkexec so the host polkit agent shows its own administrator authorization dialog. HZ OS never collects passwords and never runs sudo silently."
                } else {
                    "Administrator authorization is unavailable (runtime not root and pkexec/polkit not found). HZ OS will not run sudo silently; configure host authorization first."
                },
            })
        }
    }
}

fn package_action(package_id: &str, action: &str, approve: bool) -> ApiResult<Value> {
    if !approve {
        return Err(ApiErr::new(400, "APPROVAL_REQUIRED", "Explicit approval (approve=true) is required for native package actions"));
    }
    if !PACKAGE_IDS.contains(&package_id) {
        return Err(ApiErr::new(403, "PACKAGE_NOT_APPROVED", "Package is not in the native runtime allowlist"));
    }
    let manager = detect_manager().ok_or_else(|| ApiErr::new(400, "NO_PACKAGE_MANAGER", "No supported package manager (apt, dnf or pacman) was detected"))?;
    let args = pm_args(action, &manager, package_id);
    if args.is_empty() {
        return Err(ApiErr::new(400, "UNSUPPORTED_MANAGER", "Unsupported package manager for this action"));
    }
    let root = is_root();
    let (program, full_args): (PathBuf, Vec<String>) = if root {
        (manager.binary.clone(), args)
    } else if let Some(pkexec) = which_binary("pkexec") {
        let mut v = vec![manager.binary.to_string_lossy().to_string()];
        v.extend(args);
        (pkexec, v)
    } else {
        return Err(ApiErr::new(409, "ELEVATION_REQUIRED", "Package manager needs administrator authorization. HZ OS will not run sudo silently or ask for a password. Run the runtime as root in a controlled session or make pkexec/polkit available so the host shows its own authorization dialog."));
    };
    let arg_refs: Vec<&str> = full_args.iter().map(|s| s.as_str()).collect();
    let res = run_capture(&program, &arg_refs, Duration::from_secs(120))
        .ok_or_else(|| ApiErr::new(504, "PACKAGE_TIMEOUT", "Host package manager did not finish within 120 seconds"))?;
    let tail = |s: &str| -> String {
        let chars: Vec<char> = s.chars().collect();
        let start = chars.len().saturating_sub(600);
        chars[start..].iter().collect::<String>().trim().to_string()
    };
    if !res.success {
        let detail = if !res.stderr.trim().is_empty() { tail(&res.stderr) } else { tail(&res.stdout) };
        let code = if !root && program.ends_with("pkexec") { "ELEVATION_FAILED" } else if action == "install" { "PACKAGE_INSTALL_FAILED" } else { "PACKAGE_UNINSTALL_FAILED" };
        return Err(ApiErr::new(if code == "ELEVATION_FAILED" { 409 } else { 500 }, code, format!("Host package manager failed ({}): {}", manager.id, if detail.is_empty() { "no output".to_string() } else { detail })));
    }
    let message = if action == "install" { format!("Native package '{}' installed through {}", package_id, manager.id) } else { format!("Native package '{}' removed through {}", package_id, manager.id) };
    Ok(json!({
        "ok": true,
        "packageId": package_id,
        "manager": manager.id,
        "message": message,
        "outputTail": tail(&res.stdout),
    }))
}

pub fn package_install(package_id: &str, approve: bool) -> ApiResult<Value> {
    package_action(package_id, "install", approve)
}

pub fn package_uninstall(package_id: &str, approve: bool) -> ApiResult<Value> {
    package_action(package_id, "uninstall", approve)
}
