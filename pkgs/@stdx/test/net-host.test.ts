import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { Result } from "@d4ario0/stdx/result";
import { AddressResolver, Dns, Host, Ip, IpInterface } from "@d4ario0/stdx";

test("domain names normalize and reject bad labels", () => {
  assert.equal(Host.parseDomain("Mail.Example.COM.").getOrThrow(), "mail.example.com.");
  assert.equal(Host.parseDomain("_dmarc.example.com").getOrThrow(), "_dmarc.example.com");
  for (const bad of ["", ".", "a..b", "-a.com", "a-.com", "a b.com", "例え.jp", "1.2.3.456", "a".repeat(64) + ".com",
    Array(130).fill("ab").join(".")])
    assert.equal(Host.parseDomain(bad).errorOrNull()?.kind, "InvalidHost", bad);
  assert.equal(Host.toRelative(Host.toFullyQualified(Host.parseDomain("a.com").getOrThrow())), "a.com");
});

test("host and host:port parse and format", () => {
  const cases: [string, string][] = [
    ["example.com:80", "example.com:80"], ["EXAMPLE.com:0", "example.com:0"], ["10.0.0.1:65535", "10.0.0.1:65535"],
    ["[2001:DB8::1]:443", "[2001:db8::1]:443"],
  ];
  for (const [input, output] of cases) assert.equal(Host.formatHostPort(Host.parseHostPort(input).getOrThrow()), output);
  for (const bad of ["example.com", "::1:80", "[::1]", "[::1]80", "[1.2.3.4]:80", "a.com:", "a.com:65536", "a.com:080", "a.com:x"])
    assert.ok(!Host.parseHostPort(bad).ok, bad);
  assert.equal(Host.parseHostPort("a.com:99999").errorOrNull()?.kind, "InvalidPort");
  assert.equal(Host.parseHost("[::1]").getOrThrow().kind, "ip");
  assert.ok(!Host.hostPort(Host.parseHost("a.com").getOrThrow(), 1.5).ok);
});

test("IpInterface keeps host bits and derives the network", () => {
  const nic = IpInterface.parse("192.0.2.77/26").getOrThrow();
  assert.equal(IpInterface.format(nic), "192.0.2.77/26");
  assert.equal(Ip.formatNetwork(IpInterface.network(nic)), "192.0.2.64/26");
  assert.equal(Ip.formatNetwork(IpInterface.network(IpInterface.parse("2001:db8::1:2/33").getOrThrow())), "2001:db8::/33");
  assert.equal(Ip.formatNetwork(IpInterface.network(IpInterface.parse("1.2.3.4/0").getOrThrow())), "0.0.0.0/0");
  for (const bad of ["1.2.3.4", "1.2.3.4/33", "::1/129", "1.2.3.4/-1", "x/8"]) assert.ok(!IpInterface.parse(bad).ok, bad);
});

test("reverseName", () => {
  assert.equal(Dns.reverseName(Ip.parse("192.0.2.1").getOrThrow()), "1.2.0.192.in-addr.arpa.");
  assert.equal(Dns.reverseName(Ip.parse("2001:db8::1").getOrThrow()),
    "1." + "0.".repeat(23) + "8.b.d.0.1.0.0.2.ip6.arpa.");
});

test("AddressResolver", async () => {
  const calls: unknown[] = [];
  const dns = {
    lookup: async (name: string, options?: unknown) => {
      calls.push([name, options]);
      return name === "nowhere.test"
        ? Result.error(Dns.dnsError("NotFound", "lookup", name))
        : Result.ok(["fe80::1", "192.0.2.1", "192.0.2.1", "2001:db8::1"].map(t => Ip.parse(t).getOrThrow()));
    },
  } as unknown as Dns.Dns;
  const resolver = AddressResolver.make(dns);
  const all = (await resolver.resolve("example.com:443")).getOrThrow();
  assert.deepEqual(all.map(s => Ip.format(s.address)), ["192.0.2.1", "2001:db8::1"]);
  assert.ok(all.every(s => s.port === 443));
  assert.deepEqual((await resolver.resolve("example.com:1", { family: 6 })).getOrThrow().map(s => s.address.version), [6]);
  assert.equal((await resolver.resolve("10.0.0.1:80")).getOrThrow().length, 1);
  assert.equal((await resolver.resolve("10.0.0.1:80", { family: 6 })).errorOrNull()?._tag, "Net.NetError");
  assert.equal((await resolver.resolve("nowhere.test:80")).errorOrNull()?._tag, "Net.DnsError");
  assert.equal((await resolver.resolve("bad..name:80")).errorOrNull()?._tag, "Net.NetError");
  assert.equal(calls.length, 3);
});
