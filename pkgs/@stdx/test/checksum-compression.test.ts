import { test, describe } from "vite-plus/test";
import assert from "node:assert/strict";
import { gunzipSync, inflateRawSync, inflateSync } from "node:zlib";
import { Checksum, Compression, Url, Utf8 } from "@d4ario0/stdx";
import * as ChecksumPath from "@d4ario0/stdx/Checksum";
import * as CompressionPath from "@d4ario0/stdx/Compression";

describe("Checksum.crc32", () => {
  test("matches the standard check value and continues across parts", () => {
    assert.equal(ChecksumPath.crc32, Checksum.crc32);
    assert.equal(Checksum.crc32(Utf8.encode("123456789")), 0xcbf43926);
    assert.equal(Checksum.crc32(new Uint8Array()), 0);
    const parts = Checksum.crc32(Utf8.encode("6789"), Checksum.crc32(Utf8.encode("12345")));
    assert.equal(parts, 0xcbf43926);
  });
});

describe("Compression", () => {
  const input = Utf8.encode("hello hello hello hello hello");

  test("round-trips every format and interoperates with zlib", async () => {
    assert.equal(CompressionPath.compress, Compression.compress);
    for (const format of ["gzip", "deflate", "deflate-raw"] as const) {
      const packed = (await Compression.compress(input, format)).getOrThrow();
      assert.deepEqual((await Compression.decompress(packed, format)).getOrThrow(), input);
      const native = { gzip: gunzipSync, deflate: inflateSync, "deflate-raw": inflateRawSync }[format];
      assert.deepEqual(new Uint8Array(native(packed)), input);
    }
  });

  test("reports corrupt input and unknown formats", async () => {
    const bad = await Compression.decompress(new Uint8Array([1, 2, 3, 4]), "deflate");
    assert.equal(!bad.ok && bad.error._tag, "Compression.DecompressError");
    const unknown = await Compression.compress(input, "lzma" as Compression.Format);
    assert.equal(!unknown.ok && unknown.error._tag, "Compression.UnsupportedFormatError");
  });
});

describe("Url.dataUrl", () => {
  test("percent-encodes text and base64-encodes bytes", () => {
    assert.equal(Url.dataUrl("image/svg+xml", "<svg/>"), "data:image/svg+xml,%3Csvg%2F%3E");
    assert.equal(Url.dataUrl("application/octet-stream", new Uint8Array([1, 2, 3])), "data:application/octet-stream;base64,AQID");
  });
});
