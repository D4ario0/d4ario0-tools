# @d4ario0/pki

Read and write DER, PEM and keys. Parse, verify and create X.509 certificates, CSRs, PKCS#12 keystores, CMS signatures and RFC 3161 time-stamps.

```sh
pnpm add @d4ario0/pki @d4ario0/stdx
```

Use **`@d4ario0/pki`** when you work with the formats around keys: certificates, keystores and the ASN.1 they are made of. Asynchronous hashing, encryption and signing use `Crypto` from `@d4ario0/stdx` (Web Crypto). The synchronous paths use the audited noble libraries (`@noble/hashes`, `@noble/curves`, `@noble/ciphers`), vendored under `pkgs/_internal/noble` so the package has no runtime dependencies besides std. Parsing, key conversion and password-protected formats are synchronous. Verification, signing (`X509.create`, `Csr.create`, `Cms.sign`, `Tsp.respond`), `Chain.validate` and `Key.generate` are asynchronous and use Web Crypto for RSA. The `Async` variants of the password functions (`Key.readPrivateAsync`, `Key.encryptPkcs8Async`, `Pkcs12.parseAsync`, `identityAsync`, `createAsync`) run PBKDF2 on Web Crypto, which is much faster on Workers.

```ts
import { Pkcs12, X509 } from "@d4ario0/pki";

const signer = Pkcs12.identity(pfx, password, Date.now() / 1000); // Result<Identity, CryptoError>
const subject = signer.flatMap(s => X509.parse(s.certificateDer)).map(cert => cert.subject);
```

Every module is also its own import, in lowercase: `import * as X509 from "@d4ario0/pki/x509"`. The original paths (`@d4ario0/pki/X509`) still work.

| Module | Use it for |
|---|---|
| `Pkcs12` | Authenticate a PFX, decrypt AES, 3DES or RC2 and extract keys, certificates and bag attributes, pick one signing identity, or export a key and chain |
| `X509` | Read certificates and extensions, verify a certificate signature against an issuer key, or create self-signed and CA-issued certificates |
| `Csr` | Create, read and verify PKCS#10 certificate signing requests |
| `Cms` | Sign and verify CMS SignedData: detached `.p7s`, attached `.p7m`, CAdES-BES attributes, and `.p7b` certificate bundles |
| `Tsp` | RFC 3161 time-stamps: requests, response and token verification, a small TSA, and CAdES-T signature time-stamps |
| `Chain` | Build a path to an explicit trust anchor, with optional revocation checks |
| `Crl` | Parse direct CRLs, verify their signatures and look up revoked serial numbers |
| `Ocsp` | Build OCSP requests and verify responses from an issuer or delegated signer |
| `Key` | Generate, read, compare and export RSA, RSA-PSS, EC, Ed25519 and X25519 keys, including encrypted PKCS#8 |
| `Der` | Read ASN.1 elements, with optional BER for older containers, and encode `Asn1` values as DER |
| `Asn1` | Describe ASN.1 values to encode: integers, OIDs, strings, times, sequences, sets and tagged fields |
| `Pem` | Read and write PEM text, including bundles and files with explanatory text |

## Node

`@d4ario0/pki/node` has synchronous password functions that run PBKDF2, AES-CBC and 3DES-CBC on `node:crypto`: `NodeKey.readPrivate`, `NodeKey.encryptPkcs8`, `NodePkcs12.parse`, `NodePkcs12.identity` and `NodePkcs12.create`. They take the same arguments and return the same results and errors as the portable functions. The RFC 7292 MAC KDF and RC2 stay in TypeScript, so legacy keystores gain little. `NodePkcs12.identity(..., { trustedSingleKey: true })` reads with OpenSSL's `crypto.parsePKCS12` where Node has it; it returns only the first key, so use it only for trusted single-key files.

Local medians on an Intel i7-1165G7, Node 26.15:

| Operation | Portable | Node |
|---|---|---|
| Encrypted PKCS#8 read (600,000 iterations) | 882 ms | 122 ms |
| PKCS#12 AES-256 parse (2,048 iterations) | 7.4 ms | 2.6 ms |
| PKCS#12 identity | 8.0 ms | 3.1 ms, 1.9 ms with `trustedSingleKey` |
| PKCS#12 create with a key (600,000 iterations) | 1.4 s | 0.38 s |
| Legacy RC2/3DES PKCS#12 parse | 3.8 ms | 3.6 ms (same code path) |

The RFC 7292 key derivation, which PKCS#12 uses for its MAC and legacy encryption and which neither Web Crypto nor `node:crypto` implements, runs in a 3 KB WebAssembly module (`src/_internal/wasm/pkcs12-kdf`, built from `pkgs/_wasm-helpers/pkcs12`) on every runtime that compiles it synchronously, and in TypeScript elsewhere (Cloudflare Workers). It is 2.7x faster than TypeScript with SHA-1 and 1.5x with SHA-256.

## When to use another import

| Need | Import from | Example |
|---|---|---|
| Sign or verify with a key from a keystore | `Crypto` from `@d4ario0/stdx` | `Crypto.KeyFormat.decode(signer.privateKeyPkcs8, "pkcs8", ...)` |
| Parse, format or match IP addresses and CIDR ranges | `Ip` from `@d4ario0/stdx` | `Ip.contains(Ip.parseNetwork("10.0.0.0/8").getOrThrow(), address)` |
| Fetch CRLs, OCSP responses or time-stamps | `Fetch` from `@d4ario0/stdx` (errors as values), or `fetch` | POST `Ocsp.request(...)` as `application/ocsp-request` |

## Trust

Parsing establishes structure, not trust. `X509.parse` does not verify signatures, and `Pkcs12.identity` requires a unique key match, signing KeyUsage or no KeyUsage, no unhandled critical extensions and a valid date. Pass `revocation: { crls, responses }` to `Chain.validate` to require fresh evidence for every non-anchor certificate. `Csr.verify`, `Cms.verify` and `Tsp.verify` prove who signed, not whether to trust them: validate the returned certificate with `Chain.validate`. Check intended usage and identity separately.

On Workers, build `Chain.trustStore(roots)` and `X509.signatureCache()` once per isolate and pass `ecdsa: "web"`. See the Chain and X509 pages.

## Handling failures

Every reader returns a `Result`. `Cms` reports `Cms.CmsError` and `Tsp` reports `Tsp.TspError`; `Crl` and `Ocsp` report `RevocationError`; `Chain.validate` reports `Chain.ValidationError`. Certificate and keystore failures are a `CryptoError`: inspect `error.reason._tag` for `IntegrityFailed` (wrong password or damaged file), `DecryptionFailed` (cipher failure), `InvalidCertificate`, `InvalidKey`, `UnsupportedAlgorithm` or `InvalidArgument`. `Der` functions return `Der.MalformedDer` with the byte offset of the problem.

## Roadmap

See [ROADMAP.md](ROADMAP.md) for what is planned and what is done.

## Tests

`test/fixtures` holds synthetic keystores. `node test/fixtures/signer.ts` regenerates the `signer/` set: this package makes the keys and certificates, and OpenSSL 3.4 or newer packs them, so the reader tests use another implementation's PKCS#12 encoding. `bench/pkcs12.mjs` compares the TypeScript reader with `NodePkcs12` and OpenSSL's `parsePKCS12`.

## Workers performance

`node bench/workers/run.mjs /path/to/PKITS/certs` bundles the package with esbuild and measures it in local `workerd` without `nodejs_compat`. It needs OpenSSL, pnpm and Linux `/proc`. The RSA chain and CRLs come from PKITS. The trust store has 151 anchors (150 generated Ed25519 roots and the PKITS root). Fast operations run in batches with pre-parsed inputs. These are local numbers on an Intel i7-1165G7, not deployed Cloudflare measurements, and they exclude network time.

| Operation | CPU ms/op | Median ms | p95 ms |
|---|---|---|---|
| X.509 DER parse | 0.32 | 0.16 | 0.25 |
| RSA-2048 verify | 0.14 | 0.10 | 0.18 |
| ECDSA P-256 verify, TypeScript | 1.46 | 1.46 | 1.94 |
| ECDSA P-256 verify, `ecdsa: "web"` | 0.20 | 0.16 | 0.30 |
| ECDSA P-256 verify, cache hit | 0.03 | 0.04 | 0.06 |
| 3-certificate path, 151 anchors as an array | 2.23 | 1.85 | 2.44 |
| Same path, `Chain.trustStore` | 0.40 | 0.31 | 0.64 |
| Same path, trust store and signature cache | 0.15 | 0.14 | 0.21 |
| Path with two CRLs, trust store | 1.07 | 0.74 | 1.52 |
| Path with two CRLs, trust store and cache | 0.38 | 0.34 | 0.53 |
| OCSP ECDSA verify, TypeScript | 1.44 | 1.47 | 2.00 |
| OCSP ECDSA verify, `ecdsa: "web"` | 0.24 | 0.21 | 0.30 |
| PKCS#12 AES-256 identity (2,048 iterations), sync | 8.9 | 8.2 | 10.6 |
| Same, `identityAsync` | 5.8 | 3.8 | 6.7 |
| Legacy RC2/3DES PKCS#12 identity | 15.5 | 14.0 | 18.0 |
| Encrypted PKCS#8 read (600,000 iterations), sync | 809 | 813 | 836 |
| Same, `readPrivateAsync` | 98 | 99 | 103 |
| PKCS#8 encryption (600,000 iterations), sync | 819 | 820 | 847 |
| Same, `encryptPkcs8Async` | 100 | 97 | 115 |

A cold first request (isolate start, module load and fixture setup) took 2.9 ms wall time with a median of 0.8 ms CPU. The benchmark Worker is 112 KiB gzipped, including fixtures. CPU time is read from the `workerd` process and includes request handling overhead, about 0.35 ms per request, spread across each batch.

Run the path validation and revocation subset of [NIST PKITS](https://csrc.nist.gov/CSRC/media/Projects/PKI-Testing/documents/PKITS_data.zip) from this directory after extracting the archive with `certs/` and `crls/` side by side:

```sh
node conformance/pkits.mjs /path/to/certs
```

The runner uses a fixed 2011 validation time and enables SHA-1 for these historical fixtures only. Its 85 path checks cover RSA signatures, dates, distinguished names, key rollover, CA and path length constraints, keyCertSign, name constraints and unknown extensions. Another 38 checks cover CRLs, including revoked intermediates, rollover signers and distribution points. This is not the full suite: DSA, policy processing, delta and indirect CRLs are out of scope.

## License

[Apache-2.0](./LICENSE). Third-party code is vendored under the repo's `pkgs/_internal/` with its license and credited in [NOTICE](./NOTICE).
