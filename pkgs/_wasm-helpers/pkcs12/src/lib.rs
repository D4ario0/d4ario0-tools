//! RFC 7292 appendix B.2, the PKCS#12 password key derivation, for @d4ario0/pki.
//!
//! Only this step lives in WebAssembly: PBKDF2 and the ciphers are native through Web Crypto or
//! `node:crypto`, but nothing native implements this KDF, and its hash loop is where TypeScript
//! loses the most. No allocator and no imports: inputs, the working block and the output are
//! fixed static buffers sized to pki's limits.
//!
//! The host writes the password (UTF-16BE with its NUL terminator, or nothing for a null
//! password) followed by the salt at `input()`, then calls `kdf`. The derived bytes are at
//! `output()`; call `clear()` afterwards to zero every buffer.

#![cfg_attr(target_arch = "wasm32", no_std)]

mod sha;

use sha::{Alg, SHA1, SHA256};

/// Block size of SHA-1 and SHA-256 (`v` in the RFC).
const V: usize = 64;
/// 65,536 UTF-16 code units plus the terminator, two bytes each.
const MAX_PASSWORD: usize = 2 * (65_536 + 1);
const MAX_SALT: usize = 65_536;
const MAX_OUTPUT: usize = 64;
const MAX_ITERATIONS: u32 = 2_000_000;

const fn padded(n: usize) -> usize {
    n.div_ceil(V) * V
}

static mut INPUT: [u8; MAX_PASSWORD + MAX_SALT] = [0; MAX_PASSWORD + MAX_SALT];
static mut BLOCK: [u8; padded(MAX_SALT) + padded(MAX_PASSWORD)] = [0; padded(MAX_SALT) + padded(MAX_PASSWORD)];
static mut OUTPUT: [u8; MAX_OUTPUT] = [0; MAX_OUTPUT];

#[unsafe(no_mangle)]
pub extern "C" fn input() -> *mut u8 {
    core::ptr::addr_of_mut!(INPUT).cast()
}

#[unsafe(no_mangle)]
pub extern "C" fn output() -> *const u8 {
    core::ptr::addr_of!(OUTPUT).cast()
}

/// Zero every buffer.
#[unsafe(no_mangle)]
pub extern "C" fn clear() {
    unsafe {
        (*core::ptr::addr_of_mut!(INPUT)).fill(0);
        (*core::ptr::addr_of_mut!(BLOCK)).fill(0);
        (*core::ptr::addr_of_mut!(OUTPUT)).fill(0);
    }
}

/// Derive `n` bytes with SHA-1 (`hash` 1) or SHA-256 (`hash` 2). `id` is 1 for keys, 2 for IVs
/// and 3 for MAC keys. Returns `n`, or -1 for invalid arguments.
#[unsafe(no_mangle)]
pub extern "C" fn kdf(hash: u32, password_len: usize, salt_len: usize, id: u32, iterations: u32, n: usize) -> i32 {
    let alg = match hash {
        1 => &SHA1,
        2 => &SHA256,
        _ => return -1,
    };
    if password_len > MAX_PASSWORD || salt_len > MAX_SALT || !(1..=3).contains(&id)
        || !(1..=MAX_ITERATIONS).contains(&iterations) || !(1..=MAX_OUTPUT).contains(&n)
    {
        return -1;
    }
    // SAFETY: the lengths are within the static buffers' sizes, checked above, and wasm runs one
    // call at a time.
    unsafe {
        let input = core::ptr::addr_of!(INPUT).cast::<u8>();
        let password = core::slice::from_raw_parts(input, password_len);
        let salt = core::slice::from_raw_parts(input.add(password_len), salt_len);
        let block = core::slice::from_raw_parts_mut(core::ptr::addr_of_mut!(BLOCK).cast::<u8>(), padded(salt_len) + padded(password_len));
        let out = core::slice::from_raw_parts_mut(core::ptr::addr_of_mut!(OUTPUT).cast::<u8>(), n);
        derive(alg, password, salt, id as u8, iterations, block, out);
    }
    n as i32
}

/// The derivation on caller-provided memory, for native tests. `block` must hold
/// `padded(salt) + padded(password)` bytes and `out` at most 64.
#[cfg(test)]
pub fn derive_into(hash: u32, password: &[u8], salt: &[u8], id: u8, iterations: u32, block: &mut [u8], out: &mut [u8]) -> bool {
    let alg = match hash {
        1 => &SHA1,
        2 => &SHA256,
        _ => return false,
    };
    derive(alg, password, salt, id, iterations, block, out);
    true
}

/// Repeat `source` across `target`; an empty source leaves it untouched (the RFC's empty S or P).
fn repeat(target: &mut [u8], source: &[u8]) {
    let mut k = 0;
    for byte in target {
        // SAFETY: k < source.len() whenever source is non-empty; the loop body runs only then.
        if source.is_empty() {
            return;
        }
        *byte = unsafe { *source.get_unchecked(k) };
        k += 1;
        if k == source.len() {
            k = 0;
        }
    }
}

/// `block` holds exactly `padded(salt) + padded(password)` bytes; `out` holds 1 to 64.
fn derive(alg: &Alg, password: &[u8], salt: &[u8], id: u8, iterations: u32, block: &mut [u8], out: &mut [u8]) {
    debug_assert!(block.len() == padded(salt.len()) + padded(password.len()) && out.len() <= MAX_OUTPUT);
    // I = S || P, each repeated to a whole number of v-byte blocks.
    let (s_part, p_part) = block.split_at_mut(padded(salt.len()).min(block.len()));
    repeat(s_part, salt);
    repeat(p_part, password);
    let i = block;
    let mut state = [0u32; 8];
    // Hashing a digest always fits one padded block whose padding and length never change, so
    // each further iteration is one compression with the previous digest written in front.
    let mut single = [0u8; 64];
    single[alg.len & 63] = 0x80;
    single[63] = (alg.len * 8) as u8;
    single[62] = ((alg.len * 8) >> 8) as u8;
    let mut done = 0;
    loop {
        sha::hash(alg, &[&[id; V], &*i], &mut state);
        for _ in 1..iterations {
            sha::digest(alg, &state, &mut single);
            state = alg.init;
            (alg.compress)(&mut state, &single);
        }
        let mut a = [0u8; 64];
        sha::digest(alg, &state, &mut a);
        for &byte in a.iter().take(alg.len) {
            if done == out.len() {
                return;
            }
            // SAFETY: done < out.len(), checked just above.
            unsafe { *out.get_unchecked_mut(done) = byte };
            done += 1;
        }
        if done == out.len() {
            return;
        }
        // I_j = (I_j + B + 1) mod 2^(8v), where B is A repeated to v bytes.
        for chunk in i.chunks_mut(V) {
            let mut carry = 1u16;
            for (k, x) in chunk.iter_mut().enumerate().rev() {
                // alg.len is 20 or 32, so the index is below 32.
                let sum = u16::from(*x) + u16::from(a[(k % alg.len.max(1)) & 63]) + carry;
                *x = sum as u8;
                carry = sum >> 8;
            }
        }
    }
}

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bmp(password: &str) -> Vec<u8> {
        password.encode_utf16().chain([0]).flat_map(u16::to_be_bytes).collect()
    }

    fn run(hash: u32, password: &[u8], salt: &[u8], id: u8, iterations: u32, n: usize) -> String {
        let mut block = vec![0; padded(salt.len()) + padded(password.len())];
        let mut out = vec![0; n];
        assert!(derive_into(hash, password, salt, id, iterations, &mut block, &mut out));
        out.iter().map(|b| format!("{b:02x}")).collect()
    }

    /// OpenSSL's PKCS12_key_gen_uni for "smeg", salt 0A58CF64530D823F, 1 iteration.
    #[test]
    fn sha1_known_answers() {
        let salt = [0x0a, 0x58, 0xcf, 0x64, 0x53, 0x0d, 0x82, 0x3f];
        assert_eq!(run(1, &bmp("smeg"), &salt, 1, 1, 24), "8aaae6297b6cb04642ab5b077851284eb7128f1a2a7fbca3");
        assert_eq!(run(1, &bmp("smeg"), &salt, 2, 1, 8), "79993dfe048d3b76");
    }

    /// OpenSSL PKCS12KDF, hexpass 007000e4007300730000 ("päss"), id 3, 5 iterations, 48 bytes:
    /// more than one SHA-256 block, so the I_j update runs.
    #[test]
    fn sha256_multiple_blocks() {
        assert_eq!(
            run(2, &bmp("päss"), &[1, 2, 3, 4], 3, 5, 48),
            "305bafa7e49cb9f5cfaf6c6d291c83793e70ca238c17f56bbd678408d94eaa71a38c8b34b0561a5c0b2b51734b3be182"
        );
    }

    #[test]
    fn rejects_invalid_arguments() {
        assert_eq!(kdf(1, 0, 0, 0, 1, 8), -1);
        assert_eq!(kdf(1, 0, 0, 1, 0, 8), -1);
        assert_eq!(kdf(1, 0, 0, 1, 1, 65), -1);
        assert_eq!(kdf(3, 0, 0, 1, 1, 8), -1);
        assert_eq!(kdf(1, MAX_PASSWORD + 1, 0, 1, 1, 8), -1);
    }
}
