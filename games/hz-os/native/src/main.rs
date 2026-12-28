// HZ OS 0.1 optional native Linux companion.
// Loopback-only HTTP/1.1 server (127.0.0.1) with pairing, session tokens, strict Origin allowlist,
// schema-validated endpoints and explicit approvals. Zero external crates. It never offers a
// shell endpoint and never runs user strings through a shell.
mod apps;
mod fsapi;
mod json;
mod minecraft;
mod procs;
mod sysinfo;
mod util;
mod wine;

use crate::json::Value;
use crate::procs::ProcessRegistry;
use crate::util::{now_ms, query_get, random_hex, random_pairing_code, ApiErr, ApiResult};
use std::env;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

const MAX_BODY_BYTES: usize = 8 * 1024 * 1024;
const MAX_HEADER_BYTES: usize = 128 * 1024;
const VERSION: &str = env!("CARGO_PKG_VERSION");

pub struct AppState {
    pub pairing_code: String,
    pub tokens: Vec<String>,
    pub failed_attempts: u32,
    pub locked_until_ms: u64,
    pub processes: ProcessRegistry,
    pub origins: Vec<String>,
    pub port: u16,
}

struct HttpReq {
    method: String,
    path: String,
    query: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl HttpReq {
    fn header(&self, name: &str) -> Option<&str> {
        let lower = name.to_ascii_lowercase();
        self.headers.iter().find(|(k, _)| *k == lower).map(|(_, v)| v.as_str())
    }
}

fn default_origins() -> Vec<String> {
    let mut origins = vec![
        "http://localhost:8787".to_string(),
        "http://127.0.0.1:8787".to_string(),
        "https://koma-reader-hz.netlify.app".to_string(),
        "https://hamzah7800.github.io".to_string(),
    ];
    if let Ok(extra) = env::var("HZ_NATIVE_ORIGINS") {
        for item in extra.split(',') {
            let trimmed = item.trim().trim_end_matches('/').to_string();
            if (trimmed.starts_with("http://") || trimmed.starts_with("https://")) && trimmed.is_ascii() && !origins.contains(&trimmed) {
                origins.push(trimmed);
            }
        }
    }
    origins
}

fn base_headers(origin: Option<&str>) -> Vec<(String, String)> {
    let mut headers = vec![
        ("Content-Type".to_string(), "application/json; charset=utf-8".to_string()),
        ("Cache-Control".to_string(), "no-store".to_string()),
        ("X-Content-Type-Options".to_string(), "nosniff".to_string()),
    ];
    if let Some(o) = origin {
        headers.push(("Access-Control-Allow-Origin".to_string(), o.to_string()));
        headers.push(("Vary".to_string(), "Origin".to_string()));
    }
    headers
}

fn reason_phrase(status: u16) -> &'static str {
    match status {
        200 => "OK", 204 => "No Content", 400 => "Bad Request", 401 => "Unauthorized", 403 => "Forbidden",
        404 => "Not Found", 405 => "Method Not Allowed", 409 => "Conflict", 413 => "Payload Too Large",
        415 => "Unsupported Media Type", 429 => "Too Many Requests", 500 => "Internal Server Error",
        504 => "Gateway Timeout", _ => "Response",
    }
}

fn write_response(mut stream: TcpStream, status: u16, body: &[u8], headers: &[(String, String)]) {
    let mut head = format!("HTTP/1.1 {} {}\r\n", status, reason_phrase(status));
    let mut has_content_type = false;
    for (name, value) in headers {
        if name.eq_ignore_ascii_case("content-type") { has_content_type = true; }
        if name.eq_ignore_ascii_case("content-length") || name.eq_ignore_ascii_case("connection") { continue; }
        head.push_str(&format!("{}: {}\r\n", name, value));
    }
    if !has_content_type && status != 204 {
        head.push_str("Content-Type: application/json; charset=utf-8\r\n");
    }
    head.push_str(&format!("Content-Length: {}\r\nConnection: close\r\n\r\n", body.len()));
    let _ = stream.write_all(head.as_bytes());
    if status != 204 {
        let _ = stream.write_all(body);
    }
    let _ = stream.flush();
}

fn send_json(stream: TcpStream, origin: Option<&str>, status: u16, value: Value) {
    let body = value.to_string();
    write_response(stream, status, body.as_bytes(), &base_headers(origin));
}

fn send_error(stream: TcpStream, origin: Option<&str>, status: u16, code: &str, message: &str) {
    send_json(stream, origin, status, json!({ "ok": false, "error": message, "code": code }));
}

fn parse_json_body(body: &[u8]) -> ApiResult<Value> {
    if body.is_empty() {
        return Ok(Value::Null);
    }
    json::from_slice::<Value>(body).map_err(|_| ApiErr::bad_request("Request body must be valid JSON"))
}

fn require_str<'a>(body: &'a Value, key: &str) -> ApiResult<&'a str> {
    body.get(key).and_then(Value::as_str).ok_or_else(|| ApiErr::bad_request(format!("Missing string field: {}", key)))
}

fn normalize_pairing_code(input: &str) -> String {
    input.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>().to_ascii_uppercase()
}

fn handle_pair(state: &Arc<Mutex<AppState>>, code_input: &str) -> ApiResult<Value> {
    let mut guard = state.lock().map_err(|_| ApiErr::new(500, "STATE_LOCK", "State lock failed"))?;
    if guard.locked_until_ms > now_ms() {
        return Err(ApiErr::new(429, "PAIRING_LOCKED", "Too many incorrect pairing attempts. Wait 30 seconds and try again."));
    }
    let given = normalize_pairing_code(code_input);
    let expected = normalize_pairing_code(&guard.pairing_code);
    if given.len() < 8 || !util::constant_time_eq(&given, &expected) {
        guard.failed_attempts += 1;
        if guard.failed_attempts >= 5 {
            guard.failed_attempts = 0;
            guard.locked_until_ms = now_ms() + 30_000;
            return Err(ApiErr::new(429, "PAIRING_LOCKED", "Too many incorrect pairing attempts. Wait 30 seconds and try again."));
        }
        return Err(ApiErr::new(401, "BAD_PAIRING_CODE", "Incorrect pairing code. Use the code printed by the native companion."));
    }
    guard.failed_attempts = 0;
    let token = random_hex(32);
    if guard.tokens.len() >= 8 {
        guard.tokens.remove(0);
    }
    guard.tokens.push(token.clone());
    guard.pairing_code = random_pairing_code();
    let new_code = guard.pairing_code.clone();
    let port = guard.port;
    println!("HZ OS native runtime: paired successfully. New pairing code (single use): {}", new_code);
    println!("HZ OS native runtime: listening on loopback 127.0.0.1:{}", port);
    Ok(json!({
        "ok": true,
        "sessionToken": token,
        "runtimeVersion": VERSION,
        "loopback": { "address": "127.0.0.1", "port": port },
        "note": "Keep this token private. It is valid until the runtime stops or you unpair.",
    }))
}

fn status_json(state: &Arc<Mutex<AppState>>) -> Value {
    let (port, origins) = state.lock().map(|g| (g.port, g.origins.clone())).unwrap_or((0, Vec::new()));
    json!({
        "runtime": { "name": "hz-os-native", "version": VERSION },
        "system": sysinfo::system_info(),
        "loopback": { "address": "127.0.0.1", "port": port },
        "capabilities": {
            "shellAccess": "none",
            "loopbackOnly": true,
            "approvedApps": apps::APPROVED_APPS.len(),
            "allowedOrigins": origins,
            "maxBodyBytes": MAX_BODY_BYTES,
            "explicitApprovalRequired": ["apps/launch", "minecraft/launch", "wine/run", "packages/install", "packages/uninstall"],
            "noSilentElevation": true,
            "externalNetwork": "none (except host package manager when explicitly approved)",
        },
    })
}

fn dispatch(
    method: &str,
    path: &str,
    query: &str,
    body_bytes: &[u8],
    state: &Arc<Mutex<AppState>>,
) -> ApiResult<Value> {
    let registry = state.lock().map_err(|_| ApiErr::new(500, "STATE_LOCK", "State lock failed"))?.processes.clone();
    match (method, path) {
        ("GET", "/api/status") => Ok(status_json(state)),
        ("POST", "/api/unpair") => Ok(json!({ "ok": true, "message": "Unpaired; discard the local session token." })),
        ("GET", "/api/apps") => Ok(apps::apps_json()),
        ("POST", "/api/apps/launch") => {
            let body = parse_json_body(body_bytes)?;
            let app_id = require_str(&body, "appId")?;
            let approve = body.get("approve").and_then(Value::as_bool).unwrap_or(false);
            apps::launch_app(&registry, app_id, approve)
        }
        ("GET", "/api/processes") => Ok(json!({ "processes": registry.list_json() })),
        ("GET", "/api/processes/logs") => {
            let id = query_get(query, "id").unwrap_or_default();
            registry.logs_json(id.trim())
        }
        ("POST", "/api/processes/terminate") => {
            let body = parse_json_body(body_bytes)?;
            let id = require_str(&body, "id")?;
            registry.terminate(id.trim())
        }
        ("GET", "/api/fs/roots") => Ok(fsapi::fs_roots()),
        ("GET", "/api/fs/list") => {
            let root = query_get(query, "root").unwrap_or_default();
            let path = query_get(query, "path").unwrap_or_else(|| "/".to_string());
            fsapi::fs_list(root.trim(), &path)
        }
        ("GET", "/api/fs/read") => {
            let root = query_get(query, "root").unwrap_or_default();
            let path = query_get(query, "path").unwrap_or_default();
            let encoding = query_get(query, "encoding").unwrap_or_else(|| "utf8".to_string());
            fsapi::fs_read(root.trim(), &path, encoding.trim())
        }
        ("POST", "/api/fs/write") => { let body = parse_json_body(body_bytes)?; fsapi::fs_write(&body) }
        ("POST", "/api/fs/mkdir") => { let body = parse_json_body(body_bytes)?; fsapi::fs_mkdir(&body) }
        ("POST", "/api/fs/rename") => { let body = parse_json_body(body_bytes)?; fsapi::fs_rename(&body) }
        ("POST", "/api/fs/delete") => { let body = parse_json_body(body_bytes)?; fsapi::fs_delete(&body) }
        ("GET", "/api/minecraft/status") => Ok(minecraft::status()),
        ("GET", "/api/minecraft/logs") => {
            let id = query_get(query, "id").unwrap_or_default();
            minecraft::logs(id.trim())
        }
        ("POST", "/api/minecraft/launch") => {
            let body = parse_json_body(body_bytes)?;
            let instance_id = require_str(&body, "instanceId")?;
            let approve = body.get("approve").and_then(Value::as_bool).unwrap_or(false);
            minecraft::launch(&registry, instance_id.trim(), approve)
        }
        ("GET", "/api/wine/status") => Ok(wine::wine_status()),
        ("GET", "/api/wine/bat-source") => {
            let path = query_get(query, "path").unwrap_or_default();
            wine::bat_source(&path)
        }
        ("POST", "/api/wine/run") => { let body = parse_json_body(body_bytes)?; wine::wine_run(&registry, &body) }
        ("GET", "/api/packages") => Ok(apps::packages_json()),
        ("POST", "/api/packages/install") => {
            let body = parse_json_body(body_bytes)?;
            let package_id = require_str(&body, "packageId")?;
            let approve = body.get("approve").and_then(Value::as_bool).unwrap_or(false);
            apps::package_install(package_id.trim(), approve)
        }
        ("POST", "/api/packages/uninstall") => {
            let body = parse_json_body(body_bytes)?;
            let package_id = require_str(&body, "packageId")?;
            let approve = body.get("approve").and_then(Value::as_bool).unwrap_or(false);
            apps::package_uninstall(package_id.trim(), approve)
        }
        _ => Err(ApiErr::new(404, "NOT_FOUND", "Unknown native runtime endpoint")),
    }
}

fn handle_request(stream: TcpStream, req: HttpReq, state: Arc<Mutex<AppState>>) {
    let method = req.method.clone();
    let path = req.path.clone();
    let query = req.query.clone();
    let origin = req.header("Origin").map(|s| s.to_string());
    let allowed_origin: Option<String> = origin.as_ref().and_then(|o| {
        let guard = state.lock().ok()?;
        if guard.origins.iter().any(|allowed| allowed == o) { Some(o.clone()) } else { None }
    });

    if method == "OPTIONS" {
        // Browser preflight. Origin must be on the explicit allowlist; sandboxed game iframes have
        // origin "null" and are rejected. Private-network preflight is allowed for loopback use.
        let Some(o) = allowed_origin else {
            send_error(stream, None, 403, "ORIGIN_NOT_ALLOWED", "Origin is not in the native runtime allowlist");
            return;
        };
        let mut headers = base_headers(Some(&o));
        headers.push(("Access-Control-Allow-Methods".to_string(), "GET, POST, OPTIONS".to_string()));
        headers.push(("Access-Control-Allow-Headers".to_string(), "Authorization, Content-Type, Accept".to_string()));
        headers.push(("Access-Control-Max-Age".to_string(), "600".to_string()));
        headers.push(("Access-Control-Allow-Private-Network".to_string(), "true".to_string()));
        write_response(stream, 204, b"", &headers);
        return;
    }

    let Some(allowed) = allowed_origin else {
        send_error(stream, None, 403, "ORIGIN_NOT_ALLOWED", "Origin is missing or not in the native runtime allowlist");
        return;
    };
    let origin_ref = Some(allowed.as_str());

    if path == "/api/pair" {
        if method != "POST" {
            send_error(stream, origin_ref, 405, "METHOD_NOT_ALLOWED", "Use POST /api/pair");
            return;
        }
        if req.body.len() > 16 * 1024 {
            send_error(stream, origin_ref, 413, "PAYLOAD_TOO_LARGE", "Pairing body is too large");
            return;
        }
        let body = match parse_json_body(&req.body) {
            Ok(b) => b,
            Err(e) => { send_error(stream, origin_ref, e.status, e.code, &e.message); return; }
        };
        let code = body.get("code").and_then(Value::as_str).unwrap_or("");
        match handle_pair(&state, code) {
            Ok(v) => send_json(stream, origin_ref, 200, v),
            Err(e) => send_error(stream, origin_ref, e.status, e.code, &e.message),
        }
        return;
    }

    // All remaining endpoints require a valid Bearer session token.
    let auth = req.header("Authorization").unwrap_or("").to_string();
    let token = auth.strip_prefix("Bearer ").map(|s| s.trim()).unwrap_or("").to_string();
    let authorized = if token.is_empty() {
        false
    } else {
        state.lock().map(|g| g.tokens.iter().any(|t| util::constant_time_eq(t, &token))).unwrap_or(false)
    };
    if !authorized {
        send_error(stream, origin_ref, 401, "NATIVE_UNAUTHORISED", "Missing or invalid native session token. Pair again.");
        return;
    }

    let result = dispatch(&method, &path, &query, &req.body, &state);
    if path == "/api/unpair" && method == "POST" {
        if let Ok(mut guard) = state.lock() {
            guard.tokens.retain(|t| !util::constant_time_eq(t, &token));
        }
    }
    match result {
        Ok(value) => send_json(stream, origin_ref, 200, value),
        Err(e) => send_error(stream, origin_ref, e.status, e.code, &e.message),
    }
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

fn read_http_request(stream: &mut TcpStream) -> Result<HttpReq, (u16, &'static str)> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(20)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(20)));
    let mut buf: Vec<u8> = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    let header_end = loop {
        if let Some(pos) = find_header_end(&buf) {
            break pos;
        }
        if buf.len() > MAX_HEADER_BYTES {
            return Err((431, "Request headers too large"));
        }
        match stream.read(&mut chunk) {
            Ok(0) => return Err((400, "Incomplete HTTP request")),
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
            Err(_) => return Err((400, "Could not read HTTP request")),
        }
    };
    let head_text = String::from_utf8_lossy(&buf[..header_end]).to_string();
    let mut lines = head_text.split("\r\n");
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_ascii_uppercase();
    let target = parts.next().unwrap_or("");
    let version = parts.next().unwrap_or("");
    if method.is_empty() || target.is_empty() || !version.starts_with("HTTP/1.") {
        return Err((400, "Malformed HTTP request line"));
    }
    if !["GET", "POST", "OPTIONS"].contains(&method.as_str()) {
        return Err((405, "Only GET, POST and OPTIONS are supported"));
    }
    let mut headers: Vec<(String, String)> = Vec::new();
    for line in lines {
        if line.is_empty() { continue; }
        if let Some((k, v)) = line.split_once(':') {
            headers.push((k.trim().to_ascii_lowercase(), v.trim().to_string()));
        }
    }
    let header = |name: &str| headers.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str());
    if let Some(te) = header("transfer-encoding") {
        if te.to_ascii_lowercase().contains("chunked") {
            return Err((400, "Chunked request bodies are not supported"));
        }
    }
    if version == "HTTP/1.0" && method == "POST" {
        return Err((400, "HTTP/1.0 POST is not supported"));
    }
    let content_length: usize = match header("content-length") {
        Some(v) => v.trim().parse().map_err(|_| (400, "Invalid Content-Length"))?,
        None => 0,
    };
    if content_length > MAX_BODY_BYTES {
        return Err((413, "Request body too large"));
    }
    let already = &buf[header_end + 4..];
    let mut body: Vec<u8> = Vec::with_capacity(content_length);
    let take = already.len().min(content_length);
    body.extend_from_slice(&already[..take]);
    while body.len() < content_length {
        match stream.read(&mut chunk) {
            Ok(0) => return Err((400, "Incomplete HTTP request body")),
            Ok(n) => {
                let need = content_length - body.len();
                body.extend_from_slice(&chunk[..n.min(need)]);
            }
            Err(_) => return Err((400, "Could not read HTTP request body")),
        }
    }
    let (path, query) = match target.split_once('?') {
        Some((p, q)) => (p.to_string(), q.to_string()),
        None => (target.to_string(), String::new()),
    };
    if !path.starts_with('/') {
        return Err((400, "Request target must start with /"));
    }
    Ok(HttpReq { method, path, query, headers, body })
}

fn main() {
    let port: u16 = env::var("HZ_NATIVE_PORT").ok().and_then(|v| v.parse().ok()).filter(|p| *p >= 1024).unwrap_or(47800);
    let pairing_code = random_pairing_code();
    let origins = default_origins();
    let state = Arc::new(Mutex::new(AppState {
        pairing_code: pairing_code.clone(),
        tokens: Vec::new(),
        failed_attempts: 0,
        locked_until_ms: 0,
        processes: ProcessRegistry::new(),
        origins: origins.clone(),
        port,
    }));
    let bind_addr = format!("127.0.0.1:{}", port);
    let listener = match TcpListener::bind(&bind_addr) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("HZ OS native runtime could not bind to loopback {}: {}", bind_addr, e);
            eprintln!("Only loopback binding is supported; choose another HZ_NATIVE_PORT (>=1024).");
            std::process::exit(1);
        }
    };
    println!("HZ OS native runtime v{} (optional Linux companion)", VERSION);
    println!("Listening on loopback: http://{}", bind_addr);
    println!("Allowed browser origins: {}", origins.join(", "));
    println!("Set HZ_NATIVE_ORIGINS (comma separated) to add local development origins.");
    println!("Pairing code (single use, rotates after pairing): {}", pairing_code);
    println!("Open HZ OS -> Linux Native, enter this URL and pairing code. Never share the code or session token.");
    for incoming in listener.incoming() {
        let mut stream = match incoming {
            Ok(s) => s,
            Err(_) => continue,
        };
        let state = state.clone();
        thread::spawn(move || {
            match read_http_request(&mut stream) {
                Ok(req) => handle_request(stream, req, state),
                Err((status, message)) => {
                    let body = format!("{{\"ok\":false,\"error\":\"{}\",\"code\":\"BAD_HTTP\"}}", message.replace('"', "'"));
                    let headers = vec![("Content-Type".to_string(), "application/json; charset=utf-8".to_string())];
                    write_response(stream, status, body.as_bytes(), &headers);
                }
            }
        });
    }
}
