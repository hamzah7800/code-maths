// Web Proxy 13.6 WebAssembly rewriting kernel (experimental, isolated from the stable
// production backend rewriter). It only performs the narrow, deterministic operation of
// absolutizing root-relative URLs (`/path` but not `//host`) in HTML attributes and CSS
// `url(...)` values. It never resolves DNS, fetches URLs, runs JavaScript, or replaces the
// backend's validated HTTP/rewriting pipeline.
//
// The JS module `proxy/rewriter-engine.js` loads this module lazily, validates its ABI, and
// keeps a JavaScript fallback with identical output for the supported fixtures.

const ABI_VERSION: i32 = 1;
const FEATURE_SIMD: i32 = 2;
const FEATURE_ATOMICS: i32 = 4;

#[no_mangle]
pub extern "C" fn abi_version() -> i32 {
    ABI_VERSION
}

#[no_mangle]
pub extern "C" fn engine_features() -> i32 {
    let mut flags = ABI_VERSION;
    #[cfg(target_feature = "simd128")]
    {
        flags |= FEATURE_SIMD;
    }
    #[cfg(target_feature = "atomics")]
    {
        flags |= FEATURE_ATOMICS;
    }
    flags
}

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let size = if len == 0 { 1 } else { len };
    let mut buf: Vec<u8> = Vec::with_capacity(size);
    let ptr = buf.as_mut_ptr();
    core::mem::forget(buf);
    ptr
}

/// # Safety
/// `ptr` must come from `alloc(cap)` and not be used after this call.
#[no_mangle]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, cap: usize) {
    if ptr.is_null() {
        return;
    }
    let size = if cap == 0 { 1 } else { cap };
    let _ = Vec::from_raw_parts(ptr, 0, size);
}

fn ascii_lower(b: u8) -> u8 {
    if b >= b'A' && b <= b'Z' {
        b + 32
    } else {
        b
    }
}

fn eq_ignore_ascii(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut i = 0;
    while i < a.len() {
        if ascii_lower(a[i]) != ascii_lower(b[i]) {
            return false;
        }
        i += 1;
    }
    true
}

struct Writer {
    ptr: *mut u8,
    cap: usize,
    pos: usize,
    overflow: bool,
}

impl Writer {
    fn new(ptr: *mut u8, cap: usize) -> Self {
        Self { ptr, cap, pos: 0, overflow: false }
    }

    fn push(&mut self, b: u8) {
        if self.overflow {
            return;
        }
        if self.pos >= self.cap {
            self.overflow = true;
            return;
        }
        unsafe {
            *self.ptr.add(self.pos) = b;
        }
        self.pos += 1;
    }

    fn extend(&mut self, bytes: &[u8]) {
        let mut i = 0;
        while i < bytes.len() {
            self.push(bytes[i]);
            i += 1;
        }
    }
}

fn byte_at(input: &[u8], index: usize) -> Option<u8> {
    if index < input.len() {
        Some(input[index])
    } else {
        None
    }
}

fn starts_with_ci(input: &[u8], at: usize, needle: &[u8]) -> bool {
    if at + needle.len() > input.len() {
        return false;
    }
    let mut i = 0;
    while i < needle.len() {
        if ascii_lower(input[at + i]) != ascii_lower(needle[i]) {
            return false;
        }
        i += 1;
    }
    true
}

fn is_space(b: u8) -> bool {
    b == b' ' || b == b'\t' || b == b'\r' || b == b'\n' || b == 0x0c
}

fn is_name_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b':' || b == b'@' || b == b'.'
}

fn is_url_attribute(name: &[u8]) -> bool {
    const NAMES: [&[u8]; 8] = [
        b"href", b"src", b"action", b"poster", b"formaction", b"data", b"cite", b"background",
    ];
    let mut i = 0;
    while i < NAMES.len() {
        if eq_ignore_ascii(name, NAMES[i]) {
            return true;
        }
        i += 1;
    }
    false
}

fn is_root_relative_at(input: &[u8], at: usize) -> bool {
    match byte_at(input, at) {
        Some(b'/') => !matches!(byte_at(input, at + 1), Some(b'/')),
        _ => false,
    }
}

/// Scan HTML bytes and insert `origin` before root-relative URL attribute values.
/// Supported attributes: href, src, action, poster, formaction, data, cite, background.
/// Comments and raw text inside `<script>` / `<style>` are copied unchanged.
///
/// Returns the number of output bytes, or a negative value on output-buffer overflow.
/// # Safety
/// All pointer/length pairs must reference readable/writable WASM memory for the stated lengths.
#[no_mangle]
pub unsafe extern "C" fn rewrite_html_root_urls(
    in_ptr: *const u8,
    in_len: usize,
    origin_ptr: *const u8,
    origin_len: usize,
    out_ptr: *mut u8,
    out_cap: usize,
) -> i32 {
    let input = core::slice::from_raw_parts(in_ptr, in_len);
    let origin = core::slice::from_raw_parts(origin_ptr, origin_len);
    let mut w = Writer::new(out_ptr, out_cap);
    let mut i = 0usize;
    while i < input.len() {
        if input[i] != b'<' {
            w.push(input[i]);
            i += 1;
            continue;
        }
        // HTML comment: copy verbatim until "-->".
        if starts_with_ci(input, i, b"<!--") {
            let start = i;
            i += 4;
            while i + 2 < input.len() && !(input[i] == b'-' && input[i + 1] == b'-' && input[i + 2] == b'>') {
                i += 1;
            }
            i = if i + 2 < input.len() { i + 3 } else { input.len() };
            w.extend(&input[start..i]);
            continue;
        }
        // Copy tag opening and tag name.
        w.push(b'<');
        i += 1;
        let mut tag_name: Vec<u8> = Vec::new();
        while i < input.len() && (input[i].is_ascii_alphanumeric() || input[i] == b'-' || input[i] == b':') {
            tag_name.push(ascii_lower(input[i]));
            w.push(input[i]);
            i += 1;
        }
        let raw_text_tag = tag_name == b"script" || tag_name == b"style";
        let mut closed = false;
        while i < input.len() {
            let b = input[i];
            if b == b'>' {
                w.push(b);
                i += 1;
                closed = true;
                break;
            }
            if b == b'/' && byte_at(input, i + 1) == Some(b'>') {
                w.push(b);
                w.push(b'>');
                i += 2;
                closed = true;
                break;
            }
            if is_space(b) || b == b'/' {
                w.push(b);
                i += 1;
                continue;
            }
            // Attribute name.
            let name_start = i;
            while i < input.len() && is_name_char(input[i]) {
                w.push(input[i]);
                i += 1;
            }
            if i == name_start {
                // Unexpected byte in a tag: copy it so malformed markup is preserved.
                w.push(input[i]);
                i += 1;
                continue;
            }
            let name_end = i;
            let attr_name = &input[name_start..name_end];
            let mut after_name = i;
            while after_name < input.len() && is_space(input[after_name]) {
                after_name += 1;
            }
            if byte_at(input, after_name) != Some(b'=') {
                continue;
            }
            while i < after_name {
                w.push(input[i]);
                i += 1;
            }
            w.push(b'=');
            i += 1;
            while i < input.len() && is_space(input[i]) {
                w.push(input[i]);
                i += 1;
            }
            if i >= input.len() {
                break;
            }
            let quote = input[i];
            let quoted = quote == b'"' || quote == b'\'';
            if quoted {
                w.push(quote);
                i += 1;
                if is_url_attribute(attr_name) && is_root_relative_at(input, i) {
                    w.extend(origin);
                }
                while i < input.len() && input[i] != quote {
                    w.push(input[i]);
                    i += 1;
                }
                if i < input.len() {
                    w.push(input[i]);
                    i += 1;
                }
            } else {
                if is_url_attribute(attr_name) && is_root_relative_at(input, i) {
                    w.extend(origin);
                }
                while i < input.len() && !is_space(input[i]) && input[i] != b'>' && !(input[i] == b'/' && byte_at(input, i + 1) == Some(b'>')) {
                    w.push(input[i]);
                    i += 1;
                }
            }
        }
        if !closed {
            // Unterminated tag: the loop copied all remaining bytes.
            break;
        }
        if raw_text_tag {
            // Copy raw text until the matching closing tag (case-insensitive).
            let closing: &[u8] = if tag_name == b"script" { b"</script" } else { b"</style" };
            while i < input.len() {
                if starts_with_ci(input, i, closing) {
                    break;
                }
                w.push(input[i]);
                i += 1;
            }
        }
    }
    if w.overflow {
        -1
    } else {
        w.pos as i32
    }
}

/// Scan CSS bytes and insert `origin` before root-relative `url(/...)` values.
/// Comments are copied unchanged. Returns output length or negative on overflow.
/// # Safety
/// All pointer/length pairs must reference readable/writable WASM memory for the stated lengths.
#[no_mangle]
pub unsafe extern "C" fn rewrite_css_root_urls(
    in_ptr: *const u8,
    in_len: usize,
    origin_ptr: *const u8,
    origin_len: usize,
    out_ptr: *mut u8,
    out_cap: usize,
) -> i32 {
    let input = core::slice::from_raw_parts(in_ptr, in_len);
    let origin = core::slice::from_raw_parts(origin_ptr, origin_len);
    let mut w = Writer::new(out_ptr, out_cap);
    let mut i = 0usize;
    while i < input.len() {
        // Copy comments verbatim.
        if input[i] == b'/' && byte_at(input, i + 1) == Some(b'*') {
            w.push(b'/');
            w.push(b'*');
            i += 2;
            while i < input.len() {
                if input[i] == b'*' && byte_at(input, i + 1) == Some(b'/') {
                    w.push(b'*');
                    w.push(b'/');
                    i += 2;
                    break;
                }
                w.push(input[i]);
                i += 1;
            }
            continue;
        }
        if starts_with_ci(input, i, b"url(") {
            w.extend(&input[i..i + 4]);
            i += 4;
            while i < input.len() && is_space(input[i]) {
                w.push(input[i]);
                i += 1;
            }
            let quote = match byte_at(input, i) {
                Some(q) if q == b'"' || q == b'\'' => {
                    w.push(q);
                    i += 1;
                    Some(q)
                }
                _ => None,
            };
            if is_root_relative_at(input, i) {
                w.extend(origin);
            }
            while i < input.len() {
                let b = input[i];
                if let Some(q) = quote {
                    if b == q {
                        w.push(b);
                        i += 1;
                        break;
                    }
                } else if b == b')' {
                    break;
                }
                w.push(b);
                i += 1;
            }
            continue;
        }
        w.push(input[i]);
        i += 1;
    }
    if w.overflow {
        -1
    } else {
        w.pos as i32
    }
}
