//! GGUF v3 metadata readers: the typed getters a family's `read_info` and
//! tokenizer are written against. Every reader bounds its reads through
//! libgguf; a missing key is an error that names it, and so is a key of
//! another type — libgguf aborts the whole process on a typed read of the
//! wrong type, which a damaged or foreign file must never cause.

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

/// Checks that the key `id` holds GGUF type `expected`: libgguf aborts the
/// process on a typed read of another type.
///
/// # Safety
///
/// `ctx` must be a live GGUF context and `id` a key of it.
unsafe fn typed(ctx: *const sys::gguf_context, id: i64, expected: sys::gguf_type, name: &str) -> Result<i64> {
    let actual = sys::gguf_get_kv_type(ctx, id);
    if actual == expected {
        return Ok(id);
    }
    Err(Error::InvalidMetadata {
        key: "metadata type",
        message: format!("{name} holds {}, expected {}", type_name(actual), type_name(expected)),
    })
}

/// Checks that the array `id` holds elements of GGUF type `expected`.
///
/// # Safety
///
/// `ctx` must be a live GGUF context and `id` an array key of it.
unsafe fn array_of(ctx: *const sys::gguf_context, id: i64, expected: sys::gguf_type, name: &str) -> Result<i64> {
    let actual = sys::gguf_get_arr_type(ctx, id);
    if actual == expected {
        return Ok(id);
    }
    Err(Error::InvalidMetadata {
        key: "metadata type",
        message: format!(
            "{name} is an array of {}, expected an array of {}",
            type_name(actual),
            type_name(expected)
        ),
    })
}

fn type_name(value: sys::gguf_type) -> &'static str {
    match value {
        sys::gguf_type_GGUF_TYPE_UINT8 => "uint8",
        sys::gguf_type_GGUF_TYPE_INT8 => "int8",
        sys::gguf_type_GGUF_TYPE_UINT16 => "uint16",
        sys::gguf_type_GGUF_TYPE_INT16 => "int16",
        sys::gguf_type_GGUF_TYPE_UINT32 => "uint32",
        sys::gguf_type_GGUF_TYPE_INT32 => "int32",
        sys::gguf_type_GGUF_TYPE_FLOAT32 => "float32",
        sys::gguf_type_GGUF_TYPE_BOOL => "bool",
        sys::gguf_type_GGUF_TYPE_STRING => "string",
        sys::gguf_type_GGUF_TYPE_ARRAY => "array",
        sys::gguf_type_GGUF_TYPE_UINT64 => "uint64",
        sys::gguf_type_GGUF_TYPE_INT64 => "int64",
        sys::gguf_type_GGUF_TYPE_FLOAT64 => "float64",
        _ => "unknown",
    }
}

/// # Safety
///
/// `ctx` must be a live GGUF context.
pub unsafe fn string(ctx: *const sys::gguf_context, name: &'static str) -> Result<String> {
    let id = typed(ctx, key(ctx, name)?, sys::gguf_type_GGUF_TYPE_STRING, name)?;
    let value = sys::gguf_get_val_str(ctx, id);
    if value.is_null() {
        return Err(Error::InvalidMetadata {
            key: name,
            message: "null string".into(),
        });
    }
    Ok(CStr::from_ptr(value).to_string_lossy().into_owned())
}

/// A key of another type reads as absent.
///
/// # Safety
///
/// `ctx` must be a live GGUF context.
pub unsafe fn optional_string(ctx: *const sys::gguf_context, name: &str) -> Option<String> {
    let id = typed(ctx, optional_key(ctx, name)?, sys::gguf_type_GGUF_TYPE_STRING, name).ok()?;
    let value = sys::gguf_get_val_str(ctx, id);
    (!value.is_null()).then(|| CStr::from_ptr(value).to_string_lossy().into_owned())
}

/// # Safety
///
/// `ctx` must be a live GGUF context.
pub unsafe fn strings(ctx: *const sys::gguf_context, name: &'static str) -> Result<Vec<String>> {
    let id = typed(ctx, key(ctx, name)?, sys::gguf_type_GGUF_TYPE_ARRAY, name)?;
    let id = array_of(ctx, id, sys::gguf_type_GGUF_TYPE_STRING, name)?;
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
    let id = typed(ctx, key(ctx, name)?, sys::gguf_type_GGUF_TYPE_UINT32, name)?;
    Ok(sys::gguf_get_val_u32(ctx, id))
}

/// # Safety
///
/// `ctx` must be a live GGUF context.
pub unsafe fn f32(ctx: *const sys::gguf_context, name: &'static str) -> Result<f32> {
    let id = typed(ctx, key(ctx, name)?, sys::gguf_type_GGUF_TYPE_FLOAT32, name)?;
    Ok(sys::gguf_get_val_f32(ctx, id))
}

/// A key of another type reads as absent.
///
/// # Safety
///
/// `ctx` must be a live GGUF context.
pub unsafe fn optional_u32(ctx: *const sys::gguf_context, name: &str) -> Option<u32> {
    let id = typed(ctx, optional_key(ctx, name)?, sys::gguf_type_GGUF_TYPE_UINT32, name).ok()?;
    Some(sys::gguf_get_val_u32(ctx, id))
}

/// # Safety
///
/// `ctx` must be a live GGUF context.
pub unsafe fn i32_array(ctx: *const sys::gguf_context, name: &'static str) -> Result<Vec<i32>> {
    let id = typed(ctx, key(ctx, name)?, sys::gguf_type_GGUF_TYPE_ARRAY, name)?;
    let id = array_of(ctx, id, sys::gguf_type_GGUF_TYPE_INT32, name)?;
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
    let id = typed(ctx, key(ctx, name)?, sys::gguf_type_GGUF_TYPE_BOOL, name)?;
    Ok(sys::gguf_get_val_bool(ctx, id))
}

/// A key of another type reads as absent.
///
/// # Safety
///
/// `ctx` must be a live GGUF context.
pub unsafe fn optional_bool(ctx: *const sys::gguf_context, name: &str) -> Option<bool> {
    let id = typed(ctx, optional_key(ctx, name)?, sys::gguf_type_GGUF_TYPE_BOOL, name).ok()?;
    Some(sys::gguf_get_val_bool(ctx, id))
}

/// # Safety
///
/// `ctx` must be a live GGUF context carrying `name` as a u32.
pub unsafe fn u32_fallback(ctx: *const sys::gguf_context, name: &'static str) -> Result<u32> {
    let id = optional_key(ctx, name).ok_or(Error::MissingMetadata(name))?;
    let id = typed(ctx, id, sys::gguf_type_GGUF_TYPE_UINT32, name)?;
    Ok(sys::gguf_get_val_u32(ctx, id))
}

/// The GGUF's named tensors as `ctx` holds them. Iterating the context would
/// also yield the data blob `gguf_init_from_file` adds when it loads a file's
/// data, which duplicates every weight.
///
/// # Safety
///
/// `gguf` must be a live GGUF context whose tensors `ctx` holds.
pub unsafe fn tensor_list(gguf: *const sys::gguf_context, ctx: *mut sys::ggml_context) -> Vec<crate::ops::Tensor> {
    (0..sys::gguf_get_n_tensors(gguf))
        .map(|id| sys::ggml_get_tensor(ctx, sys::gguf_get_tensor_name(gguf, id)))
        .filter(|tensor| !tensor.is_null())
        .collect()
}

/// Checks a tensor's leading dimensions against what a graph expects: a
/// mismatch would otherwise reach `ggml_mul_mat`, which aborts the process.
///
/// # Safety
///
/// `tensor` must be a live tensor.
pub unsafe fn expect_shape(tensor: crate::ops::Tensor, expected: &[i64], name: &str) -> Result<()> {
    let ne = (*tensor).ne;
    let actual = &ne[..expected.len()];
    if actual != expected {
        return Err(Error::InvalidMetadata {
            key: "tensor shape",
            message: format!("{name}: shape {actual:?}, expected {expected:?} (re-export the model)"),
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An in-memory GGUF with a key of every shape the getters read.
    unsafe fn fixture() -> *mut sys::gguf_context {
        let ctx = sys::gguf_init_empty();
        sys::gguf_set_val_u32(ctx, c"general.version".as_ptr(), 3);
        sys::gguf_set_val_str(ctx, c"general.architecture".as_ptr(), c"test".as_ptr());
        sys::gguf_set_val_bool(ctx, c"flag".as_ptr(), true);
        sys::gguf_set_val_f32(ctx, c"ratio".as_ptr(), 0.5);
        let languages = [c"en".as_ptr(), c"ru".as_ptr()];
        sys::gguf_set_arr_str(ctx, c"languages".as_ptr(), languages.as_ptr() as *mut _, languages.len());
        let ids = [1i32, 2, 3];
        sys::gguf_set_arr_data(
            ctx,
            c"ids".as_ptr(),
            sys::gguf_type_GGUF_TYPE_INT32,
            ids.as_ptr().cast(),
            ids.len(),
        );
        ctx
    }

    /// libgguf aborts the process on a typed read of the wrong type: a getter
    /// that stopped checking would crash this test binary instead of failing it.
    #[test]
    fn typed_getters_refuse_a_key_of_another_type() {
        // SAFETY: the fixture is a live context for the duration of the test.
        unsafe {
            let ctx = fixture();
            let error = string(ctx, "general.version").unwrap_err();
            assert_eq!(
                error.to_string(),
                "invalid GGUF metadata metadata type: general.version holds uint32, expected string"
            );
            assert!(u32(ctx, "general.architecture").is_err());
            assert!(strings(ctx, "general.version").is_err());
            assert!(i32_array(ctx, "languages").is_err());
            assert!(strings(ctx, "ids").is_err());
            assert!(boolean(ctx, "general.version").is_err());
            assert!(f32(ctx, "general.version").is_err());
            assert!(u32_fallback(ctx, "general.architecture").is_err());

            assert_eq!(string(ctx, "general.architecture").unwrap(), "test");
            assert_eq!(u32(ctx, "general.version").unwrap(), 3);
            assert!(boolean(ctx, "flag").unwrap());
            assert_eq!(f32(ctx, "ratio").unwrap(), 0.5);
            assert_eq!(strings(ctx, "languages").unwrap(), ["en", "ru"]);
            assert_eq!(i32_array(ctx, "ids").unwrap(), [1, 2, 3]);

            // An optional reader treats a key of another type as absent.
            assert_eq!(optional_u32(ctx, "general.architecture"), None);
            assert_eq!(optional_string(ctx, "general.version"), None);
            assert_eq!(optional_bool(ctx, "missing"), None);
            assert_eq!(optional_string(ctx, "languages"), None);
            sys::gguf_free(ctx);
        }
    }
}
