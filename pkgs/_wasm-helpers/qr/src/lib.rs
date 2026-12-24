/*!
 * Copyright (c) 2023 Paul Miller (paulmillr.com)
 * SPDX-License-Identifier: MIT OR Apache-2.0
 *
 * Ported from https://github.com/paulmillr/qr at 0ba1015452f42f9640c70c9fc171940b07902f6b
 * (MIT OR Apache-2.0; MIT chosen). Contains code derived from ZXing (Apache-2.0).
 */
//! QR code reader for @d4ario0/barcode, a port of the TypeScript decoder of paulmillr/qr. Every f64
//! expression keeps the operand order of the TypeScript, so both take the same decisions on the
//! same image. The recorded results for 536 photos depend on that.
//!
//! `read` makes the mandatory attempts. If they fail, each `retry` makes one more, so that the host
//! can keep the clock and the retry budget.

#![no_std]

mod detect;
mod geometry;
mod math;
mod payload;
#[path = "../../shared/pixels.rs"]
mod pixels;
mod scan;
mod symbol;

use core::ptr::{addr_of, addr_of_mut};
pub use detect::scratch_size;

static mut SCANNER: scan::Scanner = scan::Scanner::NEW;

/// The segments of the last text read: for each one the ECI number of its character set (one
/// byte), its length (two bytes, little-endian) and its bytes.
#[unsafe(no_mangle)]
pub extern "C" fn output() -> *const u8 {
    // SAFETY: takes the address only.
    unsafe { addr_of!(SCANNER.symbol.out) }.cast()
}

/// Look for a code in the image. Bit `n` of `charsets` says that the host can decode ECI `n`.
/// Returns the length at `output()`, -1 if there is nothing left to try, or -2 if `retry` may help.
#[unsafe(no_mangle)]
pub extern "C" fn read(charsets: u32) -> i32 {
    // SAFETY: wasm runs one call at a time and nothing else holds a reference to SCANNER.
    let scanner = unsafe { &mut *addr_of_mut!(SCANNER) };
    scanner.symbol.charsets = charsets;
    scanner.start()
}

/// Make one more attempt on the image given to `read`. Returns the same as `read`.
#[unsafe(no_mangle)]
pub extern "C" fn retry() -> i32 {
    // SAFETY: as in `read`.
    unsafe { &mut *addr_of_mut!(SCANNER) }.retry()
}
