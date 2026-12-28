// HZ OS 0.1 native companion — genuine Wine detection, prefix discovery and reviewed
// .exe/.bat execution. Never uses a host shell, never auto-runs BAT files, never elevates.
use crate::procs::ProcessRegistry;
use crate::sysinfo::approved_existing;
use crate::util::{fnv1a64_hex, which_binary, ApiErr, ApiResult};
use crate::json;
use crate::json::Value;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};

struct WineBinary {
    path: PathBuf,
    wine64: Option<PathBuf>,
    version: String,
}

fn find_wine() -> Option<WineBinary> {
    let path = which_binary("wine")
        .or_else(|| which_binary("wine64"))
        .or_else(|| {
            for p in ["/usr/bin/wine", "/usr/local/bin/wine", "/usr/bin/wine64", "/usr/local/bin/wine64"] {
                let pb = PathBuf::from(p);
                if crate::util::is_executable(&pb) { return Some(pb); }
            }
            None
        })?;
    let wine64 = which_binary("wine64");
    let version = crate::util::run_capture(&path, &["--version"], std::time::Duration::from_secs(4))
        .map(|r| {
            let text = if !r.stdout.trim().is_empty() { r.stdout.trim().to_string() } else { r.stderr.trim().to_string() };
            text.lines().next().unwrap_or("").trim().to_string()
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "wine (version output unavailable)".to_string());
    Some(WineBinary { path, wine64, version })
}

struct WinePrefix {
    id: String,
    label: String,
    path: PathBuf,
    arch: String,
}

fn prefix_arch(prefix: &Path) -> String {
    if prefix.join("drive_c").join("windows").join("syswow64").is_dir() {
        return "win64".to_string();
    }
    if let Some(text) = crate::util::read_text_limited(&prefix.join("system.reg"), 128 * 1024) {
        if text.contains("#arch=win64") { return "win64".to_string(); }
    }
    "win32/detected".to_string()
}

fn detect_prefixes() -> Vec<WinePrefix> {
    let home = match crate::util::home_dir() { Some(h) => h, None => return Vec::new() };
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(env_prefix) = env::var_os("WINEPREFIX") {
        let p = PathBuf::from(env_prefix);
        if p.is_dir() { candidates.push(p); }
    }
    let standard = [
        home.join(".wine"),
        home.join(".local/share/wineprefixes"),
        home.join("Games"),
    ];
    for base in standard {
        if base == home.join(".wine") {
            if base.is_dir() { candidates.push(base); }
            continue;
        }
        if let Ok(entries) = fs::read_dir(&base) {
            let mut names: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
            names.sort();
            for p in names {
                if p.is_dir() && (p.join("drive_c").is_dir() || p.join("system.reg").is_file()) {
                    candidates.push(p);
                }
            }
        }
    }
    let mut seen: Vec<PathBuf> = Vec::new();
    let mut out = Vec::new();
    for p in candidates {
        let meta = match fs::symlink_metadata(&p) { Ok(m) => m, Err(_) => continue };
        if meta.file_type().is_symlink() || !meta.is_dir() { continue; }
        let canon = match fs::canonicalize(&p) { Ok(c) => c, Err(_) => continue };
        if seen.contains(&canon) { continue; }
        seen.push(canon.clone());
        let name = canon.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "prefix".to_string());
        let is_default = canon == home.join(".wine");
        let label = if is_default { "default (~/.wine)".to_string() } else { name };
        let id = if is_default { "default".to_string() } else { format!("prefix-{}", out.len() + 1) };
        out.push(WinePrefix { id, label, arch: prefix_arch(&canon), path: canon });
        if out.len() >= 20 { break; }
    }
    out
}

pub fn wine_status() -> Value {
    let roots: Vec<String> = crate::sysinfo::approved_roots().iter().map(|r| r.path.to_string_lossy().to_string()).collect();
    match find_wine() {
        None => json!({
            "found": false,
            "version": Value::Null,
            "arch": Value::Null,
            "path": Value::Null,
            "wine64": Value::Null,
            "prefixes": [],
            "approvedRoots": roots,
            "note": "No wine or wine64 binary was found on PATH or in /usr/bin, /usr/local/bin.",
        }),
        Some(wine) => {
            let prefixes: Vec<Value> = detect_prefixes().into_iter().map(|p| json!({
                "id": p.id, "label": p.label, "path": p.path.to_string_lossy(), "arch": p.arch,
            })).collect();
            let arch = if wine.wine64.is_some() {
                "wine64 present (64-bit Windows programs; 32-bit depends on the Wine build)".to_string()
            } else {
                "wine wrapper only (architecture support depends on the Wine build)".to_string()
            };
            json!({
                "found": true,
                "version": wine.version,
                "arch": arch,
                "path": wine.path.to_string_lossy(),
                "wine64": wine.wine64.map(|p| p.to_string_lossy().to_string()),
                "prefixes": prefixes,
                "approvedRoots": roots,
                "note": "Wine is executed directly with an argument array (no host shell). Prefixes are detected only; HZ OS never creates prefixes silently.",
            })
        }
    }
}

fn classify_content(extension: &str, bytes: &[u8]) -> (&'static str, Option<String>) {
    if bytes.contains(&0) {
        return ("binary", None);
    }
    let text = match String::from_utf8(bytes.to_vec()) {
        Ok(t) => t,
        Err(_) => return ("binary", None),
    };
    let trimmed = text.trim_start_matches('\u{feff}').trim_start();
    let lower_ext = extension.to_ascii_lowercase();
    let looks_shell = trimmed.starts_with("#!")
        || trimmed.starts_with("#!/bin/sh")
        || trimmed.starts_with("#!/bin/bash")
        || trimmed.starts_with("#!/usr/bin/env bash")
        || trimmed.starts_with("#!/usr/bin/env sh");
    let is_linux_ext = matches!(lower_ext.as_str(), "sh" | "bash" | "zsh" | "ksh" | "fish");
    if is_linux_ext || looks_shell {
        return ("linux-shell-script", Some(text));
    }
    if matches!(lower_ext.as_str(), "bat" | "cmd") {
        return ("windows-batch", Some(text));
    }
    if matches!(lower_ext.as_str(), "exe" | "dll" | "msi") {
        return ("binary", None);
    }
    ("unknown-text", Some(text))
}

pub fn bat_source(path_input: &str) -> ApiResult<Value> {
    let (canon, _root) = approved_existing(path_input.trim(), false)?;
    let meta = fs::metadata(&canon).map_err(|_| ApiErr::not_found("File not found"))?;
    if meta.len() > 2 * 1024 * 1024 {
        return Err(ApiErr::new(413, "FILE_TOO_LARGE", "BAT source is larger than 2 MB; refusing to inspect"));
    }
    let bytes = fs::read(&canon).map_err(|e| ApiErr::new(500, "READ_FAILED", format!("Could not read file: {}", e)))?;
    let ext = canon.extension().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let (classification, source) = classify_content(&ext, &bytes);
    let preview_limit = 128 * 1024usize;
    let truncated = source.as_ref().map(|s| s.len() > preview_limit).unwrap_or(false);
    let preview = source.map(|s| s.chars().take(preview_limit).collect::<String>());
    let name = canon.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    Ok(json!({
        "path": canon.to_string_lossy(),
        "name": name,
        "size": bytes.len(),
        "classification": classification,
        "isBat": classification == "windows-batch",
        "source": preview,
        "truncated": truncated,
        "sourceHash": fnv1a64_hex(&bytes),
    }))
}

pub fn wine_run(registry: &ProcessRegistry, body: &Value) -> ApiResult<Value> {
    let approve = body.get("approve").and_then(Value::as_bool).unwrap_or(false);
    if !approve {
        return Err(ApiErr::new(400, "APPROVAL_REQUIRED", "Explicit approval (approve=true) is required to run a Windows program with Wine"));
    }
    let kind = body.get("kind").and_then(Value::as_str).unwrap_or("");
    if kind != "bat" && kind != "exe" {
        return Err(ApiErr::bad_request("kind must be 'bat' or 'exe'"));
    }
    let path_input = body.get("path").and_then(Value::as_str).ok_or_else(|| ApiErr::bad_request("Missing path"))?;
    let prefix_id = body.get("prefixId").and_then(Value::as_str).ok_or_else(|| ApiErr::bad_request("Missing selected prefixId"))?;
    let work_dir_input = body.get("workDir").and_then(Value::as_str).unwrap_or("").trim().to_string();
    let wine = find_wine().ok_or_else(|| ApiErr::new(409, "WINE_NOT_FOUND", "Wine is not installed on this host"))?;
    let (file, _file_root) = approved_existing(path_input.trim(), false)?;
    let ext = file.extension().map(|s| s.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    let prefixes = detect_prefixes();
    let prefix = prefixes.into_iter().find(|p| p.id == prefix_id)
        .ok_or_else(|| ApiErr::new(400, "PREFIX_NOT_APPROVED", "Selected Wine prefix is not one of the detected prefixes"))?;
    let work_dir = if work_dir_input.is_empty() {
        let parent = file.parent().ok_or_else(|| ApiErr::bad_request("File has no parent directory"))?;
        let (dir, _root) = approved_existing(&parent.to_string_lossy(), true)?;
        dir
    } else {
        let (dir, _root) = approved_existing(&work_dir_input, true)?;
        dir
    };
    if !prefix.path.is_dir() {
        return Err(ApiErr::new(409, "PREFIX_MISSING", "Selected Wine prefix no longer exists"));
    }
    let file_string = file.to_string_lossy().to_string();
    let mut args: Vec<String>;
    let process_name: &str;
    if kind == "bat" {
        if matches!(ext.as_str(), "sh" | "bash" | "zsh" | "ksh" | "fish") {
            return Err(ApiErr::new(400, "LINUX_SHELL_SCRIPT", "This is a Linux shell script, not a Windows batch file. HZ OS will not run it as BAT."));
        }
        if ext != "bat" && ext != "cmd" {
            return Err(ApiErr::new(400, "NOT_A_BAT", "Only .bat and .cmd files can be run as Windows batch files"));
        }
        let meta = fs::metadata(&file).map_err(|_| ApiErr::not_found("BAT file not found"))?;
        if meta.len() > 2 * 1024 * 1024 {
            return Err(ApiErr::new(413, "FILE_TOO_LARGE", "BAT file is larger than 2 MB"));
        }
        let bytes = fs::read(&file).map_err(|e| ApiErr::new(500, "READ_FAILED", format!("Could not read BAT file: {}", e)))?;
        let (classification, _) = classify_content(&ext, &bytes);
        if classification == "linux-shell-script" {
            return Err(ApiErr::new(400, "LINUX_SHELL_SCRIPT", "File content looks like a Linux shell script. It is not run as BAT."));
        }
        if classification != "windows-batch" {
            return Err(ApiErr::new(400, "NOT_A_BAT", "File is not classified as a Windows batch file"));
        }
        let reviewed_hash = body.get("sourceHash").and_then(Value::as_str).unwrap_or("");
        if reviewed_hash.is_empty() {
            return Err(ApiErr::new(400, "SOURCE_REVIEW_REQUIRED", "Inspect and review the BAT source first; sourceHash is required"));
        }
        let current_hash = fnv1a64_hex(&bytes);
        if !crate::util::constant_time_eq(reviewed_hash, &current_hash) {
            return Err(ApiErr::new(409, "SOURCE_CHANGED", "BAT file changed after source review. Inspect the source again before running."));
        }
        // Wine cmd interprets the reviewed batch file. No host shell is involved and no arguments are user-concatenated.
        args = vec!["cmd".to_string(), "/c".to_string(), file_string.clone()];
        process_name = "wine cmd (reviewed BAT)";
    } else {
        if ext != "exe" {
            return Err(ApiErr::new(400, "NOT_AN_EXE", "Only .exe files can be run with Wine in this endpoint; use BAT review for batch files"));
        }
        args = vec![file_string.clone()];
        process_name = "wine (EXE)";
    }
    let envs = vec![("WINEPREFIX".to_string(), prefix.path.to_string_lossy().to_string())];
    let _ = &mut args;
    let (process_id, pid) = registry.spawn_tracked(&wine.path, &args, &envs, Some(&work_dir), "wine", process_name)?;
    let message = if kind == "bat" {
        format!("Started Wine cmd for reviewed BAT '{}' (pid {})", file.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default(), pid)
    } else {
        format!("Started .exe '{}' with Wine (pid {})", file.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default(), pid)
    };
    Ok(json!({
        "ok": true,
        "processId": process_id,
        "pid": pid,
        "kind": kind,
        "path": file_string,
        "prefix": prefix.path.to_string_lossy(),
        "workDir": work_dir.to_string_lossy(),
        "message": message,
    }))
}
