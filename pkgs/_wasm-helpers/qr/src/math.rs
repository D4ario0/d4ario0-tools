//! The parts of JavaScript's `Math` the reader needs, with the results V8 gives, bit for bit.

unsafe extern "C" {
    // From compiler_builtins, one WebAssembly instruction each. `core` has no stable name for them.
    #[link_name = "sqrt"]
    safe fn c_sqrt(x: f64) -> f64;
    #[link_name = "ceil"]
    safe fn c_ceil(x: f64) -> f64;
}

pub fn sqrt(x: f64) -> f64 {
    c_sqrt(x)
}

pub fn ceil(x: f64) -> f64 {
    c_ceil(x)
}

/// `Math.round`: halves go up, also below zero. Not inlined, which saves 400 bytes.
#[inline(never)]
pub fn round(x: f64) -> i32 {
    let up = ceil(x);
    (if up - 0.5 > x { up - 1.0 } else { up }) as i32
}

/// `Math.hypot`: scaled by the larger side, with a Kahan sum.
pub fn hypot(a: f64, b: f64) -> f64 {
    let (a, b) = (a.abs(), b.abs());
    let max = if a > b { a } else { b };
    if max == 0.0 {
        return 0.0;
    }
    let (mut sum, mut lost) = (0.0, 0.0);
    for side in [a, b] {
        let n = side / max;
        let term = n * n - lost;
        let next = sum + term;
        lost = (next - sum) - term;
        sum = next;
    }
    sqrt(sum) * max
}

/// `Math.cbrt` for positive normal numbers, from FreeBSD's `s_cbrt.c`:
/// Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved. Developed at SunPro, a Sun
/// Microsystems, Inc. business. Permission to use, copy, modify, and distribute this software is
/// freely granted, provided that this notice is preserved. Optimized by Bruce D. Evans.
pub fn cbrt(x: f64) -> f64 {
    let high = (x.to_bits() >> 32) as u32;
    let t = f64::from_bits(((high / 3 + 715_094_163) as u64) << 32);
    let r = (t * t) * (t / x);
    let t = t
        * ((1.87595182427177009643 + r * (-1.88497979543377169875 + r * 1.621429720105354466140))
            + ((r * r) * r) * (-0.758397934778766047437 + r * 0.145996192886612446982));
    // Round to 23 bits, so that the square below is exact.
    let t = f64::from_bits((t.to_bits() + 0x8000_0000) & 0xffff_ffff_c000_0000);
    let s = t * t;
    let r = x / s;
    let r = (r - t) / (t + t + r);
    t + t * r
}
