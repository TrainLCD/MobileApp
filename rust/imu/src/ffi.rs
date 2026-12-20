//! Each Expo or Nitro object owns its session. Raw pointers never cross into JS.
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

// SAFETY: the session is exclusively borrowed, as in trainlcd_imu_send.
// op is NUL-terminated. The optional UTF-8 text and the aligned doubles
// remain valid for this call only. Rust owns any state retained afterwards.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn trainlcd_imu_update(
    session: *mut Session,
    op: *const c_char,
    text: *const c_char,
    text_length: usize,
    fields: *const f64,
    count: usize,
) -> *mut c_char {
    if session.is_null()
        || op.is_null()
        || fields.is_null()
        || count > isize::MAX as usize / size_of::<f64>()
        || text_length > isize::MAX as usize
        || (text.is_null() && text_length != 0)
    {
        return ptr::null_mut();
    }
    catch_unwind(AssertUnwindSafe(|| {
        let op = unsafe { CStr::from_ptr(op) }.to_str().ok()?;
        let text = if text.is_null() {
            None
        } else {
            let bytes = unsafe { std::slice::from_raw_parts(text.cast(), text_length) };
            Some(std::str::from_utf8(bytes).ok()?)
        };
        let fields = unsafe { std::slice::from_raw_parts(fields, count) };
        let session = unsafe { &mut *session };
        let output = crate::guidance::update::send(&mut session.guidance, op, text, fields).ok()?;
        Some(CString::new(output).ok()?.into_raw())
    }))
    .ok()
    .flatten()
    .unwrap_or(ptr::null_mut())
}

// SAFETY: output must be an outstanding result of trainlcd_imu_send or trainlcd_imu_update.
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

    #[test]
    fn scalar_updates_share_one_session_with_json_and_reject_incomplete_input() {
        unsafe {
            let session = trainlcd_imu_new();
            let update = |op: &CStr, text: Option<&str>, values: &[f64]| {
                let output = trainlcd_imu_update(
                    session,
                    op.as_ptr(),
                    text.map_or(ptr::null(), |s| s.as_ptr().cast()),
                    text.map_or(0, str::len),
                    values.as_ptr(),
                    values.len(),
                );
                if output.is_null() {
                    return None;
                }
                let result: serde_json::Value =
                    serde_json::from_slice(CStr::from_ptr(output).to_bytes()).unwrap();
                trainlcd_imu_free_result(output);
                Some(result)
            };
            // A bound with an unknown slot and the same ID as the origin.
            let route = [0., 100., 0., 1., 10., f64::NAN, 1., 4., 1., 10., 0., 1.];
            assert!(update(c"route", Some("INBOUND"), &route[..11]).is_none());
            assert!(update(c"route", Some("INBOUND\0extra"), &route).is_none());
            let initial = update(c"route", Some("INBOUND"), &route).unwrap();
            assert_eq!(
                initial["changes"]["route"]["bound"],
                serde_json::json!({"id":10,"index":null})
            );
            assert_eq!(initial["changes"]["position"]["index"], 0);

            let manual = [1., 120., 1., 119.5, 10., 2., 1.];
            for (index, invalid) in [(2, 0.), (4, 10.5), (5, -1.), (6, 2.), (1, f64::INFINITY)] {
                let mut values = manual;
                values[index] = invalid;
                assert!(update(c"manual", None, &values).is_none());
            }
            assert!(update(c"end", None, &[1., 110., 1., 0.]).is_none());
            let corrected = update(c"manual", None, &manual).unwrap();
            assert_eq!(corrected["changes"]["epoch"], 2);
            assert_eq!(corrected["changes"]["manualAt"], 119.5);
            assert_eq!(corrected["changes"]["position"]["index"], 2);
            let late = trainlcd_imu_send(session, cr#"["guidance",[1,130,["end",null]]]"#.as_ptr());
            assert!(!late.is_null());
            let result: serde_json::Value =
                serde_json::from_slice(CStr::from_ptr(late).to_bytes()).unwrap();
            trainlcd_imu_free_result(late);
            assert_eq!(result["reason"], "stale");
            assert_eq!(result["state"]["position"]["index"], 2);
            trainlcd_imu_free(session);
        }
    }
}
