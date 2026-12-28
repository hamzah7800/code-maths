// HZ OS 0.1 native companion — shared utilities.
use std::env;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone)]
pub struct ApiErr {
    pub status: u16,
    pub code: &'static str,
    pub message: String,
}

impl ApiErr {
    pub fn new(status: u16, code: &'static str, message: impl Into<String>) -> Self {
        Self { status, code, message: message.into() }
    }
    pub fn bad_request(message: impl Into<String>) -> Self { Self::new(400, "BAD_REQUEST", message) }
    pub fn forbidden(message: impl Into<String>) -> Self { Self::new(403, "FORBIDDEN", message) }
    pub fn not_found(message: impl Into<String>) -> Self { Self::new(404, "NOT_FOUND", message) }
    pub fn conflict(message: impl Into<String>) -> Self { Self::new(409, "CONFLICT", message) }
}

pub type ApiResult<T> = Result<T, ApiErr>;

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

pub fn random_bytes(len: usize) -> Vec<u8> {
    let mut out = vec![0u8; len];
    if let Ok(mut f) = File::open("/dev/urandom") {
        if f.read_exact(&mut out).is_ok() {
            return out;
        }
    }
    // Fallback: time + pid mix (only used if /dev/urandom is unavailable). Still non-constant.
    let mut seed = now_ms() ^ ((std::process::id() as u64) << 32) ^ 0x9E37_79B9_7F4A_7C15;
    for b in out.iter_mut() {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        *b = (seed & 0xff) as u8;
    }
    out
}

pub fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push(HEX[(b >> 4) as usize] as char);
        s.push(HEX[(b & 0x0f) as usize] as char);
    }
    s
}

pub fn random_hex(bytes: usize) -> String {
    hex_encode(&random_bytes(bytes))
}

/// Human-friendly pairing code (no ambiguous characters), grouped as XXXX-XXXX-XXXX.
pub fn random_pairing_code() -> String {
    const ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let bytes = random_bytes(12);
    let mut raw = String::with_capacity(12);
    for (i, b) in bytes.iter().enumerate() {
        if i == 4 || i == 8 {
            raw.push('-');
        }
        raw.push(ALPHABET[(*b as usize) % ALPHABET.len()] as char);
    }
    raw
}

pub fn constant_time_eq(a: &str, b: &str) -> bool {
    let a = a.as_bytes();
    let b = b.as_bytes();
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for i in 0..a.len() {
        diff |= a[i] ^ b[i];
    }
    diff == 0
}

pub fn base64_encode(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(n & 63) as usize] as char } else { '=' });
    }
    out
}

pub fn base64_decode(input: &str) -> ApiResult<Vec<u8>> {
    let cleaned: Vec<u8> = input.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if cleaned.len() % 4 == 1 {
        return Err(ApiErr::bad_request("Invalid base64 length"));
    }
    fn val(b: u8) -> Option<u8> {
        match b {
            b'A'..=b'Z' => Some(b - b'A'),
            b'a'..=b'z' => Some(b - b'a' + 26),
            b'0'..=b'9' => Some(b - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let mut out = Vec::with_capacity(cleaned.len() / 4 * 3);
    let mut i = 0;
    while i < cleaned.len() {
        let c0 = cleaned[i];
        let c1 = if i + 1 < cleaned.len() { cleaned[i + 1] } else { b'=' };
        let c2 = if i + 2 < cleaned.len() { cleaned[i + 2] } else { b'=' };
        let c3 = if i + 3 < cleaned.len() { cleaned[i + 3] } else { b'=' };
        let v0 = val(c0).ok_or_else(|| ApiErr::bad_request("Invalid base64 character"))? as u32;
        let v1 = val(c1).ok_or_else(|| ApiErr::bad_request("Invalid base64 character"))? as u32;
        let n = (v0 << 18) | (v1 << 12)
            | ((if c2 == b'=' { 0 } else { val(c2).ok_or_else(|| ApiErr::bad_request("Invalid base64 character"))? as u32 }) << 6)
            | (if c3 == b'=' { 0 } else { val(c3).ok_or_else(|| ApiErr::bad_request("Invalid base64 character"))? as u32 });
        out.push(((n >> 16) & 0xff) as u8);
        if c2 != b'=' { out.push(((n >> 8) & 0xff) as u8); }
        if c3 != b'=' { out.push((n & 0xff) as u8); }
        i += 4;
    }
    Ok(out)
}

pub fn fnv1a64_hex(data: &[u8]) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for b in data {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{:016x}", hash)
}

pub fn percent_bytes(input: &str) -> Vec<u8> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' if i + 2 < bytes.len() => {
                let hi = (bytes[i + 1] as char).to_digit(16);
                let lo = (bytes[i + 2] as char).to_digit(16);
                if let (Some(h), Some(l)) = (hi, lo) {
                    out.push(((h << 4) | l) as u8);
                    i += 3;
                    continue;
                }
                out.push(bytes[i]);
                i += 1;
            }
            b'+' => { out.push(b' '); i += 1; }
            b => { out.push(b); i += 1; }
        }
    }
    out
}

pub fn percent_decode(input: &str) -> String {
    String::from_utf8_lossy(&percent_bytes(input)).to_string()
}

pub fn parse_query(query: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for pair in query.split('&') {
        if pair.is_empty() { continue; }
        let mut parts = pair.splitn(2, '=');
        let k = percent_decode(parts.next().unwrap_or(""));
        let v = percent_decode(parts.next().unwrap_or(""));
        out.push((k, v));
    }
    out
}

pub fn query_get(query: &str, key: &str) -> Option<String> {
    parse_query(query).into_iter().find(|(k, _)| k == key).map(|(_, v)| v)
}

pub fn home_dir() -> Option<PathBuf> {
    let home = env::var_os("HOME").map(PathBuf::from)?;
    fs::canonicalize(&home).ok().filter(|p| p.is_dir())
}

#[cfg(unix)]
pub fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    match fs::metadata(path) {
        Ok(meta) => meta.is_file() && (meta.permissions().mode() & 0o111 != 0),
        Err(_) => false,
    }
}

#[cfg(not(unix))]
pub fn is_executable(path: &Path) -> bool {
    path.is_file()
}

pub fn which_binary(name: &str) -> Option<PathBuf> {
    if name.contains('/') {
        let p = PathBuf::from(name);
        if is_executable(&p) {
            return fs::canonicalize(&p).ok().or(Some(p));
        }
        return None;
    }
    let paths = env::var_os("PATH")?;
    for dir in env::split_paths(&paths) {
        let candidate = dir.join(name);
        if is_executable(&candidate) {
            return fs::canonicalize(&candidate).ok().or(Some(candidate));
        }
    }
    None
}

pub struct CaptureResult {
    pub success: bool,
    pub stdout: String,
    pub stderr: String,
}

/// Run a fixed program with fixed arguments (never through a shell), capture stdout/stderr with a timeout.
pub fn run_capture(program: &Path, args: &[&str], timeout: Duration) -> Option<CaptureResult> {
    let mut cmd = Command::new(program);
    cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd.spawn().ok()?;
    let mut out_pipe = child.stdout.take()?;
    let mut err_pipe = child.stderr.take()?;
    let out_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = out_pipe.read_to_end(&mut buf);
        buf
    });
    let err_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = err_pipe.read_to_end(&mut buf);
        buf
    });
    let started = Instant::now();
    let mut status = None;
    loop {
        match child.try_wait() {
            Ok(Some(s)) => { status = Some(s); break; }
            Ok(None) => {
                if started.elapsed() > timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                thread::sleep(Duration::from_millis(25));
            }
            Err(_) => { let _ = child.kill(); return None; }
        }
    }
    let stdout = String::from_utf8_lossy(&out_handle.join().unwrap_or_default()).to_string();
    let stderr = String::from_utf8_lossy(&err_handle.join().unwrap_or_default()).to_string();
    Some(CaptureResult { success: status.map(|s| s.success()).unwrap_or(false), stdout, stderr })
}

pub fn read_text_limited(path: &Path, max_bytes: usize) -> Option<String> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > max_bytes as u64 { return None; }
    fs::read(path).ok().map(|b| String::from_utf8_lossy(&b).to_string())
}

pub fn mime_from_name(name: &str) -> &'static str {
    let lower = name.to_ascii_lowercase();
    let ext = lower.rsplit('.').next().unwrap_or("");
    match ext {
        "txt" | "log" | "md" | "cfg" | "conf" | "ini" | "toml" | "yaml" | "yml" => "text/plain",
        "json" => "application/json",
        "js" | "mjs" => "text/javascript",
        "css" => "text/css",
        "html" | "htm" => "text/html",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "pdf" => "application/pdf",
        "zip" => "application/zip",
        "wasm" => "application/wasm",
        "bat" | "cmd" => "text/plain",
        "exe" | "dll" => "application/vnd.microsoft.portable-executable",
        "sh" | "bash" => "text/x-shellscript",
        _ => "application/octet-stream",
    }
}
