//! A Corbits Core function in Rust: a pure function from a typed input to a
//! typed answer, which a workflow holds wherever it takes code (a compute
//! step, a loop's `while` or `carry`, a receive's `where`, a director's
//! `decide`). Write the function and name it in `export!`:
//!
//! ```ignore
//! fn route(claim: Claim) -> Result<Route, String> { ... }
//! corbits_fn::export!(route);
//! ```
//!
//! This crate is function ABI 1: JSON in and out through
//! memory the host owns, one fresh instance per call. Several arguments
//! arrive as a JSON list, so a function of two takes a tuple. A panic ends
//! the call and its message is what the host reports.

mod bump;
pub mod director;

#[global_allocator]
static ALLOCATOR: bump::Bump = bump::Bump;

use serde::{de::DeserializeOwned, Serialize};
use std::cell::RefCell;
use std::fmt::Display;

#[doc(hidden)]
pub use serde_json;

thread_local! {
    static PANIC: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

/// Room for the host to write a call's input. Never freed: the instance
/// ends with the call.
#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let mut buffer = Vec::<u8>::with_capacity(len);
    let at = buffer.as_mut_ptr();
    std::mem::forget(buffer);
    at
}

/// What the last panic said, for the host to read after the trap it caused.
#[no_mangle]
pub extern "C" fn trap_message() -> u64 {
    PANIC.with(|said| pack(&said.borrow()))
}

fn pack(bytes: &[u8]) -> u64 {
    ((bytes.as_ptr() as u64) << 32) | bytes.len() as u64
}

fn leak(bytes: Vec<u8>) -> u64 {
    let packed = pack(&bytes);
    std::mem::forget(bytes);
    packed
}

/// One call: read the input, run `f`, write `{"ok": value}` or
/// `{"error": message}`. `export!` writes the call of it, so a function's
/// author writes no `unsafe`.
///
/// # Safety
///
/// `at` must point to `len` initialized bytes that stay unchanged for the
/// call: the host's input, written where `alloc` said.
#[doc(hidden)]
pub unsafe fn call<I, O, E>(at: *const u8, len: usize, f: fn(I) -> Result<O, E>) -> u64
where
    I: DeserializeOwned,
    O: Serialize,
    E: Display,
{
    std::panic::set_hook(Box::new(|info| {
        PANIC.with(|said| *said.borrow_mut() = info.to_string().into_bytes());
    }));
    // SAFETY: the caller's contract.
    let input = unsafe { std::slice::from_raw_parts(at, len) };
    let answer = match serde_json::from_slice::<I>(input) {
        Err(why) => Answer::Error(format!("input: {why}")),
        Ok(input) => match f(input) {
            Ok(value) => Answer::Ok(value),
            Err(why) => Answer::Error(why.to_string()),
        },
    };
    let text = serde_json::to_vec(&answer).unwrap_or_else(|why| {
        serde_json::to_vec(&Answer::<()>::Error(format!("output: {why}"))).unwrap()
    });
    leak(text)
}

// `{"ok": value}` or `{"error": message}`, the value serialized as it is so
// a struct keeps the order of its fields.
#[derive(Serialize)]
enum Answer<O> {
    #[serde(rename = "ok")]
    Ok(O),
    #[serde(rename = "error")]
    Error(String),
}

/// Export each function under its own name, as ABI 1 calls it.
#[macro_export]
macro_rules! export {
    ($($name:ident),+ $(,)?) => {
        $(
            const _: () = {
                #[export_name = stringify!($name)]
                extern "C" fn export(at: *const u8, len: usize) -> u64 {
                    // SAFETY: function ABI 1: the host wrote the input's
                    // `len` bytes at `at`, which `alloc` gave it.
                    unsafe { $crate::call(at, len, $name) }
                }
            };
        )+
    };
}
