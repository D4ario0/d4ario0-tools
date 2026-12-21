// Benchmark Worker. bench/workers/run.mjs bundles it with the fixtures it generates.
import { Chain, Crl, Key, Ocsp, Pkcs12, X509 } from "@d4ario0/pki";
// @ts-expect-error Resolved by the esbuild alias in run.mjs.
import fixtures from "bench-fixtures";

type Job = () => Promise<unknown> | unknown;
const b64 = (text: string) => Uint8Array.from(atob(text), char => char.charCodeAt(0));
let jobs: Record<string, Job> | undefined;

function setup(): Record<string, Job> {
  const parse = (text: string) => X509.parse(b64(text)).getOrThrow();
  const leaf = parse(fixtures.pkits.leaf), issuer = parse(fixtures.pkits.issuer), root = parse(fixtures.pkits.root);
  const crls = fixtures.pkits.crls.map(text => Crl.parse(b64(text)).getOrThrow());
  const ecCa = parse(fixtures.ec.ca), ecLeaf = parse(fixtures.ec.leaf);
  const response = Ocsp.parse(b64(fixtures.ec.ocsp)).getOrThrow();
  const roots = fixtures.roots.map(parse);
  const anchors = [...roots, root];
  const store = Chain.trustStore(anchors);
  const cache = X509.signatureCache({ maxEntries: 4096 }).getOrThrow();
  const now = fixtures.pkits.now;
  const pfx = b64(fixtures.pfx), legacy = b64(fixtures.legacy), encrypted = b64(fixtures.encrypted);
  const key = Key.readPrivate(b64(fixtures.ec.key)).getOrThrow();
  const path = { now, intermediates: [issuer] };
  return {
    empty: () => true,
    parse: () => X509.parse(b64(fixtures.pkits.leaf)),
    rsa: () => X509.verify(leaf, issuer),
    "ec-sync": () => X509.verify(ecLeaf, ecCa),
    "ec-web": () => X509.verify(ecLeaf, ecCa, { ecdsa: "web" }),
    "ec-cached": () => X509.verify(ecLeaf, ecCa, { cache }),
    "path-151-array": () => Chain.validate(leaf, { ...path, trustAnchors: anchors }),
    "path-151-store": () => Chain.validate(leaf, { ...path, trustAnchors: store }),
    "path-151-store-cached": () => Chain.validate(leaf, { ...path, trustAnchors: store, cache }),
    crls: () => Chain.validate(leaf, { ...path, trustAnchors: store, revocation: { crls } }),
    "crls-cached": () => Chain.validate(leaf, { ...path, trustAnchors: store, cache, revocation: { crls } }),
    "ocsp-sync": () => Ocsp.verify(response, ecLeaf, ecCa),
    "ocsp-web": () => Ocsp.verify(response, ecLeaf, ecCa, { ecdsa: "web" }),
    "pfx-sync": () => Pkcs12.identity(pfx, "secret", 1_800_000_000),
    "pfx-async": () => Pkcs12.identityAsync(pfx, "secret", 1_800_000_000),
    "pfx-legacy": () => Pkcs12.identity(legacy, "secret", 1_800_000_000),
    "pkcs8-encrypt-sync": () => Key.encryptPkcs8(key, "secret"),
    "pkcs8-encrypt-async": () => Key.encryptPkcs8Async(key, "secret"),
    "pkcs8-read-sync": () => Key.readPrivate(encrypted, { password: "secret" }),
    "pkcs8-read-async": () => Key.readPrivateAsync(encrypted, { password: "secret" }),
  };
}

function check(name: string, value: unknown) {
  if (value === true) return;
  const result = value as { ok: boolean; value?: unknown; error?: { message: string } };
  if (!result.ok || result.value === false) throw new Error(name + ": " + (result.error?.message ?? "false"));
}

export default {
  async fetch(request: Request) {
    try {
      jobs ??= setup();
      const [, name, count] = new URL(request.url).pathname.split("/");
      const job = jobs[name];
      if (!job) return new Response("unknown job", { status: 404 });
      for (let i = 0; i < Number(count); i++) check(name, await job());
      return new Response("ok");
    } catch (error) {
      return new Response(String((error as Error).stack ?? error), { status: 500 });
    }
  },
};
