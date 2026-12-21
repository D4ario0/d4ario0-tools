// Regenerate the synthetic signer fixtures in ./signer: `node test/fixtures/signer.ts`.
// Keys and certificates are made with @d4ario0/pki. OpenSSL 3.4 or newer packs the PFX files,
// so the reader tests run against another implementation's PKCS#12 encoding.
// The keys are random, so update the bag fingerprints in test/sync-pkcs12.test.ts afterwards.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Key, Pem, X509 } from "@d4ario0/pki";

const out = new URL("signer/", import.meta.url).pathname;
const tmp = mkdtempSync(join(tmpdir(), "pki-signer-"));
const notBefore = Date.UTC(2026, 0, 1) / 1000, notAfter = Date.UTC(2126, 0, 1) / 1000;

try {
  const caKey = (await Key.generate({ type: "RSA", bits: 2048 })).getOrThrow();
  const signerKey = (await Key.generate({ type: "RSA", bits: 2048 })).getOrThrow();
  const caDer = (await X509.create({
    subject: [{ type: "C", value: "US" }, { type: "O", value: "Modus Test, Inc." }, { type: "OU", value: "Fixtures" },
      { type: "CN", value: "Modus Test CA" }],
    serialNumber: 1n, notBefore, notAfter,
    basicConstraints: { ca: true }, keyUsage: ["keyCertSign", "cRLSign"],
  }, { key: caKey })).getOrThrow();
  const ca = X509.parse(caDer).getOrThrow();
  // 160-bit serial, larger than a JavaScript safe integer.
  const signerDer = (await X509.create({
    subject: [{ type: "C", value: "US" }, { type: "CN", value: "Test Signer" }], publicKey: signerKey.publicKey,
    serialNumber: 0x7a3f19c0d2e4b6a8f1c3e5d7092b4d6f8a1c3e50n, notBefore, notAfter,
    keyUsage: ["digitalSignature", "nonRepudiation"],
  }, { key: caKey, certificate: ca })).getOrThrow();

  const file = (name: string, label: string, der: Uint8Array) => writeFileSync(join(tmp, name), Pem.encode(label, der).getOrThrow());
  file("ca.pem", "CERTIFICATE", caDer);
  file("signer.pem", "CERTIFICATE", signerDer);
  file("signer.key", "PRIVATE KEY", Key.toPkcs8(signerKey).getOrThrow());
  caKey.secret.fill(0);
  signerKey.secret.fill(0);

  const pkcs12 = (target: string, ...args: string[]) => execFileSync("openssl", ["pkcs12", "-export", "-inkey", "signer.key",
    "-in", "signer.pem", "-passout", "pass:secret", "-out", join(out, target + ".p12"), ...args], { cwd: tmp, stdio: "inherit" });
  const chain = ["-certfile", "ca.pem", "-name", "Signing Key"];
  pkcs12("aes256", ...chain, "-keypbe", "AES-256-CBC", "-certpbe", "AES-256-CBC", "-macalg", "sha256", "-iter", "2048");
  pkcs12("legacy", ...chain, "-legacy", "-keypbe", "PBE-SHA1-3DES", "-certpbe", "PBE-SHA1-RC2-40", "-macalg", "sha1", "-iter", "2048");
  pkcs12("pbmac1", ...chain, "-keypbe", "AES-256-CBC", "-certpbe", "AES-256-CBC", "-pbmac1_pbkdf2", "-iter", "2048");
  pkcs12("excessive-iterations", "-keypbe", "AES-256-CBC", "-certpbe", "AES-256-CBC", "-macalg", "sha256", "-iter", "2000001");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
