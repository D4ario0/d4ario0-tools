import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { rootCertificates } from "node:tls";
import { test } from "vite-plus/test";
import { Hex } from "@d4ario0/stdx/encoding";
import { Asn1, Der, Key, Pem } from "@d4ario0/pki";

const hex = (value: Asn1.Value) => Hex.encode(Der.encode(value).getOrThrow());
const error = (value: Asn1.Value) => Der.encode(value).errorOrNull();
const latin1 = (bytes: Uint8Array) => String.fromCharCode(...bytes);

test("integers use minimal two's complement and magnitudes get a sign byte", () => {
  for (const [value, expected] of [
    [0, "020100"], [127, "02017f"], [128, "02020080"], [256, "02020100"], [-1, "0201ff"],
    [-128, "020180"], [-129, "0202ff7f"], [2n ** 64n, "0209010000000000000000"],
    [Uint8Array.of(0, 0, 0x80), "02020080"], [Uint8Array.of(0x7f), "02017f"], [new Uint8Array(), "020100"],
  ] as const) assert.equal(hex(Asn1.integer(value)), expected, String(value));
  assert.equal(hex(Asn1.enumerated(1)), "0a0101");
  for (const value of [0.5, Number.MAX_SAFE_INTEGER + 1, NaN])
    assert.match(error(Asn1.integer(value))?.message ?? "", /safe integer/);
  // Every encoding reads back to the same value.
  for (const value of [0n, 1n, -1n, 255n, -256n, 2n ** 200n, -(2n ** 200n)])
    assert.equal(Der.parse(Der.encode(Asn1.integer(value)).getOrThrow()).flatMap(Der.integer).getOrThrow(), value);
});

test("OIDs encode multi-byte arcs and reject malformed text", () => {
  assert.equal(hex(Asn1.oid("2.5.4.3")), "0603550403");
  assert.equal(hex(Asn1.oid("1.2.840.113549")), "06062a864886f70d");
  assert.equal(hex(Asn1.oid("2.999.3")), "0603883703"); // X.690 section 8.19.5
  for (const oid of ["2.5.4.3", "1.2.840.113549.1.1.11", "2.999.18446744073709551616", "0.39"])
    assert.equal(Der.parse(Der.encode(Asn1.oid(oid)).getOrThrow()).flatMap(Der.oid).getOrThrow(), oid);
  for (const oid of ["", "1", "3.1", "1.40", "0.40", "1.02", "1..2", "a.b", "1.2.", " 1.2", "1.2.-3",
    "1.2." + "9".repeat(300)])
    assert.ok(error(Asn1.oid(oid)), oid);
});

test("lengths use the short form below 128 and minimal long forms above", () => {
  for (const [size, header] of [[0, "0400"], [127, "047f"], [128, "048180"], [255, "0481ff"], [256, "04820100"],
    [65_536, "0483010000"]] as const)
    assert.equal(hex(Asn1.octetString(new Uint8Array(size))).slice(0, header.length), header);
});

test("strings check their character sets", () => {
  assert.equal(hex(Asn1.utf8String("mañana")), "0c076d61c3b1616e61");
  assert.equal(hex(Asn1.printableString("Modus Test, Inc.")), "13104d6f6475732054657374" + "2c20496e632e");
  assert.equal(hex(Asn1.ia5String("a@b.example")), "160b6140622e6578616d706c65");
  assert.equal(hex(Asn1.numericString("12 34")), "12053132203334");
  assert.equal(hex(Asn1.bmpString("Ω")), "1e0203a9");
  for (const value of [Asn1.utf8String("\uD800"), Asn1.printableString("a@b"), Asn1.printableString("ñ"),
    Asn1.ia5String("é"), Asn1.numericString("1a"), Asn1.bmpString("😀")])
    assert.ok(error(value));
});

test("times are whole seconds in the range of their type", () => {
  const at = (...parts: [number, number, number, number?, number?, number?]) => Date.UTC(...parts) / 1000;
  assert.equal(latin1(Der.encode(Asn1.utcTime(at(2049, 11, 31, 23, 59, 59))).getOrThrow().subarray(2)), "491231235959Z");
  assert.equal(latin1(Der.encode(Asn1.utcTime(new Date(Date.UTC(1950, 0, 1)))).getOrThrow().subarray(2)), "500101000000Z");
  assert.equal(hex(Asn1.time(at(2049, 11, 31, 23, 59, 59))).slice(0, 2), "17");
  const later = Der.encode(Asn1.time(at(2050, 0, 1))).getOrThrow();
  assert.equal(later[0], 24);
  assert.equal(latin1(later.subarray(2)), "20500101000000Z");
  assert.equal(latin1(Der.encode(Asn1.generalizedTime(at(9999, 11, 31, 23, 59, 59))).getOrThrow().subarray(2)),
    "99991231235959Z");
  for (const value of [Asn1.utcTime(at(2050, 0, 1)), Asn1.utcTime(at(1949, 11, 31, 23, 59, 59)),
    Asn1.utcTime(1.5), Asn1.utcTime(new Date(NaN)), Asn1.generalizedTime(at(10_000, 0, 1)),
    Asn1.generalizedTime(new Date(Date.UTC(2026, 0, 1, 0, 0, 0, 1)))])
    assert.ok(error(value));
});

test("sets sort their encodings, sequences keep their order", () => {
  const items = [Asn1.integer(2), Asn1.octetString(Uint8Array.of(1)), Asn1.integer(1), Asn1.boolean(true)];
  assert.equal(hex(Asn1.set(...items)), "310c0101ff020101020102040101");
  assert.equal(hex(Asn1.sequence(...items)), "300c020102040101020101" + "0101ff");
  assert.equal(hex(Asn1.set()), "3100");
});

test("explicit and implicit tags wrap or replace the inner tag", () => {
  assert.equal(hex(Asn1.explicit(0, Asn1.integer(2))), "a003020102");
  assert.equal(hex(Asn1.implicit(2, Asn1.ia5String("a.b"))), "8203612e62");
  assert.equal(hex(Asn1.implicit(0, Asn1.sequence(Asn1.null()))), "a0020500");
  assert.equal(hex(Asn1.explicit(30, Asn1.null())), "be020500");
  for (const tag of [-1, 31, 1.5]) {
    assert.ok(error(Asn1.explicit(tag, Asn1.null())));
    assert.ok(error(Asn1.implicit(tag, Asn1.null())));
  }
});

test("bit strings require zero unused bits", () => {
  assert.equal(hex(Asn1.bitString(Uint8Array.of(0x80), 7)), "03020780");
  assert.equal(hex(Asn1.bitString(new Uint8Array())), "030100");
  for (const value of [Asn1.bitString(Uint8Array.of(0x81), 7), Asn1.bitString(Uint8Array.of(0), 8),
    Asn1.bitString(new Uint8Array(), 1), Asn1.bitString(Uint8Array.of(0), -1)])
    assert.ok(error(value));
});

test("raw elements are checked as DER and never aliased", () => {
  const inner = Der.encode(Asn1.sequence(Asn1.integer(5))).getOrThrow();
  const outer = Der.encode(Asn1.sequence(Asn1.raw(inner), Asn1.null())).getOrThrow();
  assert.equal(Hex.encode(outer), "3007" + "3003020105" + "0500");
  const alone = Der.encode(Asn1.raw(inner)).getOrThrow();
  alone[0] = 0;
  assert.equal(inner[0], 0x30);
  for (const bytes of [Uint8Array.of(0x30, 0x80, 0, 0), Uint8Array.of(5, 0, 0), new Uint8Array(), Uint8Array.of(0x30, 0x81, 1, 5)])
    assert.match(error(Asn1.raw(bytes))?.message ?? "", /Expected one DER element/);
});

test("errors name the path, and nesting is bounded even for cycles", () => {
  const nested = Der.encode(Asn1.sequence(Asn1.integer(1), Asn1.sequence(Asn1.explicit(0, Asn1.oid("x")))));
  assert.equal(nested.errorOrNull()?.path, "$[1][0].value");
  assert.equal(nested.errorOrNull()?._tag, "Der.InvalidValue");
  let deep: Asn1.Value = Asn1.null();
  for (let i = 0; i < 33; i++) deep = Asn1.sequence(deep);
  assert.match(error(deep)?.message ?? "", /Nesting/);
  const cycle = { type: "sequence" as const, items: [] as Asn1.Value[] };
  cycle.items.push(cycle);
  assert.match(error(cycle)?.message ?? "", /Nesting/);
  assert.ok(error({ type: "unknown" } as unknown as Asn1.Value));
});

test("an RSA SubjectPublicKeyInfo rebuilt from its components matches Node", () => {
  const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const spki = publicKey.export({ type: "spki", format: "der" });
  const key = Key.readPublic(spki).getOrThrow();
  assert.ok(key.type === "RSA");
  const rebuilt = Der.encode(Asn1.sequence(Asn1.integer(key.modulus), Asn1.integer(key.exponent))).flatMap(rsa =>
    Der.encode(Asn1.sequence(
      Asn1.sequence(Asn1.oid("1.2.840.113549.1.1.1"), Asn1.null()),
      Asn1.bitString(rsa),
    )));
  assert.deepEqual(Buffer.from(rebuilt.getOrThrow()), spki);
});

// Rebuild a parsed tree from typed values. Re-encoding must give back the original bytes.
function rebuild(element: Der.Element): Asn1.Value {
  const { tag, content } = element;
  const children = () => Der.children(element).getOrThrow().map(rebuild);
  if ((tag & 0xe0) === 0xa0) return Asn1.implicit(tag & 31, Asn1.sequence(...children()));
  if ((tag & 0xe0) === 0x80) return Asn1.implicit(tag & 31, Asn1.octetString(content));
  switch (tag) {
    case 1: return Asn1.boolean(content[0] !== 0);
    case 2: return Asn1.integer(Der.integer(element).getOrThrow());
    case 3: return Asn1.bitString(content.subarray(1), content[0]);
    case 4: return Asn1.octetString(content);
    case 5: return Asn1.null();
    case 6: return Asn1.oid(Der.oid(element).getOrThrow());
    case 12: return Asn1.utf8String(new TextDecoder().decode(content));
    case 19: return Asn1.printableString(latin1(content));
    case 22: return Asn1.ia5String(latin1(content));
    case 30: return Asn1.bmpString(new TextDecoder("utf-16be").decode(content));
    case 23: case 24: {
      const text = latin1(content);
      const year = tag === 23 ? (Number(text.slice(0, 2)) < 50 ? 2000 : 1900) + Number(text.slice(0, 2)) : Number(text.slice(0, 4));
      const [mo, d, h, mi, s] = (text.slice(tag === 23 ? 2 : 4, -1).match(/../g) ?? []).map(Number);
      const seconds = Date.UTC(year, mo - 1, d, h, mi, s) / 1000;
      return tag === 23 ? Asn1.utcTime(seconds) : Asn1.generalizedTime(seconds);
    }
    case 0x30: return Asn1.sequence(...children());
    case 0x31: return Asn1.set(...children());
    default: return Asn1.raw(element.raw);
  }
}

test("every root certificate bundled with Node re-encodes to identical bytes", () => {
  assert.ok(rootCertificates.length > 100);
  for (const pem of rootCertificates) {
    const der = Pem.decode(pem, "CERTIFICATE").getOrThrow();
    const element = Der.parse(der).getOrThrow();
    assert.equal(Hex.encode(Der.encode(rebuild(element)).getOrThrow()), Hex.encode(der));
  }
});
