//! SHA-1 and SHA-256 compression functions (FIPS 180-4) and a minimal Merkle-Damgård driver.
//! Rolled rounds keep the module small; the KDF's inner loop calls `compress` directly.

/// One hash algorithm: its compression function, initial state and digest size.
pub struct Alg {
    pub compress: fn(&mut [u32; 8], &[u8; 64]),
    pub init: [u32; 8],
    /// Digest size in bytes: 20 or 32.
    pub len: usize,
}

pub static SHA1: Alg = Alg {
    compress: sha1,
    init: [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0, 0, 0, 0],
    len: 20,
};

pub static SHA256: Alg = Alg {
    compress: sha256,
    init: [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19],
    len: 32,
};

/// Big-endian word `t` (0..16) of a block.
fn word(block: &[u8; 64], t: usize) -> u32 {
    debug_assert!(t < 16);
    // SAFETY: t < 16, so 4t + 3 < 64.
    unsafe { u32::from_be_bytes([*block.get_unchecked(4 * t), *block.get_unchecked(4 * t + 1), *block.get_unchecked(4 * t + 2), *block.get_unchecked(4 * t + 3)]) }
}

fn sha1(h: &mut [u32; 8], block: &[u8; 64]) {
    let mut w = [0u32; 80];
    let [mut a, mut b, mut c, mut d, mut e, ..] = *h;
    for t in 0..80 {
        w[t] = if t < 16 { word(block, t) } else { (w[t - 3] ^ w[t - 8] ^ w[t - 14] ^ w[t - 16]).rotate_left(1) };
        let (f, k) = match t / 20 {
            0 => ((b & c) | (!b & d), 0x5a827999),
            1 => (b ^ c ^ d, 0x6ed9eba1),
            2 => ((b & c) | (b & d) | (c & d), 0x8f1bbcdc),
            _ => (b ^ c ^ d, 0xca62c1d6),
        };
        let temp = a.rotate_left(5).wrapping_add(f).wrapping_add(e).wrapping_add(k).wrapping_add(w[t]);
        (e, d, c, b, a) = (d, c, b.rotate_left(30), a, temp);
    }
    for (x, y) in h.iter_mut().zip([a, b, c, d, e]) {
        *x = x.wrapping_add(y);
    }
}

const K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

fn sha256(h: &mut [u32; 8], block: &[u8; 64]) {
    let mut w = [0u32; 64];
    let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = *h;
    for t in 0..64 {
        w[t] = if t < 16 {
            word(block, t)
        } else {
            let s0 = w[t - 15].rotate_right(7) ^ w[t - 15].rotate_right(18) ^ (w[t - 15] >> 3);
            let s1 = w[t - 2].rotate_right(17) ^ w[t - 2].rotate_right(19) ^ (w[t - 2] >> 10);
            w[t - 16].wrapping_add(s0).wrapping_add(w[t - 7]).wrapping_add(s1)
        };
        let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
        let t1 = hh.wrapping_add(s1).wrapping_add((e & f) ^ (!e & g)).wrapping_add(K[t]).wrapping_add(w[t]);
        let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
        let t2 = s0.wrapping_add((a & b) ^ (a & c) ^ (b & c));
        (hh, g, f, e, d, c, b, a) = (g, f, e, d.wrapping_add(t1), c, b, a, t1.wrapping_add(t2));
    }
    for (x, y) in h.iter_mut().zip([a, b, c, d, e, f, g, hh]) {
        *x = x.wrapping_add(y);
    }
}

/// The digest bytes of `state`, big-endian, into the first `alg.len` bytes of `out`.
pub fn digest(alg: &Alg, state: &[u32; 8], out: &mut [u8; 64]) {
    for (i, byte) in out.iter_mut().enumerate().take(alg.len) {
        *byte = (state[(i / 4) & 7] >> (24 - 8 * (i % 4))) as u8;
    }
}

/// Hash `parts` as one message, leaving the result in `state`.
pub fn hash(alg: &Alg, parts: &[&[u8]], state: &mut [u32; 8]) {
    *state = alg.init;
    let mut block = [0u8; 64];
    let mut fill = 0;
    let mut total: u64 = 0;
    for part in parts {
        for &byte in *part {
            block[fill & 63] = byte;
            fill += 1;
            if fill == 64 {
                (alg.compress)(state, &block);
                fill = 0;
            }
        }
        total += part.len() as u64;
    }
    // fill < 64 here: the byte loop resets it at 64.
    block[fill & 63] = 0x80;
    for byte in block.iter_mut().skip(fill + 1) {
        *byte = 0;
    }
    if fill >= 56 {
        (alg.compress)(state, &block);
        block = [0; 64];
    }
    for (k, byte) in (total * 8).to_be_bytes().into_iter().enumerate() {
        block[56 + (k & 7)] = byte;
    }
    (alg.compress)(state, &block);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex_digest(alg: &Alg, parts: &[&[u8]]) -> String {
        let mut state = [0; 8];
        hash(alg, parts, &mut state);
        let mut out = [0u8; 64];
        digest(alg, &state, &mut out);
        out[..alg.len].iter().map(|x| format!("{x:02x}")).collect()
    }

    /// FIPS 180 examples, plus lengths around the 55/56/64-byte padding boundaries.
    #[test]
    fn known_answers() {
        assert_eq!(hex_digest(&SHA1, &[b"abc"]), "a9993e364706816aba3e25717850c26c9cd0d89d");
        assert_eq!(hex_digest(&SHA256, &[b"abc"]), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        assert_eq!(hex_digest(&SHA1, &[b""]), "da39a3ee5e6b4b0d3255bfef95601890afd80709");
        let two_blocks: &[u8] = b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq";
        assert_eq!(hex_digest(&SHA256, &[two_blocks]), "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
        assert_eq!(hex_digest(&SHA1, &[two_blocks]), "84983e441c3bd26ebaae4aa1f95129e5e54670f1");
    }

    #[test]
    fn parts_and_padding_boundaries() {
        let message: Vec<u8> = (0..200u8).collect();
        for len in [0, 1, 55, 56, 63, 64, 65, 119, 120, 200] {
            for split in [0, len / 2, len] {
                let (a, b) = message[..len].split_at(split);
                assert_eq!(hex_digest(&SHA256, &[a, b]), hex_digest(&SHA256, &[&message[..len]]));
                assert_eq!(hex_digest(&SHA1, &[a, b]), hex_digest(&SHA1, &[&message[..len]]));
            }
        }
        // Against an independent count: SHA-256 of 1,000 'a's.
        assert_eq!(hex_digest(&SHA256, &[&[b'a'; 1000]]), "41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3");
    }
}
