// Local workerd benchmark for @d4ario0/pki.
//   node bench/workers/run.mjs [path/to/PKITS/certs] [--jobs=a,b] [--samples=101]
// Needs OpenSSL, pnpm (for esbuild and workerd) and Linux /proc for CPU time. The extracted
// PKITS archive supplies the RSA chain and CRLs; everything else is generated here.
// Results are local wall-clock and CPU time, not deployed Cloudflare measurements.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { Key, Ocsp, Pem, X509 } from "@d4ario0/pki";

const args = process.argv.slice(2);
const option = name => args.find(arg => arg.startsWith(`--${name}=`))?.split("=")[1];
const pkits = resolve(args.find(arg => !arg.startsWith("--")) ?? "/tmp/pki-pkits/certs");
const samples = Number(option("samples") ?? 101);
const here = new URL(".", import.meta.url).pathname;
const dir = mkdtempSync(join(tmpdir(), "pki-workers-bench-"));
const port = 18000 + Math.floor(Math.random() * 1000);
const b64 = bytes => Buffer.from(bytes).toString("base64");
const ssl = (...argv) => execFileSync("openssl", argv, { cwd: dir, stdio: "pipe" });
const now = Math.floor(Date.now() / 1000) - 60;

async function fixtures() {
  const read = name => new Uint8Array(readFileSync(join(pkits, name)));
  const crl = name => new Uint8Array(readFileSync(join(pkits, "..", "crls", name)));
  const roots = [];
  for (let i = 0; i < 150; i++) {
    const key = (await Key.generate({ type: "Ed25519" })).getOrThrow();
    roots.push(b64((await X509.create({ subject: [{ type: "O", value: "Bench" }, { type: "CN", value: "Root " + i }],
      notBefore: now, notAfter: now + 86400, basicConstraints: { ca: true }, keyUsage: ["keyCertSign"] }, { key })).getOrThrow()));
  }
  const caKey = (await Key.generate({ type: "EC", curve: "P-256" })).getOrThrow();
  const ca = X509.parse((await X509.create({ subject: [{ type: "CN", value: "Bench EC CA" }], notBefore: now, notAfter: now + 86400 * 30,
    basicConstraints: { ca: true }, keyUsage: ["keyCertSign", "cRLSign", "digitalSignature"] }, { key: caKey })).getOrThrow()).getOrThrow();
  const leafKey = (await Key.generate({ type: "EC", curve: "P-256" })).getOrThrow();
  const leaf = X509.parse((await X509.create({ subject: [{ type: "CN", value: "Bench EC leaf" }], publicKey: leafKey.publicKey,
    notBefore: now, notAfter: now + 86400 * 7 }, { key: caKey, certificate: ca })).getOrThrow()).getOrThrow();
  writeFileSync(join(dir, "ca.pem"), Pem.encode("CERTIFICATE", ca.der).getOrThrow());
  writeFileSync(join(dir, "leaf.pem"), Pem.encode("CERTIFICATE", leaf.der).getOrThrow());
  writeFileSync(join(dir, "ca.key"), Pem.encode("PRIVATE KEY", Key.toPkcs8(caKey).getOrThrow()).getOrThrow());
  const serial = BigInt(leaf.serialNumber).toString(16).toUpperCase();
  writeFileSync(join(dir, "index"), `V\t300101000000Z\t\t${serial.length % 2 ? "0" + serial : serial}\tunknown\t/CN=Bench EC leaf\n`);
  writeFileSync(join(dir, "req.der"), Ocsp.request(leaf, ca).getOrThrow());
  ssl("ocsp", "-index", "index", "-rsigner", "ca.pem", "-rkey", "ca.key", "-CA", "ca.pem", "-reqin", "req.der",
    "-respout", "ocsp.der", "-ndays", "7");
  const fixture = name => b64(readFileSync(new URL(`../../test/fixtures/${name}.p12`, import.meta.url)));
  return {
    pkits: {
      now: Date.UTC(2011, 3, 15) / 1000,
      leaf: b64(read("ValidCertificatePathTest1EE.crt")), issuer: b64(read("GoodCACert.crt")),
      root: b64(read("TrustAnchorRootCertificate.crt")), crls: [crl("TrustAnchorRootCRL.crl"), crl("GoodCACRL.crl")].map(b64),
    },
    roots,
    ec: { ca: b64(ca.der), leaf: b64(leaf.der), ocsp: b64(readFileSync(join(dir, "ocsp.der"))), key: b64(Key.toPkcs8(leafKey).getOrThrow()) },
    pfx: fixture("signer/aes256"), legacy: fixture("signer/legacy"),
    encrypted: b64((await Key.encryptPkcs8Async(leafKey, "secret")).getOrThrow()),
  };
}

function bundle() {
  execFileSync("pnpm", ["dlx", "esbuild@0.28", join(here, "worker.ts"), "--bundle", "--format=esm", "--minify",
    "--platform=neutral", "--main-fields=module,main", "--conditions=workerd,worker,browser",
    `--outfile=${join(dir, "worker.js")}`, `--alias:bench-fixtures=${join(dir, "fixtures.json")}`, "--log-level=error"],
  { cwd: join(here, "../.."), stdio: "inherit" });
  writeFileSync(join(dir, "worker.capnp"), `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (services = [(name = "main", worker = (modules = [(name = "worker.js", esModule = embed "worker.js")],
  compatibilityDate = "2026-06-01"))], sockets = [(name = "http", address = "127.0.0.1:${port}", http = (), service = "main")]);
`);
  const code = readFileSync(join(dir, "worker.js"));
  return { bytes: code.length, gzip: gzipSync(code).length };
}

function pidOf(server) {
  const children = execFileSync("pgrep", ["-f", `workerd serve ${join(dir, "worker.capnp")}`]).toString().trim().split("\n");
  return Number(children.find(pid => Number(pid) !== server.pid) ?? children[0]);
}
const cpu = pid => readdirSync(`/proc/${pid}/task`).reduce((sum, task) =>
  sum + Number(readFileSync(`/proc/${pid}/task/${task}/schedstat`, "utf8").split(" ")[0]), 0) / 1e6;

async function start() {
  const server = spawn("pnpm", ["dlx", "workerd", "serve", join(dir, "worker.capnp")], { stdio: "ignore", detached: true });
  for (let i = 0; i < 300; i++) {
    try { await fetch(`http://127.0.0.1:${port}/unknown/0`); return { server, pid: pidOf(server) }; } catch { await new Promise(r => setTimeout(r, 50)); }
  }
  throw new Error("workerd did not start");
}
const stop = ({ server }) => { try { process.kill(-server.pid); } catch {} };

async function run(job, count) {
  const begin = performance.now();
  const response = await fetch(`http://127.0.0.1:${port}/${job}/${count}`);
  const text = await response.text();
  if (text !== "ok") throw new Error(job + ": " + text);
  return performance.now() - begin;
}

const plan = [
  ["empty", 1], ["parse", 100], ["rsa", 40], ["ec-sync", 4], ["ec-web", 40], ["ec-cached", 40],
  ["path-151-array", 10], ["path-151-store", 10], ["path-151-store-cached", 20], ["crls", 5], ["crls-cached", 20],
  ["ocsp-sync", 4], ["ocsp-web", 40], ["pfx-sync", 1], ["pfx-async", 1], ["pfx-legacy", 1],
  ["pkcs8-read-sync", 1], ["pkcs8-read-async", 1], ["pkcs8-encrypt-sync", 1], ["pkcs8-encrypt-async", 1],
];
const only = option("jobs")?.split(",");
const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];

try {
  writeFileSync(join(dir, "fixtures.json"), JSON.stringify(await fixtures()));
  const size = bundle();
  console.log(`bundle ${(size.bytes / 1024).toFixed(0)} KiB, ${(size.gzip / 1024).toFixed(0)} KiB gzipped (fixtures included)`);

  const cold = [];
  for (let i = 0; i < 5; i++) {
    const instance = await start();
    const before = cpu(instance.pid);
    cold.push({ wall: await run("empty", 1), cpu: cpu(instance.pid) - before });
    stop(instance);
  }
  cold.sort((a, b) => a.wall - b.wall);
  console.log(`cold first request (isolate start, module load, fixture setup): median ${cold[2].wall.toFixed(1)} ms wall, ` +
    `${cold[2].cpu.toFixed(1)} ms CPU`);

  const instance = await start();
  console.log("job".padEnd(24), "ops/batch", "CPU ms/op", "median ms/op", "p95 ms/op");
  for (const [job, count] of plan) {
    if (only && !only.includes(job)) continue;
    const slow = /encrypt|read-sync/.test(job);
    const rounds = slow ? 5 : samples;
    await run(job, slow ? 1 : count * 6);
    const before = cpu(instance.pid);
    const times = [];
    for (let i = 0; i < rounds; i++) times.push(await run(job, count) / count);
    const used = (cpu(instance.pid) - before) / rounds / count;
    times.sort((a, b) => a - b);
    console.log(job.padEnd(24), String(count).padStart(9), used.toFixed(3).padStart(9),
      percentile(times, 0.5).toFixed(3).padStart(12), percentile(times, 0.95).toFixed(3).padStart(9));
  }
  stop(instance);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
