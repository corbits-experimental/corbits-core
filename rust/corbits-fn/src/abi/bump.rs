//! An instance answers one call and is dropped, so nothing is ever freed:
//! memory is handed out in order from the end of the module's data. It
//! takes the memory the module starts with before growing it, so a call
//! that fits leaves that memory as it was for the host to zero and reuse;
//! the allocator Rust ships grows the memory on its first allocation.

use core::alloc::{GlobalAlloc, Layout};
use core::arch::wasm32::{memory_grow, memory_size};
use core::sync::atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed};

pub struct Bump;

static NEXT: AtomicUsize = AtomicUsize::new(0);
static RAN_OUT: AtomicBool = AtomicBool::new(false);
const PAGE: usize = 65536;

unsafe extern "C" {
    static __heap_base: u8;
}

fn reach(end: usize) -> bool {
    let have = memory_size(0) * PAGE;
    let reached = end <= have || memory_grow(0, (end - have).div_ceil(PAGE)) != usize::MAX;
    if !reached {
        RAN_OUT.store(true, Relaxed);
    }
    reached
}

/// Whether the call asked for more memory than the library may have.
pub fn ran_out() -> bool {
    RAN_OUT.load(Relaxed)
}

// SAFETY: a block is handed out once, aligned and past every other, and
// memory only ever grows. The module has one thread.
unsafe impl GlobalAlloc for Bump {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let mut next = NEXT.load(Relaxed);
        if next == 0 {
            next = &raw const __heap_base as usize;
        }
        let start = (next + layout.align() - 1) & !(layout.align() - 1);
        let end = start + layout.size();
        if !reach(end) {
            return core::ptr::null_mut();
        }
        NEXT.store(end, Relaxed);
        start as *mut u8
    }

    unsafe fn dealloc(&self, _at: *mut u8, _layout: Layout) {}

    unsafe fn realloc(&self, at: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        // The newest block grows where it is, as a string or a list being
        // built does.
        if at as usize + layout.size() == NEXT.load(Relaxed) {
            let end = at as usize + size;
            if !reach(end) {
                return core::ptr::null_mut();
            }
            NEXT.store(end, Relaxed);
            return at;
        }
        // SAFETY: the caller's contract: `size` is not 0 and, rounded up to
        // the alignment, no more than `isize::MAX`.
        let moved = unsafe { self.alloc(Layout::from_size_align_unchecked(size, layout.align())) };
        if !moved.is_null() {
            // SAFETY: `at` holds `layout.size()` bytes, and `moved` is a new
            // block of `size`.
            unsafe { core::ptr::copy_nonoverlapping(at, moved, layout.size().min(size)) };
        }
        moved
    }
}
