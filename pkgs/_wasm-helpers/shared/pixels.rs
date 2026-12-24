//! Pixel intake shared by the barcode readers: RGB or RGBA in, one byte of luma per pixel out.
//!
//! The host calls `begin` with the size, then writes the pixels through the fixed buffer at
//! `chunk()`, calling `push` after each piece. Only luma is kept, so memory grows by the pixel
//! count instead of four times that. Everything lives above `__heap_base`; there is no allocator.
//! The including crate says how many more bytes it needs through `crate::scratch_size`.

use core::arch::wasm32::{memory_grow, memory_size};
use core::ptr::{addr_of, addr_of_mut};

pub const MAX_SIDE: usize = 4096;
/// Whole pixels in both formats, and whole 8-byte words. `src/_internal/reader.ts` has the same number.
const CHUNK: usize = 49_152;
const PAGE: usize = 65_536;

/// Words, so that it is aligned for reading two pixels at a time.
static mut INPUT: [u64; CHUNK / 8] = [0; CHUNK / 8];
static mut WIDTH: usize = 0;
static mut HEIGHT: usize = 0;
static mut STEP: usize = 0;
/// Pixels received so far.
static mut FILLED: usize = 0;

unsafe extern "C" {
    static __heap_base: u8;
}

fn arena() -> *mut u8 {
    (addr_of!(__heap_base) as usize).next_multiple_of(16) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn chunk() -> *mut u8 {
    addr_of_mut!(INPUT).cast()
}

/// Start an image of `step` (3 or 4) bytes per pixel. Returns 1, or 0 if the size is out of range
/// or memory cannot grow to hold it.
#[unsafe(no_mangle)]
pub extern "C" fn begin(width: usize, height: usize, step: usize) -> i32 {
    // SAFETY: wasm runs one call at a time, so nothing else touches the statics.
    unsafe {
        WIDTH = 0;
        HEIGHT = 0;
        FILLED = 0;
        if !(1..=MAX_SIDE).contains(&width) || !(1..=MAX_SIDE).contains(&height) || !(3..=4).contains(&step) {
            return 0;
        }
        let luma = (width * height).next_multiple_of(16);
        let end = arena() as usize + luma + crate::scratch_size(width, height);
        let pages = end.div_ceil(PAGE);
        let have = memory_size(0);
        if pages > have && memory_grow(0, pages - have) == usize::MAX {
            return 0;
        }
        WIDTH = width;
        HEIGHT = height;
        STEP = step;
    }
    1
}

/// Take `len` bytes from the chunk buffer. Returns 1, or 0 if they are not whole pixels or go past
/// the end of the image.
#[unsafe(no_mangle)]
pub extern "C" fn push(len: usize) -> i32 {
    // SAFETY: the bounds checks below keep reads inside INPUT and writes inside the luma plane that
    // `begin` reserved.
    unsafe {
        let step = STEP.max(1);
        let count = len / step;
        if len > CHUNK || len % step != 0 || count > WIDTH * HEIGHT - FILLED {
            return 0;
        }
        let mut src = addr_of!(INPUT).cast::<u8>();
        let mut dst = arena().add(FILLED);
        let end = dst.add(count);
        if step == 4 {
            // Two pixels per 8-byte word: (r + 2g + b) >> 2 in two 32-bit lanes. Alpha is ignored.
            const LOW: u64 = 0x0000_00ff_0000_00ff;
            while dst.add(8) <= end {
                let mut word = 0u64;
                for i in 0..4 {
                    let p = src.add(8 * i).cast::<u64>().read();
                    let sum = (p & LOW) + ((p >> 7) & (LOW << 1)) + ((p >> 16) & LOW);
                    let pair = (sum >> 2) & LOW;
                    word |= ((pair | (pair >> 24)) & 0xffff) << (16 * i);
                }
                dst.cast::<u64>().write_unaligned(word);
                src = src.add(32);
                dst = dst.add(8);
            }
        }
        while dst < end {
            let (r, g, b) = (*src as u32, *src.add(1) as u32, *src.add(2) as u32);
            *dst = ((r + 2 * g + b) >> 2) as u8;
            src = src.add(step);
            dst = dst.add(1);
        }
        FILLED += count;
    }
    1
}

/// The luma plane with its size, once every pixel has arrived.
pub fn image() -> Option<(&'static [u8], usize, usize)> {
    // SAFETY: `begin` reserved WIDTH * HEIGHT bytes at the arena and `push` wrote all of them.
    unsafe {
        let len = WIDTH * HEIGHT;
        (len > 0 && FILLED == len).then(|| (core::slice::from_raw_parts(arena(), len), WIDTH, HEIGHT))
    }
}

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}
