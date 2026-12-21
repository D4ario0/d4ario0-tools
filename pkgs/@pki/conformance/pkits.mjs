// Run with node conformance/pkits.mjs /path/to/unpacked/PKITS_data/certs
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Chain, Crl, X509 } from "@d4ario0/pki";

const dir = process.argv[2];
assert.ok(dir, "Pass the unpacked PKITS certs directory");
const files = readdirSync(dir);
const read = file => X509.parse(readFileSync(join(dir, file)));
const root = read("TrustAnchorRootCertificate.crt").getOrThrow();
const intermediates = [];
for (const file of files.filter(file => file.endsWith("Cert.crt"))) {
  const parsed = read(file);
  if (file === "BadSignedCACert.crt") assert.equal(parsed.ok, false);
  else intermediates.push(parsed.getOrThrow());
}

// PKITS 4.1 (RSA), 4.2, 4.3, 4.5 (valid rollovers), 4.6, 4.7 (keyCertSign), 4.13 and 4.16.
// Invalid rollover cases 4.5.2 and 4.5.5 require CRLs, not just path validation.
const groups = [
  /CertificatePath|(?:CA|EE)Signature|notBefore|notAfter/,
  /NameChaining|NameUIDs|RFC3280|UTF8String/,
  /^ValidBasicSelfIssued(NewWithOld|OldWithNew)/,
  /basicConstraints|cAFalse|pathLenConstraint|keyCertSign|keyUsageNotCriticalTest/,
  /nameConstraints|Unknown.*CertificateExtension/,
];
const cases = files.filter(file => /^(?:Invalid|Valid).*EE\.crt$/.test(file) && groups.some(group => group.test(file)));
assert.equal(cases.length, 85, "Expected the NIST PKITS 2011 certificate set");
for (const file of cases) {
  test(file, async () => {
    const leaf = read(file).getOrThrow();
    const result = await Chain.validate(leaf, {
      trustAnchors: [root], intermediates, now: Date.UTC(2011, 3, 15) / 1000, allowSha1: true,
    });
    assert.equal(result.ok, file.startsWith("Valid"), result.error?.message);
  });
}

// PKITS 4.4 direct CRLs, 4.5 revoked rollover targets and 4.7 cRLSign.
// Check the specific failure: an unrelated path-building failure must not pass a negative case.
const revocation = [
  ["InvalidMissingCRLTest1", "RevocationUnknown"],
  ["InvalidRevokedCATest2", "Revoked", "GoodCA", "RevokedsubCA"],
  ["InvalidRevokedEETest3", "Revoked", "GoodCA"],
  ["InvalidBadCRLSignatureTest4", "RevocationUnknown", "BadCRLSignatureCA"],
  ["InvalidBadCRLIssuerNameTest5", "RevocationUnknown", "BadCRLIssuerNameCA"],
  ["InvalidWrongCRLTest6", "RevocationUnknown", "WrongCRLCA"],
  ["ValidTwoCRLsTest7", undefined, "TwoCRLsCABad", "TwoCRLsCAGood"],
  ["InvalidUnknownCRLEntryExtensionTest8", "RevocationUnknown", "UnknownCRLEntryExtensionCA"],
  ["InvalidUnknownCRLExtensionTest9", "RevocationUnknown", "UnknownCRLExtensionCA"],
  ["InvalidUnknownCRLExtensionTest10", "RevocationUnknown", "UnknownCRLExtensionCA"],
  ["InvalidOldCRLnextUpdateTest11", "RevocationUnknown", "OldCRLnextUpdateCA"],
  ["Invalidpre2000CRLnextUpdateTest12", "RevocationUnknown", "pre2000CRLnextUpdateCA"],
  ["ValidGeneralizedTimeCRLnextUpdateTest13", undefined, "GeneralizedTimeCRLnextUpdateCA"],
  ["ValidLongSerialNumberTest16", undefined, "LongSerialNumberCA"],
  ["ValidLongSerialNumberTest17", undefined, "LongSerialNumberCA"],
  ["InvalidLongSerialNumberTest18", "Revoked", "LongSerialNumberCA"],
  ["ValidBasicSelfIssuedOldWithNewTest1", undefined, "BasicSelfIssuedNewKeyCA"],
  ["InvalidBasicSelfIssuedOldWithNewTest2", "Revoked", "BasicSelfIssuedNewKeyCA"],
  ["ValidBasicSelfIssuedNewWithOldTest3", undefined, "BasicSelfIssuedOldKeyCA", "BasicSelfIssuedOldKeySelfIssuedCert"],
  ["ValidBasicSelfIssuedNewWithOldTest4", undefined, "BasicSelfIssuedOldKeyCA", "BasicSelfIssuedOldKeySelfIssuedCert"],
  ["InvalidBasicSelfIssuedNewWithOldTest5", "Revoked", "BasicSelfIssuedOldKeyCA", "BasicSelfIssuedOldKeySelfIssuedCert"],
  ["ValidBasicSelfIssuedCRLSigningKeyTest6", undefined, "BasicSelfIssuedCRLSigningKeyCA", "BasicSelfIssuedCRLSigningKeyCRLCert"],
  ["InvalidBasicSelfIssuedCRLSigningKeyTest7", "Revoked", "BasicSelfIssuedCRLSigningKeyCA", "BasicSelfIssuedCRLSigningKeyCRLCert"],
  ["ValiddistributionPointTest1", undefined, "distributionPoint1CA"],
  ["InvaliddistributionPointTest2", "Revoked", "distributionPoint1CA"],
  ["InvaliddistributionPointTest3", "RevocationUnknown", "distributionPoint1CA"],
  ["ValiddistributionPointTest4", undefined, "distributionPoint1CA"],
  ["ValiddistributionPointTest5", undefined, "distributionPoint2CA"],
  ["InvaliddistributionPointTest6", "Revoked", "distributionPoint2CA"],
  ["ValiddistributionPointTest7", undefined, "distributionPoint2CA"],
  ["InvaliddistributionPointTest8", "RevocationUnknown", "distributionPoint2CA"],
  ["InvaliddistributionPointTest9", "RevocationUnknown", "distributionPoint2CA"],
  ["ValidNoissuingDistributionPointTest10", undefined, "NoissuingDistributionPointCA"],
  ["InvalidonlyContainsUserCertsTest11", "RevocationUnknown", "onlyContainsUserCertsCA"],
  ["InvalidonlyContainsCACertsTest12", "RevocationUnknown", "onlyContainsCACertsCA"],
  ["ValidonlyContainsCACertsTest13", undefined, "onlyContainsCACertsCA"],
  ["InvalidkeyUsageCriticalcRLSignFalseTest4", "RevocationUnknown", "keyUsageCriticalcRLSignFalseCA"],
  ["InvalidkeyUsageNotCriticalcRLSignFalseTest5", "RevocationUnknown", "keyUsageNotCriticalcRLSignFalseCA"],
];
for (const [name, expected, ...lists] of revocation) {
  test(name, async () => {
    const crls = [];
    for (const list of ["TrustAnchorRoot", ...lists]) {
      const parsed = Crl.parse(readFileSync(join(dir, "..", "crls", list + "CRL.crl")));
      if (list === "BadCRLSignatureCA") assert.equal(parsed.error?.reason, "Malformed");
      else if (list.startsWith("UnknownCRL")) assert.equal(parsed.error?.reason, "Unsupported");
      else crls.push(parsed.getOrThrow());
    }
    const leaf = read(name + "EE.crt").getOrThrow();
    const result = await Chain.validate(leaf, {
      trustAnchors: [root], intermediates, now: Date.UTC(2011, 3, 15) / 1000, allowSha1: true, revocation: { crls },
    });
    assert.equal(result.error?.reason, expected);
    if (expected === "Revoked") assert.equal(result.error.depth, name === "InvalidRevokedCATest2" ? 1 : 0);
  });
}
