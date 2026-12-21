import assert from "node:assert/strict";
import { BlockList, isIP } from "node:net";
import { test } from "vite-plus/test";
import { Ip } from "@d4ario0/stdx";

const valid = [
  "0.0.0.0", "192.0.2.1", "255.255.255.255", "::", "::1", "1::", "2001:db8::1", "2001:DB8:0:0:1:0:0:1",
  "fe80:0:0:0:0:0:0:1", "1:0:0:2:0:0:0:3", "::ffff:192.0.2.1", "64:ff9b::10.0.0.1", "1:2:3:4:5:6:7:8",
  "1:2:3:4:5:6:1.2.3.4", "0:0:1:0:0:0:0:0", "2001:db8:0:1:1:1:1:1",
];
const invalid = [
  "", "1.2.3", "1.2.3.4.5", "01.2.3.4", "256.0.0.1", "1.2.3.-1", " 1.2.3.4", "1:2:3:4:5:6:7:8:9", "1::2::3",
  ":1::", "1:::2", "::g", "12345::", "1:2:3:4:5:6:7::8", "::1.2.3", "1.2.3.4::", "fe80::1%eth0", "::1:2:3:4:5:6:7:8",
  "1:2:3:4:5:6:7:1.2.3.4",
];

test("parse agrees with Node's isIP and URL canonical form", () => {
  for (const text of valid) {
    const address = Ip.parse(text).getOrThrow();
    assert.equal(address.version, isIP(text), text);
    const canonical = address.version === 6 ? new URL(`http://[${text}]/`).hostname.slice(1, -1) : text;
    // WHATWG serializes an IPv4 tail as hex groups, like RFC 5952 for non-mapped addresses.
    assert.equal(Ip.format(address), canonical, text);
    assert.ok(Ip.equals(Ip.parse(Ip.format(address)).getOrThrow(), address));
  }
  for (const text of invalid) {
    const result = Ip.parse(text);
    assert.equal(result.errorOrNull()?.kind, "InvalidAddress", text);
  }
  assert.equal(Ip.parse("1".repeat(65)).errorOrNull()?.kind, "InvalidAddress");
});

test("RFC 5952 formatting rules", () => {
  const cases: [string, string][] = [
    ["2001:0db8:0000:0000:0000:0000:0000:0001", "2001:db8::1"],
    ["2001:db8:0:0:1:0:0:1", "2001:db8::1:0:0:1"],
    ["2001:db8:0:1:1:1:1:1", "2001:db8:0:1:1:1:1:1"],
    ["2001:db8:0:0:0:1:0:0", "2001:db8::1:0:0"],
    ["0:0:0:0:0:0:0:0", "::"],
    ["ABCD::EF", "abcd::ef"],
  ];
  for (const [input, output] of cases) assert.equal(Ip.format(Ip.parse(input).getOrThrow()), output);
});

test("bytes round-trip and are copied", () => {
  const source = Uint8Array.of(10, 0, 0, 1);
  const address = Ip.fromBytes(source).getOrThrow();
  source[0] = 0;
  assert.equal(Ip.format(address), "10.0.0.1");
  assert.equal(Ip.fromBytes(new Uint8Array(5)).errorOrNull()?.kind, "InvalidAddress");
  assert.equal(Ip.format(Ip.fromBytes(new Uint8Array(16)).getOrThrow()), "::");
});

test("networks parse strictly and match like Node's BlockList", () => {
  const ranges = ["10.0.0.0/8", "192.0.2.0/24", "0.0.0.0/0", "192.0.2.1/32", "2001:db8::/32", "2001:db8:8000::/33", "::/0"];
  const probes = ["10.1.2.3", "11.0.0.0", "192.0.2.255", "192.0.3.0", "192.0.2.1", "2001:db8::1", "2001:db8:8000::1",
    "2001:db9::", "::ffff:10.0.0.1", "::"];
  for (const range of ranges) {
    const network = Ip.parseNetwork(range).getOrThrow();
    assert.equal(Ip.formatNetwork(network), range);
    const list = new BlockList();
    const [base, prefix] = range.split("/");
    list.addSubnet(base!, Number(prefix), network.address.version === 4 ? "ipv4" : "ipv6");
    for (const probe of probes) {
      const address = Ip.parse(probe).getOrThrow();
      const expected = address.version === network.address.version && list.check(probe, address.version === 4 ? "ipv4" : "ipv6");
      assert.equal(Ip.contains(network, address), expected, range + " " + probe);
    }
  }
  for (const text of ["10.0.0.1/8", "10.0.0.0/33", "10.0.0.0/08", "10.0.0.0", "10.0.0.0/", "::/129", "10.0.0.0/-1"])
    assert.equal(Ip.parseNetwork(text).errorOrNull()?.kind, "InvalidNetwork", text);
  assert.equal(Ip.parseNetwork("10.0.0/8").errorOrNull()?.kind, "InvalidAddress");
  assert.equal(Ip.network(Ip.parse("10.0.0.0").getOrThrow(), 1.5).errorOrNull()?.kind, "InvalidNetwork");
});

test("mask bytes round-trip and reject non-contiguous masks", () => {
  for (const range of ["10.0.0.0/8", "0.0.0.0/0", "1.2.3.4/32", "2001:db8:8000::/33", "::/0"]) {
    const network = Ip.parseNetwork(range).getOrThrow();
    const bytes = Ip.toMaskBytes(network);
    assert.equal(bytes.length, network.address.version === 4 ? 8 : 32);
    assert.equal(Ip.formatNetwork(Ip.fromMaskBytes(bytes).getOrThrow()), range);
  }
  assert.deepEqual([...Ip.toMaskBytes(Ip.parseNetwork("10.0.0.0/12").getOrThrow())], [10, 0, 0, 0, 255, 240, 0, 0]);
  for (const bytes of [[10, 0, 0, 0, 255, 0, 255, 0], [10, 0, 0, 1, 255, 0, 0, 0], [10, 0, 0, 0, 255], [10, 0, 0, 0, 0, 128, 0, 0]])
    assert.equal(Ip.fromMaskBytes(Uint8Array.from(bytes)).errorOrNull()?.kind, "InvalidNetwork", String(bytes));
});
