// HZ OS 0.1 native companion — approved-directory file operations with path validation.
use crate::sysinfo::{approved_roots, resolve_existing, resolve_parent, Root};
use crate::util::{base64_decode, base64_encode, mime_from_name, now_ms, percent_bytes, ApiErr, ApiResult};
use crate::json;
use crate::json::Value;
use std::fs;
use std::path::Path;
use std::time::UNIX_EPOCH;

const MAX_WRITE_BYTES: usize = 8 * 1024 * 1024;
const MAX_READ_BYTES: usize = 12 * 1024 * 1024;

fn field<'a>(body: &'a Value, key: &str) -> ApiResult<&'a str> {
    body.get(key).and_then(Value::as_str).ok_or_else(|| ApiErr::bad_request(format!("Missing string field: {}", key)))
}

fn modified_ms(meta: &fs::Metadata) -> u64 {
    meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0)
}

pub fn fs_roots() -> Value {
    let roots: Vec<Value> = approved_roots()
        .into_iter()
        .map(|r| json!({ "id": r.id, "label": r.label, "path": r.path.to_string_lossy() }))
        .collect();
    json!({ "roots": roots })
}

fn approved_root_paths() -> Vec<std::path::PathBuf> {
    approved_roots().into_iter().map(|r: Root| r.path).collect()
}

pub fn fs_list(root_id: &str, rel: &str) -> ApiResult<Value> {
    let (root, canon, logical) = resolve_existing(root_id, rel, true)?;
    if !canon.is_dir() {
        return Err(ApiErr::bad_request("Path is not a directory"));
    }
    let mut entries: Vec<Value> = Vec::new();
    let rd = fs::read_dir(&canon).map_err(|e| ApiErr::new(500, "READ_DIR_FAILED", format!("Could not list directory: {}", e)))?;
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.contains('\0') { continue; }
        let path = entry.path();
        let meta = match fs::symlink_metadata(&path) { Ok(m) => m, Err(_) => continue };
        if meta.file_type().is_symlink() {
            // Never expose symlinks through the approved-directory API.
            continue;
        }
        let ok_canon = match fs::canonicalize(&path) { Ok(c) => c, Err(_) => continue };
        if !ok_canon.starts_with(&root.path) { continue; }
        let is_dir = meta.is_dir();
        let item_logical = if logical == "/" { format!("/{}", name) } else { format!("{}/{}", logical, name) };
        entries.push(json!({
            "name": name,
            "path": item_logical,
            "type": if is_dir { "dir" } else { "file" },
            "size": if is_dir { 0 } else { meta.len() },
            "modified": modified_ms(&meta),
        }));
    }
    entries.sort_by(|a, b| {
        let ad = a.get("type").and_then(Value::as_str) == Some("dir");
        let bd = b.get("type").and_then(Value::as_str) == Some("dir");
        bd.cmp(&ad).then_with(|| {
            a.get("name").and_then(Value::as_str).unwrap_or("").to_ascii_lowercase()
                .cmp(&b.get("name").and_then(Value::as_str).unwrap_or("").to_ascii_lowercase())
        })
    });
    Ok(json!({
        "root": root.id,
        "rootPath": root.path.to_string_lossy(),
        "path": logical,
        "entries": entries,
    }))
}

pub fn fs_read(root_id: &str, rel: &str, encoding: &str) -> ApiResult<Value> {
    let (root, canon, logical) = resolve_existing(root_id, rel, false)?;
    let meta = fs::metadata(&canon).map_err(|_| ApiErr::not_found("File not found"))?;
    if !meta.is_file() {
        return Err(ApiErr::bad_request("Path is not a regular file"));
    }
    if meta.len() > MAX_READ_BYTES as u64 {
        return Err(ApiErr::new(413, "FILE_TOO_LARGE", "File is too large to read through HZ OS (max 12 MB)"));
    }
    let bytes = fs::read(&canon).map_err(|e| ApiErr::new(500, "READ_FAILED", format!("Could not read file: {}", e)))?;
    let name = canon.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "file".to_string());
    let enc = encoding.to_ascii_lowercase();
    let (encoding_out, content) = if enc == "base64" {
        ("base64".to_string(), base64_encode(&bytes))
    } else {
        match String::from_utf8(bytes) {
            Ok(text) => ("utf8".to_string(), text),
            Err(_) => return Err(ApiErr::new(415, "NOT_UTF8", "File is not valid UTF-8 text; request encoding=base64 to download it")),
        }
    };
    Ok(json!({
        "root": root.id,
        "rootPath": root.path.to_string_lossy(),
        "path": logical,
        "name": &name,
        "size": meta.len(),
        "encoding": encoding_out,
        "content": content,
        "mime": mime_from_name(&name),
        "modified": modified_ms(&meta),
    }))
}

fn decode_data_url(data_url: &str) -> ApiResult<Vec<u8>> {
    let comma = data_url.find(',').ok_or_else(|| ApiErr::bad_request("Invalid data URL"))?;
    let meta = &data_url[..comma];
    let payload = &data_url[comma + 1..];
    if meta.to_ascii_lowercase().contains(";base64") {
        base64_decode(payload)
    } else {
        Ok(percent_bytes(payload))
    }
}

pub fn fs_write(body: &Value) -> ApiResult<Value> {
    let root_id = field(body, "root")?;
    let rel = field(body, "path")?;
    let content = field(body, "content")?;
    let encoding = body.get("encoding").and_then(Value::as_str).unwrap_or("utf8").to_ascii_lowercase();
    let bytes = match encoding.as_str() {
        "utf8" | "text" => content.as_bytes().to_vec(),
        "base64" => base64_decode(content)?,
        "dataurl" => decode_data_url(content)?,
        _ => return Err(ApiErr::bad_request("Unsupported encoding (use utf8, base64 or dataurl)")),
    };
    if bytes.len() > MAX_WRITE_BYTES {
        return Err(ApiErr::new(413, "FILE_TOO_LARGE", "Write is too large (max 8 MB)"));
    }
    let (root, logical, parent, filename) = resolve_parent(root_id, rel)?;
    let target = parent.join(&filename);
    if let Ok(meta) = fs::symlink_metadata(&target) {
        if meta.file_type().is_symlink() {
            return Err(ApiErr::forbidden("Refusing to write through a symbolic link"));
        }
        if meta.is_dir() {
            return Err(ApiErr::conflict("A folder with that name already exists"));
        }
    }
    let tmp = parent.join(format!(".hz-tmp-{}-{}", std::process::id(), now_ms()));
    fs::write(&tmp, &bytes).map_err(|e| ApiErr::new(500, "WRITE_FAILED", format!("Could not write file: {}", e)))?;
    if let Err(e) = fs::rename(&tmp, &target) {
        let _ = fs::remove_file(&tmp);
        return Err(ApiErr::new(500, "WRITE_FAILED", format!("Could not replace file: {}", e)));
    }
    Ok(json!({
        "ok": true, "root": root.id, "path": logical, "size": bytes.len(),
        "rootPath": root.path.to_string_lossy(),
    }))
}

pub fn fs_mkdir(body: &Value) -> ApiResult<Value> {
    let root_id = field(body, "root")?;
    let rel = field(body, "path")?;
    let (root, logical, parent, filename) = resolve_parent(root_id, rel)?;
    let target = parent.join(&filename);
    if fs::symlink_metadata(&target).is_ok() {
        return Err(ApiErr::conflict("An item with that name already exists"));
    }
    fs::create_dir(&target).map_err(|e| ApiErr::new(500, "MKDIR_FAILED", format!("Could not create folder: {}", e)))?;
    Ok(json!({ "ok": true, "root": root.id, "path": logical, "rootPath": root.path.to_string_lossy() }))
}

pub fn fs_rename(body: &Value) -> ApiResult<Value> {
    let root_id = field(body, "root")?;
    let rel = field(body, "path")?;
    let new_name = field(body, "newName")?.trim().to_string();
    if new_name.is_empty() || new_name == "." || new_name == ".." || new_name.contains('/') || new_name.contains('\\') || new_name.contains('\0') {
        return Err(ApiErr::bad_request("New name must be a plain file or folder name without separators"));
    }
    let (_root, source, logical) = resolve_existing(root_id, rel, false)?;
    let parent = source.parent().ok_or_else(|| ApiErr::forbidden("Root directory cannot be renamed"))?;
    let target = parent.join(&new_name);
    if fs::symlink_metadata(&target).is_ok() {
        return Err(ApiErr::conflict("An item with that name already exists"));
    }
    let canonical_roots = approved_root_paths();
    if !canonical_roots.iter().any(|r| target.starts_with(r)) {
        return Err(ApiErr::forbidden("Target is outside the approved root"));
    }
    fs::rename(&source, &target).map_err(|e| ApiErr::new(500, "RENAME_FAILED", format!("Could not rename item: {}", e)))?;
    let parent_logical = match logical.rfind('/') { Some(0) => String::new(), Some(i) => logical[..i].to_string(), None => String::new() };
    Ok(json!({ "ok": true, "path": format!("{}/{}", parent_logical, new_name) }))
}

pub fn fs_delete(body: &Value) -> ApiResult<Value> {
    let root_id = field(body, "root")?;
    let rel = field(body, "path")?;
    let (_root, target, logical) = resolve_existing(root_id, rel, false)?;
    let meta = fs::symlink_metadata(&target).map_err(|_| ApiErr::not_found("Item not found"))?;
    if meta.is_dir() {
        fs::remove_dir_all(&target).map_err(|e| ApiErr::new(500, "DELETE_FAILED", format!("Could not delete folder: {}", e)))?;
    } else {
        fs::remove_file(&target).map_err(|e| ApiErr::new(500, "DELETE_FAILED", format!("Could not delete file: {}", e)))?;
    }
    Ok(json!({ "ok": true, "path": logical }))
}
