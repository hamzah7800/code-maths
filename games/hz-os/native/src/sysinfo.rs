// HZ OS 0.1 native companion — approved directories, path validation and system information.
use crate::util::{home_dir, is_executable, read_text_limited, run_capture, which_binary, ApiErr, ApiResult};
use crate::json;
use crate::json::Value;
use std::env;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

#[derive(Clone, Debug)]
pub struct Root {
    pub id: &'static str,
    pub label: &'static str,
    pub path: PathBuf,
}

pub fn approved_roots() -> Vec<Root> {
    let home = match home_dir() { Some(h) => h, None => return Vec::new() };
    let mut roots = Vec::new();
    for (id, label, dir) in [
        ("desktop", "Desktop", "Desktop"),
        ("documents", "Documents", "Documents"),
        ("downloads", "Downloads", "Downloads"),
        ("pictures", "Pictures", "Pictures"),
    ] {
        let candidate = home.join(dir);
        if let Ok(meta) = fs::symlink_metadata(&candidate) {
            if meta.is_dir() && !meta.file_type().is_symlink() {
                if let Ok(canon) = fs::canonicalize(&candidate) {
                    if canon.starts_with(&home) {
                        roots.push(Root { id, label, path: canon });
                    }
                }
            }
        }
    }
    roots
}

pub fn roots_json() -> Value {
    let roots: Vec<Value> = approved_roots()
        .into_iter()
        .map(|r| json!({ "id": r.id, "label": r.label, "path": r.path.to_string_lossy() }))
        .collect();
    json!({ "roots": roots })
}

pub fn find_root(id: &str) -> ApiResult<Root> {
    approved_roots()
        .into_iter()
        .find(|r| r.id == id)
        .ok_or_else(|| ApiErr::new(403, "ROOT_NOT_APPROVED", "Directory root is not in the approved list (Desktop, Documents, Downloads, Pictures)"))
}

pub fn logical_parts(rel: &str) -> ApiResult<Vec<String>> {
    if rel.contains('\0') {
        return Err(ApiErr::bad_request("Path contains a NUL character"));
    }
    let mut parts = Vec::new();
    for part in rel.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            return Err(ApiErr::forbidden("Path traversal (..) is not allowed"));
        }
        parts.push(part.to_string());
    }
    Ok(parts)
}

fn inside_root(path: &Path, root: &Path) -> bool {
    path == root || path.starts_with(root)
}

/// Resolve an existing file or directory under an approved root. Symlinks at the final component
/// are refused so operations cannot follow a link outside the approved directory.
pub fn resolve_existing(root_id: &str, rel: &str, allow_root: bool) -> ApiResult<(Root, PathBuf, String)> {
    let root = find_root(root_id)?;
    let parts = logical_parts(rel)?;
    let mut target = root.path.clone();
    for p in &parts {
        target.push(p);
    }
    let logical = if parts.is_empty() { "/".to_string() } else { format!("/{}", parts.join("/")) };
    let meta = fs::symlink_metadata(&target).map_err(|_| ApiErr::not_found("File or directory not found"))?;
    if meta.file_type().is_symlink() {
        return Err(ApiErr::forbidden("Symbolic links are not accessible through HZ OS native file APIs"));
    }
    let canon = fs::canonicalize(&target).map_err(|_| ApiErr::not_found("File or directory not found"))?;
    if !canon.starts_with(&root.path) {
        return Err(ApiErr::forbidden("Resolved path escapes the approved directory"));
    }
    if !allow_root && canon == root.path {
        return Err(ApiErr::forbidden("This operation is not allowed on the root directory itself"));
    }
    Ok((root, canon, logical))
}

/// Resolve a path for creation/write: parent must exist inside the approved root; final component
/// is a plain file name. Rejects traversal and symlinked targets.
pub fn resolve_parent(root_id: &str, rel: &str) -> ApiResult<(Root, String, PathBuf, String)> {
    let root = find_root(root_id)?;
    let parts = logical_parts(rel)?;
    let filename = parts.last().cloned().ok_or_else(|| ApiErr::bad_request("A file or folder name is required"))?;
    if filename == "." || filename == ".." || filename.contains('\0') {
        return Err(ApiErr::bad_request("Invalid file name"));
    }
    let mut parent = root.path.clone();
    for p in &parts[..parts.len() - 1] {
        parent.push(p);
    }
    let parent_canon = fs::canonicalize(&parent).map_err(|_| ApiErr::not_found("Parent directory does not exist"))?;
    if !parent_canon.starts_with(&root.path) || !parent_canon.is_dir() {
        return Err(ApiErr::forbidden("Parent directory is outside the approved root"));
    }
    let target = parent_canon.join(&filename);
    if let Ok(meta) = fs::symlink_metadata(&target) {
        if meta.file_type().is_symlink() {
            return Err(ApiErr::forbidden("Refusing to write through a symbolic link"));
        }
    }
    let logical = format!("/{}", parts.join("/"));
    Ok((root, logical, parent_canon, filename))
}

/// Resolve an absolute path supplied by the user (for example a .bat file) and require it to be
/// a real file/directory inside an approved root, with no symlink at the final component.
pub fn approved_existing(abs: &str, want_dir: bool) -> ApiResult<(PathBuf, Root)> {
    if abs.trim().is_empty() {
        return Err(ApiErr::bad_request("An absolute path is required"));
    }
    if abs.contains('\0') {
        return Err(ApiErr::bad_request("Path contains a NUL character"));
    }
    let path = PathBuf::from(abs);
    if !path.is_absolute() {
        return Err(ApiErr::bad_request("Path must be absolute (for example /home/you/Downloads/file.bat)"));
    }
    for comp in path.components() {
        match comp {
            Component::ParentDir => return Err(ApiErr::forbidden("Path traversal (..) is not allowed")),
            Component::CurDir => return Err(ApiErr::forbidden("Relative components are not allowed")),
            _ => {}
        }
    }
    let meta = fs::symlink_metadata(&path).map_err(|_| ApiErr::not_found("File or directory not found"))?;
    if meta.file_type().is_symlink() {
        return Err(ApiErr::forbidden("Symbolic links are not accepted"));
    }
    if want_dir && !meta.is_dir() {
        return Err(ApiErr::bad_request("Working directory must be a directory"));
    }
    if !want_dir && !meta.is_file() {
        return Err(ApiErr::bad_request("Path must be a regular file"));
    }
    let canon = fs::canonicalize(&path).map_err(|_| ApiErr::not_found("File or directory not found"))?;
    for root in approved_roots() {
        if canon.starts_with(&root.path) {
            return Ok((canon, root));
        }
    }
    Err(ApiErr::new(403, "PATH_NOT_APPROVED", "Path must be inside an approved directory (Desktop, Documents, Downloads, Pictures)"))
}

fn read_os_release() -> Vec<(String, String)> {
    let mut out = Vec::new();
    if let Some(text) = read_text_limited(Path::new("/etc/os-release"), 64 * 1024) {
        for line in text.lines() {
            if let Some((k, v)) = line.split_once('=') {
                let value = v.trim().trim_matches('"').trim_matches('\'').to_string();
                out.push((k.trim().to_string(), value));
            }
        }
    }
    out
}

fn meminfo_kb() -> (u64, u64) {
    let mut total = 0u64;
    let mut available = 0u64;
    if let Some(text) = read_text_limited(Path::new("/proc/meminfo"), 256 * 1024) {
        for line in text.lines() {
            let mut it = line.split_whitespace();
            let key = it.next().unwrap_or("");
            let val: u64 = it.next().and_then(|v| v.parse().ok()).unwrap_or(0);
            if key == "MemTotal:" { total = val * 1024; }
            if key == "MemAvailable:" { available = val * 1024; }
        }
    }
    (total, available)
}

pub fn detect_environment() -> &'static str {
    let proc_version = read_text_limited(Path::new("/proc/version"), 16 * 1024).unwrap_or_default().to_ascii_lowercase();
    let is_wsl = env::var_os("WSL_DISTRO_NAME").is_some() || env::var_os("WSL_INTEROP").is_some() || proc_version.contains("microsoft");
    let is_crostini = env::var_os("CROS_USER_ID_HASH").is_some()
        || Path::new("/dev/.cros_milestone").exists()
        || proc_version.contains("chrome os")
        || proc_version.contains("chromeos");
    if is_crostini {
        "crostini"
    } else if is_wsl {
        if env::var_os("WSL_INTEROP").is_some() || Path::new("/proc/sys/fs/binfmt_misc/WSLInterop").exists() {
            "wsl2"
        } else {
            "wsl"
        }
    } else {
        "linux"
    }
}

fn collect_storage() -> Vec<Value> {
    let mut mounts = vec!["/".to_string()];
    if let Some(home) = home_dir() {
        let h = home.to_string_lossy().to_string();
        if h != "/" { mounts.push(h); }
    }
    let df = which_binary("df").unwrap_or_else(|| PathBuf::from("df"));
    let mut out = Vec::new();
    let mut seen = Vec::new();
    for mount in mounts {
        if seen.contains(&mount) { continue; }
        let res = match run_capture(&df, &["-Pk", &mount], Duration::from_secs(3)) { Some(r) if r.success => r, _ => continue };
        for line in res.stdout.lines().skip(1) {
            let tokens: Vec<&str> = line.split_whitespace().collect();
            if tokens.len() < 6 { continue; }
            let total_kb: u64 = tokens[1].parse().unwrap_or(0);
            let avail_kb: u64 = tokens[3].parse().unwrap_or(0);
            let mount_point = tokens[5..].join(" ");
            if total_kb == 0 || seen.contains(&mount_point) { continue; }
            seen.push(mount_point.clone());
            out.push(json!({
                "filesystem": tokens[0],
                "totalBytes": total_kb * 1024,
                "availableBytes": avail_kb * 1024,
                "mount": mount_point,
            }));
        }
    }
    out.truncate(6);
    out
}

fn detect_graphics() -> Value {
    let mut cards: Vec<String> = Vec::new();
    let mut drivers: Vec<String> = Vec::new();
    let mut notes: Vec<String> = Vec::new();
    if let Ok(entries) = fs::read_dir("/sys/class/drm") {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if !name.starts_with("card") || name.contains('-') { continue; }
            cards.push(name.clone());
            let dev = entry.path().join("device");
            let driver_link = dev.join("driver");
            let mut driver = String::new();
            if let Ok(link) = fs::read_link(&driver_link) {
                driver = link.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
            }
            if driver.is_empty() {
                if let Some(u) = read_text_limited(&dev.join("uevent"), 16 * 1024) {
                    for line in u.lines() {
                        if let Some(v) = line.strip_prefix("DRIVER=") { driver = v.trim().to_string(); }
                    }
                }
            }
            if !driver.is_empty() && !drivers.contains(&driver) { drivers.push(driver); }
        }
    }
    let accel = if drivers.is_empty() {
        "unknown".to_string()
    } else {
        let hw = drivers.iter().any(|d| matches!(d.as_str(), "i915" | "xe" | "amdgpu" | "radeon" | "nouveau" | "nvidia" | "i915_pci"));
        if hw { "hardware (kernel DRM driver detected)".to_string() } else { format!("detected kernel driver: {}", drivers.join(", ")) }
    };
    let renderer = if cards.is_empty() {
        "not detected via /sys/class/drm".to_string()
    } else {
        let mut parts = Vec::new();
        for card in &cards {
            let dev = Path::new("/sys/class/drm").join(card).join("device");
            let vendor = read_text_limited(&dev.join("vendor"), 64).map(|s| s.trim().to_string()).unwrap_or_default();
            let device = read_text_limited(&dev.join("device"), 64).map(|s| s.trim().to_string()).unwrap_or_default();
            parts.push(format!("{} (vendor {} device {})", card, if vendor.is_empty() { "?" } else { &vendor }, if device.is_empty() { "?" } else { &device }));
        }
        format!("DRM graphics device(s): {}", parts.join(", "))
    };
    if cards.is_empty() {
        notes.push("No DRM card devices are visible in /sys/class/drm (containers, VMs or limited permissions may hide the GPU).".to_string());
    }
    if let Some(ver) = read_text_limited(Path::new("/proc/driver/nvidia/version"), 4096) {
        if let Some(line) = ver.lines().next() {
            notes.push(format!("NVIDIA kernel module: {}", line.trim()));
        }
    }
    json!({
        "renderer": renderer,
        "driver": if drivers.is_empty() { Value::Null } else { json!(drivers.join(", ")) },
        "acceleration": accel,
        "drmCards": cards,
        "notes": notes,
    })
}

pub fn system_info() -> Value {
    let osr = read_os_release();
    let get = |key: &str| osr.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone());
    let os_name = get("PRETTY_NAME").or_else(|| get("NAME")).unwrap_or_else(|| "Linux".to_string());
    let distro = match (get("ID"), get("VERSION_ID")) {
        (Some(id), Some(v)) => format!("{} {}", id, v),
        (Some(id), None) => id,
        _ => String::new(),
    };
    let kernel = read_text_limited(Path::new("/proc/sys/kernel/osrelease"), 4096).unwrap_or_default().trim().to_string();
    let mut cpu_model = String::new();
    if let Some(text) = read_text_limited(Path::new("/proc/cpuinfo"), 512 * 1024) {
        for line in text.lines() {
            if line.to_ascii_lowercase().starts_with("model name") {
                if let Some((_, v)) = line.split_once(':') {
                    cpu_model = v.trim().to_string();
                    break;
                }
            }
        }
    }
    if cpu_model.is_empty() {
        let mut it = read_text_limited(Path::new("/proc/cpuinfo"), 512 * 1024).unwrap_or_default().lines().map(|l| l.to_string()).collect::<Vec<_>>();
        let _ = &mut it;
    }
    let (mem_total, mem_avail) = meminfo_kb();
    json!({
        "osName": os_name,
        "os": "linux",
        "distro": distro,
        "kernel": kernel,
        "environment": detect_environment(),
        "arch": env::consts::ARCH,
        "cpuModel": if cpu_model.is_empty() { "unknown".to_string() } else { cpu_model },
        "cpuCores": std::thread::available_parallelism().map(|n| n.get()).unwrap_or(0),
        "memoryTotalBytes": mem_total,
        "memoryAvailableBytes": mem_avail,
        "storage": collect_storage(),
        "graphics": detect_graphics(),
        "isExecutableHelperAvailable": is_executable(&which_binary("sh").unwrap_or_else(|| PathBuf::from("/nonexistent"))),
    })
}

pub fn java_status() -> Value {
    // Actual detection of Java binaries; runs `java -XshowSettings:properties -version` (safe fixed args).
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(java) = which_binary("java") { candidates.push(java); }
    if let Some(java_home) = env::var_os("JAVA_HOME") {
        let p = PathBuf::from(java_home).join("bin").join("java");
        if is_executable(&p) { if let Ok(c) = fs::canonicalize(&p) { candidates.push(c); } }
    }
    if let Ok(entries) = fs::read_dir("/usr/lib/jvm") {
        for entry in entries.flatten() {
            let p = entry.path().join("bin").join("java");
            if is_executable(&p) { if let Ok(c) = fs::canonicalize(&p) { candidates.push(c); } }
        }
    }
    let mut seen = Vec::new();
    let mut runtimes = Vec::new();
    for path in candidates {
        let key = path.to_string_lossy().to_string();
        if seen.contains(&key) { continue; }
        seen.push(key.clone());
        let res = run_capture(&path, &["-XshowSettings:properties", "-version"], Duration::from_secs(5));
        let mut version = String::new();
        let mut vendor = String::new();
        let mut arch = String::new();
        if let Some(r) = res {
            let combined = format!("{}\n{}", r.stdout, r.stderr);
            for line in combined.lines() {
                let t = line.trim();
                if version.is_empty() && t.contains("version \"") {
                    if let Some(v) = t.split('"').nth(1) { version = v.to_string(); }
                }
                if let Some(v) = t.strip_prefix("java.vendor = ") { vendor = v.trim().to_string(); }
                if let Some(v) = t.strip_prefix("os.arch = ") { arch = v.trim().to_string(); }
            }
        }
        let java_home = path.parent().and_then(|p| p.parent()).map(|p| p.to_string_lossy().to_string()).unwrap_or_default();
        runtimes.push(json!({
            "path": key,
            "version": if version.is_empty() { Value::Null } else { json!(version) },
            "vendor": if vendor.is_empty() { Value::Null } else { json!(vendor) },
            "arch": if arch.is_empty() { Value::Null } else { json!(arch) },
            "javaHome": if java_home.is_empty() { Value::Null } else { json!(java_home) },
        }));
    }
    let found = !runtimes.is_empty();
    let first = runtimes.first().cloned().unwrap_or(Value::Null);
    json!({
        "found": found,
        "version": first.get("version").cloned().unwrap_or(Value::Null),
        "vendor": first.get("vendor").cloned().unwrap_or(Value::Null),
        "arch": first.get("arch").cloned().unwrap_or(Value::Null),
        "path": first.get("path").cloned().unwrap_or(Value::Null),
        "javaHome": first.get("javaHome").cloned().unwrap_or(Value::Null),
        "runtimes": runtimes,
        "note": if found { Value::Null } else { json!("No Java binary found on PATH, JAVA_HOME or /usr/lib/jvm.") },
    })
}
