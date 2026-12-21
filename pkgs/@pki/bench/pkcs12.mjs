// Run with node bench/pkcs12.mjs [path/to/firma/dist].
// For fresh process timings, run node bench/pkcs12.mjs --cold TS (or Node).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cpus } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const sample = name => ({
  bytes: new Uint8Array(readFileSync(new URL(`../test/fixtures/${name}.p12`, import.meta.url))),
  password: "secret",
});
const signer = sample("signer/aes256");
const now = Date.UTC(2027, 0, 1) / 1000;
const load = {
  TS: async () => (await import("@d4ario0/pki")).Pkcs12,
  Node: async () => (await import("@d4ario0/pki/Runtime/Node")).NodePkcs12,
};

if (process.argv[2] === "--cold") {
  const name = process.argv[3];
  const start = performance.now();
  const api = await load[name]();
  const loaded = performance.now();
  const result = api.parse(signer.bytes, signer.password).getOrThrow();
  const end = performance.now();
  assert.equal(result.keys.length, 1);
  assert.equal(result.certificates.length, 2);
  console.log(name, loaded - start, end - loaded, end - start);
  process.exit(0);
}

const TS = await load.TS();
const Node = await load.Node();
const crypto = await import("node:crypto");
const samples = 101, warmup = 15;
console.log(process.version, process.platform, process.arch, cpus()[0].model, { warmup, samples });
const cases = [];
function measure(label, jobs) {
  cases.push(Object.entries(jobs).map(([name, run]) => ({ label, name, run, times: [] })));
}

for (const name of ["signer/aes256", "aes128-sha1", "aes256-sha256", "3des-sha1", "signer/legacy"]) {
  const { bytes, password } = sample(name);
  const jobs = {};
  const expected = TS.parse(bytes, password).getOrThrow();
  for (const [kind, api] of Object.entries({ TS, Node })) {
    const run = () => api.parse(bytes, password).getOrThrow();
    assert.deepEqual(run(), expected);
    jobs[kind] = run;
  }
  measure(name, jobs);
}

// This fixture has a single matching signing identity. Time the complete successful lookup.
const jobs = {
  TS: () => TS.identity(signer.bytes, signer.password, now).getOrThrow(),
  Node: () => Node.identity(signer.bytes, signer.password, now).getOrThrow(),
};
if (typeof crypto.parsePKCS12 === "function") {
  jobs.native = () => Node.identity(signer.bytes, signer.password, now, { trustedSingleKey: true }).getOrThrow();
}
if (process.argv[2]) {
  const dist = resolve(process.argv[2]);
  const original = await import(pathToFileURL(resolve(dist, "pkcs12.js")));
  original.initSync({ module: readFileSync(resolve(dist, "pkcs12_bg.wasm")) });
  jobs.firma = () => {
    const id = original.readSigner(signer.bytes, signer.password, now);
    try {
      return {
        privateKeyPkcs8: id.pkcs8(), certificateDer: id.certificateDer,
        publicKey: { type: "RSA", modulus: id.modulus, exponent: id.exponent },
        issuerName: id.issuerName, serialNumber: id.serialNumber,
        notBefore: id.notBefore, notAfter: id.notAfter,
      };
    } finally {
      id.free();
    }
  };
}
const expected = jobs.TS();
for (const job of Object.values(jobs)) assert.deepEqual(job(), expected);
measure("signer/aes256+signer", jobs);
measure("signer/aes256-wrong-password", Object.fromEntries(Object.entries({ TS, Node }).map(([name, api]) =>
  [name, () => assert.equal(api.parse(signer.bytes, "wrong").errorOrNull()?.reason._tag, "IntegrityFailed")])));

// Interleave workloads and rotate the first implementation to spread changes
// in CPU frequency, JIT warmup and GC across all cases.
for (let i = 0; i < warmup + samples; i++) {
  for (let j = 0; j < cases.length; j++) {
    const group = cases[(i + j) % cases.length];
    for (let k = 0; k < group.length; k++) {
      const job = group[(i + k) % group.length];
      const start = performance.now();
      job.run();
      const duration = performance.now() - start;
      if (i >= warmup) job.times.push(duration);
    }
  }
}
for (const { label, name, times } of cases.flat()) {
  times.sort((a, b) => a - b);
  const quantile = q => times[Math.ceil(q * samples) - 1];
  console.log(label, name, "median", quantile(.5).toFixed(3), "p95", quantile(.95).toFixed(3), "ms");
}
