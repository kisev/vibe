//! GGUF v3 metadata readers: the typed getters a family's `read_info` and
//! tokenizer are written against. Every reader bounds its reads through
//! libgguf, and a missing key is an error that names it.

use std::ffi::{CStr, CString};

use crate::{sys, Error, Result};

/// # Safety
///
/// `ctx` must be a live GGUF context.
pub unsafe fn key(ctx: *const sys::gguf_context, name: &'static str) -> Result<i64> {
    let c_name = CString::new(name).map_err(|_| Error::MissingMetadata(name))?;
    let id = sys::gguf_find_key(ctx, c_name.as_ptr());
    (id >= 0).then_some(id).ok_or(Error::MissingMetadata(name))
}

/// # Safety
///
/// `ctx` must be a live GGUF context.
pub unsafe fn optional_key(ctx: *const sys::gguf_context, name: &str) -> Option<i64> {
    let name = CString::new(name).ok()?;
    let id = sys::gguf_find_key(ctx, name.as_ptr());
    (id >= 0).then_some(id)
}

/// # Safety
///
/// `ctx` must be a live GGUF context.
pub unsafe fn string(ctx: *const sys::gguf_context, name: &'static str) -> Result<String> {
    let value = sys::gguf_get_val_str(ctx, key(ctx, name)?);
    if value.is_null() {
        return Err(Error::InvalidMetadata {
            key: name,
            message: "null string".into(),
        });
    }
    Ok(CStr::from_ptr(value).to_string_lossy().into_owned())
}

/// # Safety
///
/// `ctx` must be a live GGUF context.
pub unsafe fn optional_string(ctx: *const sys::gguf_context, name: &str) -> Option<String> {
    let value = sys::gguf_get_val_str(ctx, optional_key(ctx, name)?);
    (!value.is_null()).then(|| CStr::from_ptr(value).to_string_lossy().into_owned())
}

/// # Safety
///
/// `ctx` must be a live GGUF context.
pub unsafe fn strings(ctx: *const sys::gguf_context, name: &'static str) -> Result<Vec<String>> {
    let id = key(ctx, name)?;
    let count = sys::gguf_get_arr_n(ctx, id);
    (0..count)
        .map(|index| {
            let value = sys::gguf_get_arr_str(ctx, id, index);
            if value.is_null() {
                Err(Error::InvalidMetadata {
                    key: name,
                    message: format!("null string at {index}"),
                })
            } else {
                Ok(CStr::from_ptr(value).to_string_lossy().into_owned())
            }
        })
        .collect()
}

/// # Safety
///
/// `ctx` must be a live GGUF context.
pub unsafe fn u32(ctx: *const sys::gguf_context, name: &'static str) -> Result<u32> {
    Ok(sys::gguf_get_val_u32(ctx, key(ctx, name)?))
}

/// # Safety
///
/// `ctx` must be a live GGUF context.
pub unsafe fn optional_u32(ctx: *const sys::gguf_context, name: &str) -> Option<u32> {
    Some(sys::gguf_get_val_u32(ctx, optional_key(ctx, name)?))
}

/// # Safety
///
/// `ctx` must be a live GGUF context.
pub unsafe fn i32_array(ctx: *const sys::gguf_context, name: &'static str) -> Result<Vec<i32>> {
    let id = key(ctx, name)?;
    let count = sys::gguf_get_arr_n(ctx, id);
    let data = sys::gguf_get_arr_data(ctx, id).cast::<i32>();
    if data.is_null() {
        return Err(Error::InvalidMetadata {
            key: name,
            message: "null array".into(),
        });
    }
    Ok(std::slice::from_raw_parts(data, count).to_vec())
}

/// # Safety
///
/// `ctx` must be a live GGUF context.
pub unsafe fn boolean(ctx: *const sys::gguf_context, name: &'static str) -> Result<bool> {
    Ok(sys::gguf_get_val_bool(ctx, key(ctx, name)?))
}

/// # Safety
///
/// `ctx` must be a live GGUF context.
pub unsafe fn optional_bool(ctx: *const sys::gguf_context, name: &str) -> Option<bool> {
    Some(sys::gguf_get_val_bool(ctx, optional_key(ctx, name)?))
}

/// # Safety
///
/// `ctx` must be a live GGUF context carrying `name` as a u32.
pub unsafe fn u32_fallback(ctx: *const sys::gguf_context, name: &'static str) -> Result<u32> {
    optional_key(ctx, name)
        .map(|id| sys::gguf_get_val_u32(ctx, id))
        .ok_or(Error::MissingMetadata(name))
}
