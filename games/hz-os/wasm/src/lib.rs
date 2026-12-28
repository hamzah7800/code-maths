// HZ OS 0.1 computational WebAssembly module.
// This module performs ordinary user-space computation only. It has no syscalls, no network
// access and no kernel access. The browser UI lazily loads it in the WASM Lab and keeps
// identical JavaScript fallbacks for every function.

const ABI_VERSION: u32 = 1;
const FEATURE_SIMD: u32 = 2;
const FEATURE_ATOMICS: u32 = 4;

#[no_mangle]
pub extern "C" fn abi_version() -> u32 {
    ABI_VERSION
}

#[no_mangle]
pub extern "C" fn engine_features() -> u32 {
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
/// `ptr` must come from `alloc(cap)` and must not be used after this call.
#[no_mangle]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, cap: usize) {
    if ptr.is_null() {
        return;
    }
    let size = if cap == 0 { 1 } else { cap };
    let _ = Vec::from_raw_parts(ptr, 0, size);
}

/// Standard IEEE 802.3 CRC-32 (polynomial 0xEDB88320).
/// # Safety
/// `ptr` must be readable for `len` bytes in WASM linear memory.
#[no_mangle]
pub unsafe extern "C" fn crc32(ptr: *const u8, len: usize) -> u32 {
    let data = core::slice::from_raw_parts(ptr, len);
    let mut crc: u32 = 0xFFFF_FFFF;
    let mut i = 0usize;
    while i < data.len() {
        crc ^= data[i] as u32;
        let mut bit = 0;
        while bit < 8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
            bit += 1;
        }
        i += 1;
    }
    !crc
}

/// 32-bit FNV-1a hash.
/// # Safety
/// `ptr` must be readable for `len` bytes in WASM linear memory.
#[no_mangle]
pub unsafe extern "C" fn fnv1a32(ptr: *const u8, len: usize) -> u32 {
    let data = core::slice::from_raw_parts(ptr, len);
    let mut hash: u32 = 0x811C_9DC5;
    let mut i = 0usize;
    while i < data.len() {
        hash ^= data[i] as u32;
        hash = hash.wrapping_mul(0x0100_0193);
        i += 1;
    }
    hash
}

/// Wrapping byte sum.
/// # Safety
/// `ptr` must be readable for `len` bytes in WASM linear memory.
#[no_mangle]
pub unsafe extern "C" fn sum_bytes(ptr: *const u8, len: usize) -> u32 {
    let data = core::slice::from_raw_parts(ptr, len);
    let mut sum: u32 = 0;
    let mut i = 0usize;
    while i < data.len() {
        sum = sum.wrapping_add(data[i] as u32);
        i += 1;
    }
    sum
}
