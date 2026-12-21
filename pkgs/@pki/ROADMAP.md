# @d4ario0/pki roadmap

> Carried over from `@modus.ts/pki`. Entries below refer to modus package names: `@modus.ts/crypto` is now std `Crypto` plus pki's internal synchronous primitives on noble, `@modus.ts/net` and `@modus.ts/http` are now std `Net` and `Http`.

Goal: a well-rounded PKI library in pure TypeScript, built on `@modus.ts/crypto`. The scope was
drawn from [PKI.js](https://github.com/PeculiarVentures/PKI.js) and
[forge](https://github.com/digitalbazaar/forge), keeping Modus conventions: functions over readonly
plain data, typed `Result` errors, bounded parsing and no class hierarchy.

Status: ✅ done · 🚧 in progress · ⬜ not started

| # | Step | Status |
|---|---|---|
| 1 | Foundation: DER writer and PEM | ✅ |
| 2 | Keys beyond RSA | ✅ |
| 3 | Complete X.509 and signature verification | ✅ |
| 4 | Chain validation | ✅ |
| 5 | Revocation: CRL and OCSP | ✅ |
| 6 | Creating CSRs, certificates and PKCS#12 | ✅ |
| 7 | CMS / PKCS#7 SignedData | ✅ |
| 8 | RFC 3161 timestamps | ✅ |
| 9 | Workers performance | ✅ |

Recommended order: 1–4 first, which makes the package complete for reading and verifying. Then 7
(CMS) for document signing, then 5 (revocation). Steps 6 and 8 come last.

## 1. Foundation ✅

Nothing that creates or re-signs data can be built without encoding.

- [x] `Asn1` value builders and `Der.encode`: canonical DER, one `Result` with the path of the
  first invalid value, `Asn1.raw` to embed parsed elements unchanged.
- [x] `Pem`: `decode` by label, `decodeAll` for bundles, `encode` with 64-column lines; rejects
  RFC 1421 headers.
- [x] `X509.parse` reads PEM through `Pem`.
- [x] Fixed `Base64.decode` in `modus.ts` to require padding, as documented.

## 2. Keys beyond RSA ✅

- [x] `@modus.ts/crypto`: `Sync.Signature` (Ed25519, ECDSA P-256/384/521) and `Sync.KeyAgreement`
  (X25519, ECDH) on `@noble/curves`, interoperable with Node, OpenSSL and Web Crypto.
- [x] `Key`: read and write SPKI, PKCS#8 and encrypted PKCS#8 (PBES2) for RSA, RSA-PSS,
  EC P-256/384/521, Ed25519 and X25519. Also read PKCS#1 and SEC1.
- [x] Validate EC points on import, decompress compressed points, derive a missing SEC1 public key.
- [x] `Key.matches` for every key type, to pair a private key with its certificate.
- [x] `Pkcs12.identity` selects EC and Ed25519 signers, not only RSA.

## 3. Complete X.509 ✅

Reference: PKI.js `Certificate`, `Extension`, `ExtensionValueFactory` and its extension types.

- [x] Extensions: BasicConstraints, ExtKeyUsage, SubjectAltName (`GeneralName`),
  Authority/Subject KeyIdentifier, CRLDistributionPoints, AuthorityInfoAccess,
  CertificatePolicies, NameConstraints, QCStatements.
- [x] Raw extension list with critical flags. Report unhandled critical extensions and reject those certificates during identity selection.
- [x] EC and Ed25519 subject keys, not only RSA.
- [x] `X509.verify(certificate, issuer)`: async through Web Crypto (needed for RSA); ECDSA DER
  signatures and RSA-PSS parameters.

## 4. Chain validation ✅

Reference: PKI.js `CertificateChainValidationEngine`, forge `verifyCertificateChain`.

- [x] Path building from a trust store and intermediates.
- [x] RFC 5280 basic path validation: validity, name chaining, BasicConstraints and pathLen,
  `keyCertSign`, NameConstraints, signatures.
- Policy processing remains out of scope.
- [x] Conformance: 85 NIST PKITS cases for supported algorithms and basic path validation (see README).

## 5. Revocation ✅

Reference: PKI.js `CertificateRevocationList`, `OCSPRequest`, `OCSPResponse`, `BasicOCSPResponse`.

- [x] CRL parsing, signature check and revocation lookup.
- [x] OCSP: build requests, parse and verify responses. Fetching stays with the caller (`@modus.ts/http`).
- [x] Optional hard-fail and soft-fail chain checks, OpenSSL interoperability and 38 PKITS revocation checks.
- Scope: direct CRLs. Indirect, delta and reason-partitioned CRLs are not supported.

## 6. Creating things ✅

Reference: PKI.js `CertificationRequest`, forge `x509.js` and `pkcs12.js`.

- [x] `Key.generate` for RSA (Web Crypto), EC, Ed25519 and X25519.
- [x] CSR (PKCS#10): `Csr.create`, `Csr.parse` with requested extensions and other attributes, `Csr.verify`.
- [x] Certificate builder: `X509.create` for self-signed roots and small internal CAs, with RSA PKCS#1 v1.5,
  RSA-PSS, ECDSA and Ed25519 signers, automatic key identifiers, random serials and issuer checks.
- [x] PKCS#12 export: `Pkcs12.create` with PBES2 AES-256-CBC and an HMAC-SHA256 MAC, read by OpenSSL and Node.
- [x] `test/fixtures/signer.ts` makes the signer keys and certificates in TypeScript and lets OpenSSL pack the PFX files.
- Not offered: legacy 3DES/RC2 PKCS#12 output, CRL and OCSP response signing.

## 7. CMS / PKCS#7 ✅

Reference: PKI.js `SignedData`, `SignerInfo`; forge `pkcs7.js`.

- [x] `Cms.parse`, `Cms.verify` and `Cms.sign`: attached and detached (`.p7s`) SignedData, DER and streamed BER,
  RSA, RSA-PSS, ECDSA and Ed25519 signers, multiple signers, signatures with and without signed attributes.
- [x] CAdES-BES basics: contentType, messageDigest, signingTime and ESS signingCertificateV2 written and checked
  (`cades: true` requires the ESS attribute). OpenSSL `cms -verify -cades` accepts our output.
- [x] `.p7b` certificate bundles: `Cms.bundle` and `Cms.parse`, interoperable with `openssl crl2pkcs7` and `pkcs7`.
- [x] `X509.Certificate.der` holds the complete certificate.
- [ ] `EnvelopedData` (encryption to a certificate) later, if needed.
- Not interpreted: counter-signatures, unsigned attributes beyond keeping their DER, attribute certificates.

## 8. Timestamps ✅

Reference: PKI.js `TimeStampReq`, `TimeStampResp`, `TSTInfo`.

- [x] `Tsp.request`/`parseRequest`, `parseResponse`/`parseToken`, `verify` and `verifyResponse`: imprint, nonce,
  policy, certReq, ESS signing certificate, critical timeStamping EKU and validity at the stated time, fractional
  genTime and accuracy. Interoperable with `openssl ts` in both directions.
- [x] `Tsp.respond`: a small TSA answering requests with granted responses.
- [x] CAdES-T: `Tsp.attach` adds a signature time-stamp token to a CMS signer, `Tsp.signatureTimestamps` reads them,
  and `Chain.validate(..., { now: stamp.time })` validates the signer at the proven time.
- Not done: XAdES and PAdES containers, archive time-stamps (CAdES-A), automatic revocation evidence collection.

## 9. Workers performance ✅

- [x] Asynchronous Web Crypto PBKDF2: `Key.readPrivateAsync`, `Key.encryptPkcs8Async`, `Pkcs12.parseAsync`,
  `Pkcs12.identityAsync` and `Pkcs12.createAsync`. The synchronous paths and iteration limits are unchanged.
  The RFC 7292 MAC KDF has no Web Crypto equivalent; it runs in a 3 KB WebAssembly module (TypeScript where unavailable).
- [x] `ecdsa: "web"` verification for certificates, CRLs, OCSP, CMS and time-stamps, tested against the
  TypeScript path for high-S, malformed and out-of-range signatures on P-256, P-384 and P-521.
- [x] `Chain.trustStore`: immutable, indexed trust anchors reused across requests. Intermediates stay local.
- [x] `X509.signatureCache`: a bounded LRU of valid signatures shared by every verifier. Freshness,
  `nextUpdate`, `maxAge` and nonces are rechecked on each call; nonce-bound OCSP responses are never cached.
- [x] `bench/workers/run.mjs`: local `workerd` cold and warm CPU, median and p95. Results are in the README.
- Not done: measurements on deployed Workers, which need a Cloudflare account. Local numbers exclude network time.

## Not taking

- Primitives (AES, DES, RC2, SHA, HMAC, PBKDF2, RSA, PRNG, big integers): `@modus.ts/crypto` covers
  them, and 3DES/RC2 stay internal to PKCS#12.
- forge networking and utilities (TLS, HTTP, XHR, sockets, logging, base-N).
- PKI.js `PkiObject`/`Schema` class hierarchy and `CryptoEngine`: we use functions, plain data and a
  provider parameter.
- noble-curves `der.ts`, `webcrypto.ts`, secp256k1, BLS, BN254, FROST, OPRF, Poseidon, hash-to-curve.
  Ed448 can be added later if needed.
- Niche formats: attribute certificates, Certificate Transparency SCTs, EnvelopedData recipient variants.

## Rules for every step

- Take ideas, test vectors and fixtures, not code. PKI.js is BSD-3; forge is BSD-3/GPL. Credit any
  direct port in `THIRD_PARTY.md`.
- Test against OpenSSL, Node and published vectors, not only against ourselves.
- Nothing has shipped: rename and restructure freely, with no compatibility shims.
