//! Sessions are owned by one Expo SharedObject and never cross the JS boundary.
use super::Session;
use std::ffi::{CStr, CString, c_char};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::ptr;

#[unsafe(no_mangle)]
pub extern "C" fn trainlcd_imu_new() -> *mut Session {
    Box::into_raw(Box::new(Session::default()))
}

// SAFETY: the caller serializes access and owns this session until free.
// Input is a borrowed, NUL-terminated UTF-8 JSON string. A null result
// signals a failed comparison and the caller must retire the session.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn trainlcd_imu_send(
    session: *mut Session,
    input: *const c_char,
) -> *mut c_char {
    if session.is_null() || input.is_null() {
        return ptr::null_mut();
    }
    catch_unwind(AssertUnwindSafe(|| {
        let event = unsafe { CStr::from_ptr(input) }.to_str().ok()?;
        let output = unsafe { &mut *session }.send(event).ok()?;
        Some(CString::new(output).ok()?.into_raw())
    }))
    .ok()
    .flatten()
    .unwrap_or(ptr::null_mut())
}

// SAFETY: output must be an outstanding return value of trainlcd_imu_send.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn trainlcd_imu_free_result(output: *mut c_char) {
    if !output.is_null() {
        drop(unsafe { CString::from_raw(output) })
    }
}

// SAFETY: release each pointer returned by trainlcd_imu_new exactly once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn trainlcd_imu_free(session: *mut Session) {
    if !session.is_null() {
        drop(unsafe { Box::from_raw(session) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn isolated_sessions_and_invalid_request() {
        unsafe {
            let a = trainlcd_imu_new();
            let b = trainlcd_imu_new();
            let input = c"{\"kind\":\"field\",\"timeMs\":0,\"magnitude\":45}";
            for (s, ok) in [(a, true), (a, false), (b, true)] {
                let value = trainlcd_imu_send(s, input.as_ptr());
                assert!(!value.is_null());
                assert_eq!(CStr::from_ptr(value).to_str().unwrap(), ok.to_string());
                trainlcd_imu_free_result(value);
            }
            assert!(trainlcd_imu_send(b, c"invalid".as_ptr()).is_null());
            trainlcd_imu_free(a);
            trainlcd_imu_free(b);
        }
    }
}
