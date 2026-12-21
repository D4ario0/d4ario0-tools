/**
 * Build and validate a certificate path to an explicit trust anchor, without network access.
 * Revocation checking is opt-in. Hostname and policy checks stay with the caller.
 *
 * @example
 * ```ts
 * import { Chain, X509 } from "@d4ario0/pki";
 *
 * async function check(leaf: X509.Certificate, root: X509.Certificate) {
 *   const path = await Chain.validate(leaf, { trustAnchors: [root] });
 *   if (!path.ok) console.warn(path.error.reason);
 *   return path.ok;
 * }
 * ```
 * @module
 */
import { equals } from "@d4ario0/stdx/Bytes";
import { Result, type AsyncResult } from "@d4ario0/stdx/Result";
import { TaggedError } from "@d4ario0/stdx/Data/TaggedErrors";
import * as Crl from "./Crl.ts";
import * as Ocsp from "./Ocsp.ts";
import * as X509 from "./X509.ts";
import type { Certificate } from "./X509.ts";
import { Oid } from "./_internal/oid.ts";
import { nameChecks } from "./_internal/names.ts";

/** Offline revocation evidence. Both policies reject authenticated revocations. */
export interface RevocationOptions {
  /** Hard fail (default) requires conclusive evidence for every non-anchor certificate. */
  readonly mode?: "hard-fail" | "soft-fail";
  /** Parsed CRLs from any source. Each is authenticated and scoped before use. */
  readonly crls?: readonly Crl.List[];
  /** Parsed OCSP responses. Each is authenticated against the certificate's issuer or a delegated responder. */
  readonly responses?: readonly Ocsp.Response[];
  /** Optional stricter age limit in seconds, measured from thisUpdate. */
  readonly maxAge?: number;
  /** Require this nonce on supplied OCSP responses. */
  readonly nonce?: Uint8Array;
  /** Additional OCSP signer candidates, not trust anchors. */
  readonly responders?: readonly Certificate[];
}

/**
 * Trust anchors indexed by subject name once, to reuse across validations. Immutable: build a
 * new store with {@link trustStore} when the anchors change.
 */
export interface TrustStore {
  /** The trusted certificates, frozen. */
  readonly anchors: readonly Certificate[];
}

const indexes = new WeakMap<TrustStore, { byName: ReadonlyMap<string, readonly Certificate[]>; members: ReadonlySet<Certificate> }>();

function index(certificates: Iterable<Certificate>, skip?: ReadonlySet<Certificate>) {
  const names = nameChecks(), byName = new Map<string, Certificate[]>();
  for (const cert of certificates) {
    if (skip?.has(cert)) continue;
    const name = names.key(cert.subjectDer);
    if (!name) continue;
    const list = byName.get(name) ?? [];
    if (!list.includes(cert)) list.push(cert);
    byName.set(name, list);
  }
  return byName;
}

/**
 * Index trust anchors by subject name for reuse, for example once per Worker isolate. The list is
 * copied, so later changes to the array do not affect the store.
 *
 * @example
 * ```ts
 * function validator(roots: X509.Certificate[]) {
 *   const store = Chain.trustStore(roots);
 *   return (leaf: X509.Certificate) => Chain.validate(leaf, { trustAnchors: store });
 * }
 * ```
 * @category construction
 */
export function trustStore(anchors: readonly Certificate[]): TrustStore {
  const copy = Object.freeze([...anchors]);
  const store: TrustStore = Object.freeze({ anchors: copy });
  indexes.set(store, { byName: index(copy), members: new Set(copy) });
  return store;
}

/** Inputs for one path search. Supply unmodified certificates from X509.parse. */
export interface Options extends X509.VerifyOptions {
  /** Trusted CA certificates, never taken from the peer's chain, or a prebuilt {@link trustStore}. */
  readonly trustAnchors: readonly Certificate[] | TrustStore;
  /** Untrusted issuer candidates, in any order. */
  readonly intermediates?: readonly Certificate[];
  /** Unix seconds. Defaults to the current time, sampled once. */
  readonly now?: number;
  /** Omit to skip revocation checks. No network requests are made. */
  readonly revocation?: RevocationOptions;
}

/**
 * Why the path failed. `depth` is zero for the target, one for its issuer, and so on.
 * @category errors
 */
export class ValidationError extends TaggedError("Chain.ValidationError")<{
  message: string;
  depth: number;
  reason: "InvalidTime" | "NotYetValid" | "Expired" | "Untrusted" | "NotCA" | "KeyUsage" |
    "PathLength" | "NameConstraints" | "CriticalExtension" | "Signature" | "SearchLimit" | "Revoked" | "RevocationUnknown";
  cause?: unknown;
}> {}

function failure(reason: ValidationError["reason"], depth: number, cause?: unknown) {
  return new ValidationError({ message: `Certificate path failed at depth ${depth}: ${reason}`, reason, depth, cause });
}

// Parsing a policy or a QC statement does not implement its semantics.
const unsupported = new Set<string>([Oid.certificatePolicies, Oid.qcStatements, Oid.crlDistributionPoints]);

type Path = readonly Certificate[];

/**
 * Return the first valid path, target first and trust anchor last. Try anchors before intermediates
 * and backtrack on failed signatures or constraints. An anchor supplies a trusted name and key:
 * its self-signature and dates are not checked, but explicit CA restrictions are enforced.
 *
 * @returns The path or a `ValidationError` with the reason and depth if the time is invalid or no path passes validation.
 * @example
 * ```ts
 * async function check(leaf: X509.Certificate, root: X509.Certificate) {
 *   const path = await Chain.validate(leaf, { trustAnchors: [root] });
 *   if (!path.ok) console.warn(path.error.reason, path.error.depth);
 *   return path.ok;
 * }
 * ```
 * @category verification
 */
export const validate: (leaf: Certificate, options: Options) => AsyncResult<readonly Certificate[], ValidationError> =
  /* @__PURE__ */ Result.fn(async function* validate(leaf: Certificate, options: Options) {
    const { now = Date.now() / 1000, trustAnchors, intermediates = [] } = options;
    if (!Number.isFinite(now)) return Result.error(failure("InvalidTime", 0));
    const names = nameChecks();
    const store = Array.isArray(trustAnchors) ? undefined : indexes.get(trustAnchors as TrustStore);
    if (!Array.isArray(trustAnchors) && !store) return Result.error(failure("Untrusted", 0));
    const anchorIndex = store?.byName ?? index(trustAnchors as readonly Certificate[]);
    const trusted = store?.members ?? new Set(trustAnchors as readonly Certificate[]);
    // Peer-supplied intermediates stay local to this validation.
    const local = index(intermediates, trusted);
    const issuers = {
      get: (name: string | undefined) => name === undefined ? undefined
        : [...(anchorIndex.get(name) ?? []), ...(local.get(name) ?? [])],
    };
    const selfIssued = (cert: Certificate) => names.key(cert.subjectDer) === names.key(cert.issuerDer);
    function check(cert: Certificate, path: Path, anchor: boolean) {
      const depth = path.length;
      if (cert.unhandledCritical.length || cert.extensions.some(ext => ext.critical && unsupported.has(ext.oid)))
        return failure("CriticalExtension", depth);
      if (!anchor) {
        if (now < cert.notBefore) return failure("NotYetValid", depth);
        if (now > cert.notAfter) return failure("Expired", depth);
      }
      if (cert.nameConstraints && !cert.basicConstraints?.ca) return failure("NotCA", depth);
      if (!depth) return;
      if (!(cert.basicConstraints?.ca ?? anchor)) return failure("NotCA", depth);
      if (cert.keyUsage && !cert.keyUsage.includes("keyCertSign")) return failure("KeyUsage", depth);
      // Self-issued rollover certificates do not consume pathLen or inherit name checks.
      let below = 0;
      for (const [i, child] of path.entries()) {
        if (i && selfIssued(child)) continue;
        if (i) below++;
        if (cert.nameConstraints && !names.permits(child, cert.nameConstraints))
          return failure(names.exhausted() ? "SearchLimit" : "NameConstraints", i);
      }
      if (below > (cert.basicConstraints?.pathLength ?? Infinity)) return failure("PathLength", depth);
    }

    const policy = options.revocation;
    const settings = {
      now, maxAge: policy?.maxAge, provider: options.provider, allowSha1: options.allowSha1, ecdsa: options.ecdsa, cache: options.cache,
    };
    const verified = new Map<Certificate, Map<Crl.List, boolean>>();
    async function authentic(list: Crl.List, signer: Certificate) {
      const cache = verified.get(signer) ?? new Map<Crl.List, boolean>();
      verified.set(signer, cache);
      if (!cache.has(list)) {
        const result = await Crl.verify(list, signer, settings);
        cache.set(list, result.ok && result.value);
      }
      return cache.get(list);
    }

    // Across a rollover use only keys on the validated path or a directly certified cRLSign key.
    // A separate signing key needs independent, fresh evidence from its issuer, never its own CRL.
    async function authorizedList(list: Crl.List, path: Path, index: number) {
      const issuer = path[index];
      for (let i = index; i < path.length; i++) {
        if (await authentic(list, path[i])) return true;
        if (!selfIssued(path[i])) break;
      }
      for (const signer of issuers.get(names.key(issuer.subjectDer)) ?? []) {
        if (path.includes(signer) || !selfIssued(signer) || !signer.keyUsage?.includes("cRLSign") || check(signer, [], false)) continue;
        if (++attempts > 256) return false;
        if (!await authentic(list, signer)) continue;
        const signed = await X509.verify(signer, issuer, settings);
        if (!signed.ok || !signed.value) continue;
        let good = false;
        for (const evidence of policy?.crls ?? []) {
          if (evidence === list || !Crl.appliesTo(evidence, signer) || !await authentic(evidence, issuer)) continue;
          if (Crl.lookup(evidence, signer.serialNumber)) return false;
          good = true;
        }
        if (good) return true;
      }
      return false;
    }

    // First establish the path, then check from the anchor down. Never check the anchor itself.
    async function revocation(path: Path) {
      if (!policy) return;
      for (let depth = path.length - 2; depth >= 0; depth--) {
        const cert = path[depth], issuer = path[depth + 1];
        let good = false;
        for (const response of policy.responses ?? []) {
          const result = await Ocsp.verify(response, cert, issuer, { ...settings, nonce: policy.nonce, responders: policy.responders });
          if (!result.ok) continue;
          if (result.value.status === "revoked") return failure("Revoked", depth);
          if (result.value.status === "good") good = true;
        }
        for (const list of policy.crls ?? []) {
          if (!Crl.appliesTo(list, cert)) continue;
          const authorized = await authorizedList(list, path, depth + 1);
          if (attempts > 256) return failure("SearchLimit", depth);
          if (!authorized) continue;
          if (Crl.lookup(list, cert.serialNumber)) return failure("Revoked", depth);
          good = true;
        }
        if (!good && policy.mode !== "soft-fail") return failure("RevocationUnknown", depth);
      }
    }

    let attempts = 0;
    async function search(path: Path): Promise<Result<Path, ValidationError>> {
      const depth = path.length, child = path[depth - 1];
      const candidates = issuers.get(names.key(child.issuerDer)) ?? [];
      let best = failure("Untrusted", depth - 1);
      for (const issuer of candidates) {
        if (++attempts > 256) return Result.error(failure("SearchLimit", depth));
        if (path.some(cert => cert === issuer || equals(cert.tbs, issuer.tbs))) continue;
        if (depth >= 16) return Result.error(failure("SearchLimit", depth));
        const anchor = trusted.has(issuer);
        let error = check(issuer, path, anchor);
        if (!error) {
          const signature = await X509.verify(child, issuer, options);
          if (!signature.ok || !signature.value) error = failure("Signature", depth - 1, signature.error);
          else {
            const next = [...path, issuer];
            if (anchor) {
              error = await revocation(next);
              if (!error) return Result.ok(next);
            } else {
              const result = await search(next);
              if (result.ok) return result;
              error = result.error;
            }
          }
        }
        if (attempts > 256 || names.exhausted()) return Result.error(error);
        if (best.reason !== "Revoked" && (error.reason === "Revoked" || best.reason === "Untrusted" || error.depth > best.depth)) best = error;
      }
      return Result.error(best);
    }
    const error = check(leaf, [], false);
    return error ? Result.error(error) : search([leaf]);
  });
