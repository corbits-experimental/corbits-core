//! Function ABI 1, the library's side: JSON in and out through memory the
//! host owns, one fresh instance per call.

use std::cell::RefCell;

mod bump;

#[global_allocator]
static ALLOCATOR: bump::Bump = bump::Bump;

thread_local! {
    static PANIC: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

/// Room for the host to write a call's input. Never freed: the instance
/// ends with the call.
#[unsafe(no_mangle)]
extern "C" fn alloc(len: usize) -> *mut u8 {
    Vec::<u8>::with_capacity(len).leak().as_mut_ptr()
}

/// What the last panic said, for the host to read after the trap it caused.
/// Rust traps without a panic, and so without a word, when memory runs out.
#[unsafe(no_mangle)]
extern "C" fn trap_message() -> u64 {
    PANIC.with_borrow(|said| {
        pack(if said.is_empty() && bump::ran_out() {
            b"out of memory: the call needs more than the library's --max-memory"
        } else {
            said
        })
    })
}

fn pack(bytes: &[u8]) -> u64 {
    ((bytes.as_ptr() as u64) << 32) | bytes.len() as u64
}

/// One call: reads the input, runs `f` and writes the answer. `export!`
/// writes the call of it, so a function's author writes no `unsafe`.
///
/// # Safety
///
/// `at` must point to `len` initialized bytes that stay unchanged for the
/// call: the host's input, written where `alloc` said.
pub unsafe fn call(at: *const u8, len: usize, f: fn(&[u8]) -> Vec<u8>) -> u64 {
    std::panic::set_hook(Box::new(|info| {
        PANIC.set(info.to_string().into_bytes());
    }));
    // SAFETY: the caller's contract.
    let input = unsafe { std::slice::from_raw_parts(at, len) };
    pack(f(input).leak())
}
