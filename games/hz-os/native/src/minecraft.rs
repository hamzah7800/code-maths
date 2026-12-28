// HZ OS 0.1 native companion — Java, Minecraft launcher and instance discovery.
// Microsoft authentication is delegated entirely to the user's launcher. This runtime never asks
// for passwords, never reads token/account files and never bypasses authentication/ownership.
use crate::procs::ProcessRegistry;
use crate::sysinfo::java_status;
use crate::util::{read_text_limited, run_capture, which_binary, ApiErr, ApiResult};
use crate::json;
use crate::json::{Map, Value};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

struct LauncherInfo {
    id: &'static str,
    name: &'static str,
    binary: Option<PathBuf>,
    instances_dir: Option<PathBuf>,
    cli_launch: bool,
}

struct InstanceInfo {
    id: String,
    name: String,
    launcher_id: String,
    launcher_name: String,
    dir: PathBuf,
    dir_name: String,
    settings_path: Option<PathBuf>,
    logs_dir: Option<PathBuf>,
    cli_launch: bool,
    launch_args: Vec<String>,
    vanilla: bool,
}

fn find_existing_dir(candidates: &[PathBuf]) -> Option<PathBuf> {
    for c in candidates {
        if let Ok(meta) = fs::symlink_metadata(c) {
            if meta.is_dir() && !meta.file_type().is_symlink() {
                if let Ok(canon) = fs::canonicalize(c) {
                    return Some(canon);
                }
            }
        }
    }
    None
}

fn find_launcher_binary(names: &[&str], extra: &[PathBuf]) -> Option<PathBuf> {
    for n in names {
        if let Some(p) = which_binary(n) { return Some(p); }
    }
    for p in extra {
        if crate::util::is_executable(p) {
            if let Ok(c) = fs::canonicalize(p) { return Some(c); }
        }
    }
    None
}

fn collect_launchers(home: &Path) -> Vec<LauncherInfo> {
    let mut out = Vec::new();
    // PrismLauncher
    let prism_bin = find_launcher_binary(
        &["prismlauncher", "PrismLauncher"],
        &[home.join(".local/bin/prismlauncher"), PathBuf::from("/usr/bin/prismlauncher"), PathBuf::from("/opt/prismlauncher/prismlauncher")],
    );
    let prism_dir = find_existing_dir(&[
        home.join(".local/share/PrismLauncher/instances"),
        home.join(".var/app/org.prismlauncher.PrismLauncher/data/PrismLauncher/instances"),
        home.join("snap/prismlauncher/current/.local/share/PrismLauncher/instances"),
    ]);
    if prism_bin.is_some() || prism_dir.is_some() {
        out.push(LauncherInfo { id: "prism", name: "PrismLauncher", binary: prism_bin, instances_dir: prism_dir, cli_launch: true });
    }
    // MultiMC
    let mmc_bin = find_launcher_binary(&["multimc", "MultiMC"], &[home.join(".local/bin/multimc"), PathBuf::from("/usr/bin/multimc")]);
    let mmc_dir = find_existing_dir(&[
        home.join(".local/share/MultiMC/instances"),
        home.join(".multimc/instances"),
        home.join(".var/app/org.multimc.MultiMC/data/MultiMC/instances"),
    ]);
    if mmc_bin.is_some() || mmc_dir.is_some() {
        out.push(LauncherInfo { id: "multimc", name: "MultiMC", binary: mmc_bin, instances_dir: mmc_dir, cli_launch: true });
    }
    // Official launcher / default .minecraft
    let vanilla_bin = find_launcher_binary(&["minecraft-launcher"], &[PathBuf::from("/usr/bin/minecraft-launcher"), PathBuf::from("/usr/local/bin/minecraft-launcher")]);
    let mc_dir = find_existing_dir(&[home.join(".minecraft")]);
    if mc_dir.is_some() {
        out.push(LauncherInfo { id: "vanilla", name: "Official Minecraft launcher", binary: vanilla_bin, instances_dir: mc_dir, cli_launch: false });
    }
    out
}

fn modified_ms(meta: &fs::Metadata) -> u64 {
    meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn parse_cfg(path: &Path) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    if let Some(text) = read_text_limited(path, 512 * 1024) {
        for line in text.lines() {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') || line.starts_with('[') { continue; }
            if let Some((k, v)) = line.split_once('=') {
                let k = k.trim();
                let v = v.trim();
                if !k.is_empty() && map.len() < 80 {
                    map.insert(k.to_string(), v.to_string());
                }
            }
        }
    }
    map
}

fn pack_components(instance_dir: &Path) -> (Option<String>, Option<String>) {
    let mut mc_version = None;
    let mut loader = None;
    let pack_path = instance_dir.join("mmc-pack.json");
    if let Ok(meta) = fs::symlink_metadata(&pack_path) {
        if meta.is_file() && !meta.file_type().is_symlink() && meta.len() <= 1024 * 1024 {
            if let Ok(text) = fs::read_to_string(&pack_path) {
                if let Ok(value) = crate::json::from_str::<Value>(&text) {
                    if let Some(components) = value.get("components").and_then(Value::as_array) {
                        for comp in components {
                            let uid = comp.get("uid").and_then(Value::as_str).unwrap_or("");
                            let version = comp.get("version").and_then(Value::as_str).unwrap_or("").to_string();
                            if uid == "net.minecraft" && !version.is_empty() {
                                mc_version = Some(version.clone());
                            }
                            let loader_name = match uid {
                                "net.fabricmc.fabric-loader" => Some("Fabric"),
                                "org.quiltmc.quilt-loader" => Some("Quilt"),
                                "net.minecraftforge" => Some("Forge"),
                                "net.neoforged" => Some("NeoForge"),
                                _ => None,
                            };
                            if let Some(label) = loader_name {
                                loader = Some(format!("{} {}", label, version).trim().to_string());
                            }
                        }
                    }
                }
            }
        }
    }
    (mc_version, loader)
}

fn scan_instances(launchers: &[LauncherInfo], java_found: bool) -> Vec<InstanceInfo> {
    let mut out = Vec::new();
    for launcher in launchers {
        if launcher.id == "vanilla" {
            if let Some(dir) = &launcher.instances_dir {
                out.push(InstanceInfo {
                    id: "vanilla:.minecraft".to_string(),
                    name: "Default .minecraft".to_string(),
                    launcher_id: "vanilla".to_string(),
                    launcher_name: launcher.name.to_string(),
                    dir: dir.clone(),
                    dir_name: ".minecraft".to_string(),
                    settings_path: None,
                    logs_dir: {
                        let logs = dir.join("logs");
                        if logs.is_dir() { Some(logs) } else { None }
                    },
                    cli_launch: launcher.cli_launch,
                    launch_args: Vec::new(),
                    vanilla: true,
                });
            }
            continue;
        }
        let Some(instances_dir) = &launcher.instances_dir else { continue };
        let entries = match fs::read_dir(instances_dir) { Ok(e) => e, Err(_) => continue };
        let mut dirs: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
        dirs.sort();
        for dir in dirs {
            let meta = match fs::symlink_metadata(&dir) { Ok(m) => m, Err(_) => continue };
            if meta.file_type().is_symlink() || !meta.is_dir() { continue; }
            let canon = match fs::canonicalize(&dir) { Ok(c) => c, Err(_) => continue };
            if !canon.starts_with(instances_dir) { continue; }
            let dir_name = canon.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
            if dir_name.is_empty() || dir_name.starts_with('-') { continue; }
            let settings_path = canon.join("instance.cfg");
            let settings_path = if settings_path.is_file() { Some(settings_path) } else { None };
            let cfg = settings_path.as_ref().map(|p| parse_cfg(p)).unwrap_or_default();
            let name = cfg.get("name").filter(|s| !s.trim().is_empty()).cloned().unwrap_or_else(|| dir_name.clone());
            let logs_candidates = [canon.join("minecraft/logs"), canon.join("logs")];
            let logs_dir = logs_candidates.into_iter().find(|p| p.is_dir());
            let launch_args = vec!["--launch".to_string(), dir_name.clone()];
            out.push(InstanceInfo {
                id: format!("{}:{}", launcher.id, dir_name),
                name,
                launcher_id: launcher.id.to_string(),
                launcher_name: launcher.name.to_string(),
                dir: canon,
                dir_name,
                settings_path,
                logs_dir,
                cli_launch: launcher.cli_launch,
                launch_args,
                vanilla: false,
            });
        }
        let _ = java_found;
    }
    out
}

fn instance_json(inst: &InstanceInfo, launcher: &LauncherInfo, java_found: bool) -> Value {
    let cfg = inst.settings_path.as_ref().map(|p| parse_cfg(p)).unwrap_or_default();
    let (mc_version, loader) = if inst.vanilla { (None, None) } else { pack_components(&inst.dir) };
    let mut settings = Map::new();
    for key in ["InstanceType", "name", "JavaPath", "MaxMemAlloc", "MinMemAlloc", "OverrideMemory", "JvmArgs", "ManagedPackName", "ManagedPackVersionName"] {
        if let Some(v) = cfg.get(key) {
            if key == "JvmArgs" && v.len() > 400 { continue; }
            settings.insert(key.to_string(), json!(v));
        }
    }
    let java_path_setting = cfg.get("JavaPath").cloned().unwrap_or_default();
    let memory_mb = cfg.get("MaxMemAlloc").and_then(|v| v.parse::<u64>().ok());
    let mut missing: Vec<String> = Vec::new();
    if !java_found {
        missing.push("Java runtime not detected".to_string());
    }
    if !java_path_setting.trim().is_empty() {
        let jp = PathBuf::from(java_path_setting.trim());
        if !jp.exists() {
            missing.push(format!("Configured JavaPath not found: {}", jp.to_string_lossy()));
        }
    }
    if launcher.binary.is_none() {
        missing.push(format!("Launcher executable not found for {}", launcher.name));
    }
    if !inst.vanilla && !inst.dir.join("minecraft").is_dir() && !inst.dir.join(".minecraft").is_dir() {
        missing.push("Instance minecraft directory not found".to_string());
    }
    json!({
        "id": &inst.id,
        "name": &inst.name,
        "launcherId": &inst.launcher_id,
        "launcher": &inst.launcher_name,
        "path": inst.dir.to_string_lossy(),
        "settingsPath": inst.settings_path.as_ref().map(|p| p.to_string_lossy().to_string()),
        "logsPath": inst.logs_dir.as_ref().map(|p| p.to_string_lossy().to_string()),
        "mcVersion": mc_version,
        "loader": loader,
        "javaVersion": settings.get("JavaPath").cloned(),
        "memoryMb": memory_mb,
        "settings": Value::Obj(settings),
        "missingDependencies": missing,
        "hasLogs": inst.logs_dir.is_some(),
    })
}

pub fn status() -> Value {
    let home = match crate::util::home_dir() {
        Some(h) => h,
        None => return json!({ "java": { "found": false, "runtimes": [], "note": "HOME directory is unavailable" }, "launchers": [], "instances": [], "graphics": {}, "notes": ["HOME directory is unavailable; cannot scan for launchers or instances."] }),
    };
    let java = java_status();
    let java_found = java.get("found").and_then(Value::as_bool).unwrap_or(false);
    let launchers = collect_launchers(&home);
    let instances = scan_instances(&launchers, java_found);
    let launcher_json: Vec<Value> = launchers.iter().map(|l| json!({
        "id": l.id,
        "name": l.name,
        "path": l.binary.as_ref().map(|p| p.to_string_lossy().to_string()),
        "detected": true,
        "instancesDir": l.instances_dir.as_ref().map(|p| p.to_string_lossy().to_string()),
        "launchSupported": l.binary.is_some(),
    })).collect();
    let instance_json_list: Vec<Value> = instances.iter().map(|inst| {
        let launcher = launchers.iter().find(|l| l.id == inst.launcher_id);
        match launcher {
            Some(l) => instance_json(inst, l, java_found),
            None => json!({ "id": &inst.id, "name": &inst.name, "path": inst.dir.to_string_lossy() }),
        }
    }).collect();
    let graphics = crate::sysinfo::system_info().get("graphics").cloned().unwrap_or(Value::Null);
    json!({
        "java": java,
        "launchers": launcher_json,
        "instances": instance_json_list,
        "graphics": graphics,
        "notes": [
            "Microsoft authentication is handled only inside your launcher. HZ OS never asks for Microsoft passwords, never reads token/accounts files and never bypasses ownership checks.",
            "Instances are discovered from PrismLauncher, MultiMC and ~/.minecraft. Launching delegates to the detected launcher executable with a fixed argument array."
        ],
    })
}

fn find_instance(id: &str) -> ApiResult<(InstanceInfo, LauncherInfo)> {
    let home = crate::util::home_dir().ok_or_else(|| ApiErr::new(500, "NO_HOME", "HOME directory is unavailable"))?;
    let java = java_status();
    let java_found = java.get("found").and_then(Value::as_bool).unwrap_or(false);
    let launchers = collect_launchers(&home);
    let instances = scan_instances(&launchers, java_found);
    let inst = instances.into_iter().find(|i| i.id == id)
        .ok_or_else(|| ApiErr::new(404, "INSTANCE_NOT_FOUND", "Minecraft instance was not found in supported launcher directories"))?;
    let launcher = launchers.into_iter().find(|l| l.id == inst.launcher_id)
        .ok_or_else(|| ApiErr::new(404, "LAUNCHER_NOT_FOUND", "Launcher for this instance was not detected"))?;
    Ok((inst, launcher))
}

pub fn logs(instance_id: &str) -> ApiResult<Value> {
    let (inst, _launcher) = find_instance(instance_id)?;
    let logs_dir = inst.logs_dir.clone().ok_or_else(|| ApiErr::not_found("No logs directory was found for this instance"))?;
    let canon_logs = fs::canonicalize(&logs_dir).map_err(|_| ApiErr::not_found("Logs directory is unavailable"))?;
    if !canon_logs.starts_with(&inst.dir) {
        return Err(ApiErr::forbidden("Logs directory escapes the instance directory"));
    }
    let mut files: Vec<(u64, u64, String, PathBuf)> = Vec::new();
    if let Ok(entries) = fs::read_dir(&canon_logs) {
        for entry in entries.flatten() {
            let path = entry.path();
            let meta = match fs::symlink_metadata(&path) { Ok(m) => m, Err(_) => continue };
            if !meta.is_file() || meta.file_type().is_symlink() { continue; }
            if let Ok(c) = fs::canonicalize(&path) {
                if !c.starts_with(&canon_logs) { continue; }
            }
            let name = entry.file_name().to_string_lossy().to_string();
            let lower = name.to_ascii_lowercase();
            if !(lower.ends_with(".log") || lower.ends_with(".txt")) { continue; }
            files.push((modified_ms(&meta), meta.len(), name, path));
        }
    }
    files.sort_by(|a, b| b.0.cmp(&a.0));
    files.truncate(5);
    let mut logs_out: Vec<Value> = Vec::new();
    for (modified, size, name, path) in files {
        let bytes = fs::read(&path).map_err(|e| ApiErr::new(500, "READ_FAILED", format!("Could not read log {}: {}", name, e)))?;
        let tail_limit = 256 * 1024usize;
        let truncated_bytes = bytes.len() > tail_limit;
        let slice = if truncated_bytes { &bytes[bytes.len() - tail_limit..] } else { &bytes[..] };
        let text = String::from_utf8_lossy(slice).to_string();
        let lines: Vec<&str> = text.lines().collect();
        let max_lines = 300usize;
        let truncated_lines = lines.len() > max_lines;
        let content = lines[lines.len().saturating_sub(max_lines)..].join("\n");
        logs_out.push(json!({
            "name": name,
            "size": size,
            "modified": modified,
            "content": content,
            "truncated": truncated_bytes || truncated_lines,
        }));
    }
    Ok(json!({ "id": inst.id, "name": inst.name, "logsPath": canon_logs.to_string_lossy(), "logs": logs_out }))
}

pub fn launch(registry: &ProcessRegistry, instance_id: &str, approve: bool) -> ApiResult<Value> {
    if !approve {
        return Err(ApiErr::new(400, "APPROVAL_REQUIRED", "Explicit approval (approve=true) is required to launch a Minecraft instance"));
    }
    let (inst, launcher) = find_instance(instance_id)?;
    let binary = launcher.binary.clone().ok_or_else(|| ApiErr::new(409, "LAUNCHER_BINARY_MISSING", format!("Launcher executable for {} was not found. Open and sign in through your launcher first.", launcher.name)))?;
    let args = if inst.vanilla {
        Vec::new() // Official launcher has no safe per-instance CLI; open launcher and let the user choose/sign in.
    } else {
        if !inst.cli_launch {
            return Err(ApiErr::new(400, "CLI_LAUNCH_UNSUPPORTED", "This launcher does not support fixed CLI instance launch"));
        }
        inst.launch_args.clone()
    };
    let (process_id, pid) = registry.spawn_tracked(&binary, &args, &[], Some(&inst.dir), &format!("minecraft:{}", inst.id), &format!("Minecraft: {}", inst.name))?;
    let message = if inst.vanilla {
        format!("Opened {} (pid {}). Choose the instance and sign in to Microsoft inside the launcher.", launcher.name, pid)
    } else {
        format!("Requested launch of '{}' through {} (pid {}). Sign in to Microsoft only inside your launcher.", inst.name, launcher.name, pid)
    };
    Ok(json!({
        "ok": true,
        "instanceId": inst.id,
        "processId": process_id,
        "pid": pid,
        "launcher": launcher.id,
        "message": message,
    }))
}
