/** In-place 8-byte block transform. All state belongs to a single CBC operation. */
export interface Block64 {
  transform(data: DataView, offset: number, decrypt: boolean): void;
  destroy(): void;
}

export function encrypt64(make: () => Block64, iv: Uint8Array, input: Uint8Array) {
  const padding = 8 - input.length % 8;
  const out = new Uint8Array(input.length + padding);
  const view = new DataView(out.buffer);
  const block = make();
  try {
    for (let at = 0; at < out.length; at += 8) {
      for (let i = 0; i < 8; i++) {
        const previous = at === 0 ? iv[i] : out[at - 8 + i];
        out[at + i] = (input[at + i] ?? padding) ^ previous;
      }
      block.transform(view, at, false);
    }
    return out;
  } finally {
    block.destroy();
  }
}

export function decrypt64(make: () => Block64, iv: Uint8Array, input: Uint8Array) {
  if (!input.length || input.length % 8) return undefined;
  const out = new Uint8Array(input);
  const view = new DataView(out.buffer);
  const block = make();
  try {
    for (let at = 0; at < out.length; at += 8) {
      block.transform(view, at, true);
      for (let i = 0; i < 8; i++) out[at + i] ^= at === 0 ? iv[i] : input[at - 8 + i];
    }
    // Check the entire last block and expose only one failure for invalid padding.
    const padding = out[out.length - 1];
    let mismatch = Number(padding < 1 || padding > 8);
    for (let i = 0; i < 8; i++)
      mismatch |= (out[out.length - 1 - i] ^ padding) & ((i - padding) >> 31);
    return mismatch ? undefined : out.slice(0, out.length - padding);
  } finally {
    out.fill(0);
    block.destroy();
  }
}
