// Minimal zero-dependency JSON value, parser, serializer and json! macro subset used by the
// HZ OS native companion. Keeping the runtime dependency-free lets it be checked offline.
use std::fmt;

#[derive(Clone, Debug, PartialEq)]
pub struct Map(Vec<(String, Value)>);

impl Map {
    pub fn new() -> Self { Self(Vec::new()) }
    pub fn insert(&mut self, key: String, value: Value) { self.0.push((key, value)); }
    pub fn get(&self, key: &str) -> Option<&Value> { self.0.iter().rev().find(|(k, _)| k == key).map(|(_, v)| v) }
    pub fn len(&self) -> usize { self.0.len() }
    pub fn iter(&self) -> std::slice::Iter<'_, (String, Value)> { self.0.iter() }
}
impl Default for Map {
    fn default() -> Self { Self::new() }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Value {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<Value>),
    Obj(Map),
}

impl Value {
    pub fn get(&self, key: &str) -> Option<&Value> {
        match self { Value::Obj(map) => map.get(key), _ => None }
    }
    pub fn as_str(&self) -> Option<&str> {
        match self { Value::Str(s) => Some(s.as_str()), _ => None }
    }
    pub fn as_bool(&self) -> Option<bool> {
        match self { Value::Bool(b) => Some(*b), _ => None }
    }
    pub fn as_array(&self) -> Option<&Vec<Value>> {
        match self { Value::Arr(a) => Some(a), _ => None }
    }
    pub fn as_u64(&self) -> Option<u64> {
        match self { Value::Num(n) if *n >= 0.0 && n.fract() == 0.0 => Some(*n as u64), _ => None }
    }
    pub fn is_null(&self) -> bool { matches!(self, Value::Null) }
    pub fn to_json_string(&self) -> String { self.to_string() }
}

impl fmt::Display for Value {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Value::Null => f.write_str("null"),
            Value::Bool(b) => f.write_str(if *b { "true" } else { "false" }),
            Value::Num(n) => {
                if !n.is_finite() { f.write_str("null") }
                else if n.fract() == 0.0 && n.abs() < 9.0e15 { write!(f, "{}", *n as i64) }
                else { write!(f, "{}", n) }
            }
            Value::Str(s) => write_escaped(f, s),
            Value::Arr(items) => {
                f.write_str("[")?;
                for (i, item) in items.iter().enumerate() {
                    if i > 0 { f.write_str(",")?; }
                    write!(f, "{}", item)?;
                }
                f.write_str("]")
            }
            Value::Obj(map) => {
                f.write_str("{")?;
                for (i, (k, v)) in map.0.iter().enumerate() {
                    if i > 0 { f.write_str(",")?; }
                    write_escaped(f, k)?;
                    f.write_str(":")?;
                    write!(f, "{}", v)?;
                }
                f.write_str("}")
            }
        }
    }
}

fn write_escaped(f: &mut fmt::Formatter<'_>, s: &str) -> fmt::Result {
    f.write_str("\"")?;
    for c in s.chars() {
        match c {
            '"' => f.write_str("\\\"")?,
            '\\' => f.write_str("\\\\")?,
            '\n' => f.write_str("\\n")?,
            '\r' => f.write_str("\\r")?,
            '\t' => f.write_str("\\t")?,
            '\u{08}' => f.write_str("\\b")?,
            '\u{0c}' => f.write_str("\\f")?,
            c if (c as u32) < 0x20 => write!(f, "\\u{:04x}", c as u32)?,
            c => write!(f, "{}", c)?,
        }
    }
    f.write_str("\"")
}

pub trait IntoJson { fn into_json(self) -> Value; }

impl IntoJson for Value { fn into_json(self) -> Value { self } }
impl<T: IntoJson + Clone> IntoJson for &T { fn into_json(self) -> Value { self.clone().into_json() } }
impl IntoJson for &str { fn into_json(self) -> Value { Value::Str(self.to_string()) } }
impl IntoJson for String { fn into_json(self) -> Value { Value::Str(self) } }
impl IntoJson for std::borrow::Cow<'_, str> { fn into_json(self) -> Value { Value::Str(self.into_owned()) } }
impl IntoJson for bool { fn into_json(self) -> Value { Value::Bool(self) } }
impl IntoJson for i8 { fn into_json(self) -> Value { Value::Num(self as f64) } }
impl IntoJson for u8 { fn into_json(self) -> Value { Value::Num(self as f64) } }
impl IntoJson for i16 { fn into_json(self) -> Value { Value::Num(self as f64) } }
impl IntoJson for u16 { fn into_json(self) -> Value { Value::Num(self as f64) } }
impl IntoJson for i32 { fn into_json(self) -> Value { Value::Num(self as f64) } }
impl IntoJson for u32 { fn into_json(self) -> Value { Value::Num(self as f64) } }
impl IntoJson for i64 { fn into_json(self) -> Value { Value::Num(self as f64) } }
impl IntoJson for u64 { fn into_json(self) -> Value { Value::Num(self as f64) } }
impl IntoJson for usize { fn into_json(self) -> Value { Value::Num(self as f64) } }
impl IntoJson for isize { fn into_json(self) -> Value { Value::Num(self as f64) } }
impl IntoJson for f64 { fn into_json(self) -> Value { Value::Num(self) } }
impl<T: IntoJson> IntoJson for Option<T> {
    fn into_json(self) -> Value { match self { Some(v) => v.into_json(), None => Value::Null } }
}
impl<T: IntoJson> IntoJson for Vec<T> {
    fn into_json(self) -> Value { Value::Arr(self.into_iter().map(|v| v.into_json()).collect()) }
}

pub fn to_value<T: IntoJson>(value: T) -> Value { value.into_json() }

#[macro_export]
macro_rules! json {
    (null) => { $crate::json::Value::Null };
    (true) => { $crate::json::Value::Bool(true) };
    (false) => { $crate::json::Value::Bool(false) };
    ([]) => { $crate::json::Value::Arr(Vec::new()) };
    ([ $($inner:tt)* ]) => {{
        let mut vec: Vec<$crate::json::Value> = Vec::new();
        $crate::json!(@arr vec, $($inner)*);
        $crate::json::Value::Arr(vec)
    }};
    ({ $($inner:tt)* }) => {{
        let mut map = $crate::json::Map::new();
        $crate::json!(@obj map, $($inner)*);
        $crate::json::Value::Obj(map)
    }};
    ($other:expr) => { $crate::json::to_value($other) };

    (@arr $vec:ident,) => {};
    (@arr $vec:ident, { $($inner:tt)* } , $($rest:tt)*) => {
        $vec.push($crate::json!({ $($inner)* }));
        $crate::json!(@arr $vec, $($rest)*);
    };
    (@arr $vec:ident, { $($inner:tt)* }) => {
        $vec.push($crate::json!({ $($inner)* }));
    };
    (@arr $vec:ident, [ $($inner:tt)* ] , $($rest:tt)*) => {
        $vec.push($crate::json!([ $($inner)* ]));
        $crate::json!(@arr $vec, $($rest)*);
    };
    (@arr $vec:ident, [ $($inner:tt)* ]) => {
        $vec.push($crate::json!([ $($inner)* ]));
    };
    (@arr $vec:ident, null , $($rest:tt)*) => {
        $vec.push($crate::json::Value::Null);
        $crate::json!(@arr $vec, $($rest)*);
    };
    (@arr $vec:ident, null) => {
        $vec.push($crate::json::Value::Null);
    };
    (@arr $vec:ident, $val:expr , $($rest:tt)*) => {
        $vec.push($crate::json::to_value($val));
        $crate::json!(@arr $vec, $($rest)*);
    };
    (@arr $vec:ident, $val:expr) => {
        $vec.push($crate::json::to_value($val));
    };

    (@obj $map:ident,) => {};
    (@obj $map:ident, $key:literal : { $($inner:tt)* } , $($rest:tt)*) => {
        $map.insert(String::from($key), $crate::json!({ $($inner)* }));
        $crate::json!(@obj $map, $($rest)*);
    };
    (@obj $map:ident, $key:literal : { $($inner:tt)* }) => {
        $map.insert(String::from($key), $crate::json!({ $($inner)* }));
    };
    (@obj $map:ident, $key:literal : [ $($inner:tt)* ] , $($rest:tt)*) => {
        $map.insert(String::from($key), $crate::json!([ $($inner)* ]));
        $crate::json!(@obj $map, $($rest)*);
    };
    (@obj $map:ident, $key:literal : [ $($inner:tt)* ]) => {
        $map.insert(String::from($key), $crate::json!([ $($inner)* ]));
    };
    (@obj $map:ident, $key:literal : null , $($rest:tt)*) => {
        $map.insert(String::from($key), $crate::json::Value::Null);
        $crate::json!(@obj $map, $($rest)*);
    };
    (@obj $map:ident, $key:literal : null) => {
        $map.insert(String::from($key), $crate::json::Value::Null);
    };
    (@obj $map:ident, $key:literal : $val:expr , $($rest:tt)*) => {
        $map.insert(String::from($key), $crate::json::to_value($val));
        $crate::json!(@obj $map, $($rest)*);
    };
    (@obj $map:ident, $key:literal : $val:expr) => {
        $map.insert(String::from($key), $crate::json::to_value($val));
    };
}

/* ---------- parser ---------- */
struct Parser<'a> { bytes: &'a [u8], pos: usize }

impl<'a> Parser<'a> {
    fn new(input: &'a str) -> Self { Self { bytes: input.as_bytes(), pos: 0 } }
    fn skip_ws(&mut self) {
        while self.pos < self.bytes.len() && matches!(self.bytes[self.pos], b' ' | b'\t' | b'\n' | b'\r') { self.pos += 1; }
    }
    fn peek(&self) -> Option<u8> { self.bytes.get(self.pos).copied() }
    fn parse_value(&mut self, depth: usize) -> Result<Value, String> {
        if depth > 64 { return Err("JSON nesting too deep".to_string()); }
        self.skip_ws();
        match self.peek() {
            None => Err("Unexpected end of JSON".to_string()),
            Some(b'n') => { self.literal("null")?; Ok(Value::Null) }
            Some(b't') => { self.literal("true")?; Ok(Value::Bool(true)) }
            Some(b'f') => { self.literal("false")?; Ok(Value::Bool(false)) }
            Some(b'"') => Ok(Value::Str(self.parse_string()?)),
            Some(b'[') => {
                self.pos += 1;
                let mut items = Vec::new();
                self.skip_ws();
                if self.peek() == Some(b']') { self.pos += 1; return Ok(Value::Arr(items)); }
                loop {
                    items.push(self.parse_value(depth + 1)?);
                    self.skip_ws();
                    match self.peek() {
                        Some(b',') => { self.pos += 1; }
                        Some(b']') => { self.pos += 1; break; }
                        _ => return Err("Expected , or ] in array".to_string()),
                    }
                }
                Ok(Value::Arr(items))
            }
            Some(b'{') => {
                self.pos += 1;
                let mut map = Map::new();
                self.skip_ws();
                if self.peek() == Some(b'}') { self.pos += 1; return Ok(Value::Obj(map)); }
                loop {
                    self.skip_ws();
                    if self.peek() != Some(b'"') { return Err("Expected object key string".to_string()); }
                    let key = self.parse_string()?;
                    self.skip_ws();
                    if self.peek() != Some(b':') { return Err("Expected : after object key".to_string()); }
                    self.pos += 1;
                    let value = self.parse_value(depth + 1)?;
                    map.insert(key, value);
                    self.skip_ws();
                    match self.peek() {
                        Some(b',') => { self.pos += 1; }
                        Some(b'}') => { self.pos += 1; break; }
                        _ => return Err("Expected , or } in object".to_string()),
                    }
                }
                Ok(Value::Obj(map))
            }
            Some(b'-') | Some(b'0'..=b'9') => self.parse_number(),
            Some(_) => Err("Unexpected character in JSON".to_string()),
        }
    }
    fn literal(&mut self, word: &str) -> Result<(), String> {
        if self.bytes[self.pos..].starts_with(word.as_bytes()) {
            self.pos += word.len();
            Ok(())
        } else {
            Err("Invalid JSON literal".to_string())
        }
    }
    fn parse_string(&mut self) -> Result<String, String> {
        if self.peek() != Some(b'"') { return Err("Expected string".to_string()); }
        self.pos += 1;
        let mut out = String::new();
        while self.pos < self.bytes.len() {
            let b = self.bytes[self.pos];
            self.pos += 1;
            match b {
                b'"' => return Ok(out),
                b'\\' => {
                    let esc = self.bytes.get(self.pos).copied().ok_or_else(|| "Bad escape".to_string())?;
                    self.pos += 1;
                    match esc {
                        b'"' => out.push('"'), b'\\' => out.push('\\'), b'/' => out.push('/'),
                        b'b' => out.push('\u{08}'), b'f' => out.push('\u{0c}'), b'n' => out.push('\n'),
                        b'r' => out.push('\r'), b't' => out.push('\t'),
                        b'u' => {
                            if self.pos + 4 > self.bytes.len() { return Err("Bad unicode escape".to_string()); }
                            let hex = std::str::from_utf8(&self.bytes[self.pos..self.pos + 4]).map_err(|_| "Bad unicode escape".to_string())?;
                            let code = u32::from_str_radix(hex, 16).map_err(|_| "Bad unicode escape".to_string())?;
                            self.pos += 4;
                            if (0xD800..=0xDBFF).contains(&code) && self.bytes.get(self.pos) == Some(&b'\\') && self.bytes.get(self.pos + 1) == Some(&b'u') {
                                let hex2 = std::str::from_utf8(&self.bytes[self.pos + 2..self.pos + 6]).map_err(|_| "Bad unicode escape".to_string())?;
                                let low = u32::from_str_radix(hex2, 16).map_err(|_| "Bad unicode escape".to_string())?;
                                self.pos += 6;
                                let combined = 0x10000 + ((code - 0xD800) << 10) + (low - 0xDC00);
                                out.push(char::from_u32(combined).ok_or_else(|| "Bad unicode escape".to_string())?);
                            } else {
                                out.push(char::from_u32(code).ok_or_else(|| "Bad unicode escape".to_string())?);
                            }
                        }
                        _ => return Err("Invalid escape".to_string()),
                    }
                }
                b if b < 0x20 => return Err("Control character in JSON string".to_string()),
                b if b < 0x80 => out.push(b as char),
                _ => {
                    // Decode UTF-8 sequence starting at the previous byte.
                    self.pos -= 1;
                    let rest = std::str::from_utf8(&self.bytes[self.pos..]).map_err(|_| "Invalid UTF-8 in JSON".to_string())?;
                    let ch = rest.chars().next().ok_or_else(|| "Invalid UTF-8".to_string())?;
                    out.push(ch);
                    self.pos += ch.len_utf8();
                }
            }
        }
        Err("Unterminated JSON string".to_string())
    }
    fn parse_number(&mut self) -> Result<Value, String> {
        let start = self.pos;
        if self.peek() == Some(b'-') { self.pos += 1; }
        while matches!(self.peek(), Some(b'0'..=b'9')) { self.pos += 1; }
        if self.peek() == Some(b'.') { self.pos += 1; while matches!(self.peek(), Some(b'0'..=b'9')) { self.pos += 1; } }
        if matches!(self.peek(), Some(b'e') | Some(b'E')) {
            self.pos += 1;
            if matches!(self.peek(), Some(b'+') | Some(b'-')) { self.pos += 1; }
            while matches!(self.peek(), Some(b'0'..=b'9')) { self.pos += 1; }
        }
        let text = std::str::from_utf8(&self.bytes[start..self.pos]).map_err(|_| "Invalid number".to_string())?;
        text.parse::<f64>().map(Value::Num).map_err(|_| "Invalid number".to_string())
    }
}

pub fn parse(input: &str) -> Result<Value, String> {
    let mut parser = Parser::new(input);
    let value = parser.parse_value(0)?;
    parser.skip_ws();
    if parser.pos != parser.bytes.len() { return Err("Trailing characters after JSON".to_string()); }
    Ok(value)
}

pub fn from_str<T: FromJson>(input: &str) -> Result<T, String> { T::from_json(parse(input)?) }
pub fn from_slice<T: FromJson>(input: &[u8]) -> Result<T, String> {
    let text = std::str::from_utf8(input).map_err(|_| "JSON is not valid UTF-8".to_string())?;
    from_str(text)
}

pub trait FromJson: Sized { fn from_json(value: Value) -> Result<Self, String>; }
impl FromJson for Value { fn from_json(value: Value) -> Result<Self, String> { Ok(value) } }
