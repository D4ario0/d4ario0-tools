import * as Hex from "@d4ario0/stdx/Encoding/Hex";
import * as Utf16 from "@d4ario0/stdx/Encoding/Utf16";
import * as Utf8 from "@d4ario0/stdx/Encoding/Utf8";
import { Result } from "@d4ario0/stdx/Result";
import * as Ip from "@d4ario0/stdx/Net/Ip";
import * as Der from "../Der.ts";
import type { Certificate, GeneralName, NameConstraints } from "../X509.ts";
import { sequence } from "./asn1.ts";

// Keep RDN boundaries and attribute types. A rendered DN can contain escaped separators.
const directory = Result.fn(function* (bytes: Uint8Array) {
  const rdns: string[] = [], emails: string[] = [];
  for (const set of yield* Der.parse(bytes).flatMap(Der.children)) {
    const attributes: string[] = [];
    for (const item of yield* Der.children(set)) {
      const [type, value] = yield* sequence(item, 2);
      const oid = yield* Der.oid(type);
      let encoded = "#" + Hex.encode(value.raw);
      if (oid === "1.2.840.113549.1.9.1")
        emails.push(yield* Utf8.decode(value.content).mapError(() => new Der.MalformedDer({ offset: value.offset, message: "Invalid emailAddress" })));
      // Unknown attribute matching rules fall back to exact DER equality.
      if ((/^2\.5\.4\.(3|4|5|6|7|8|9|10|11|12|41|42|43|44|46|65)$/.test(oid) ||
        oid === "0.9.2342.19200300.100.1.25") && [12, 19, 22, 30].includes(value.tag)) {
        const decoded = value.tag === 30 ? Utf16.decode(value.content, { endian: "be", keepBom: true }) : Utf8.decode(value.content, { keepBom: true });
        if (decoded.ok) encoded = "=" + decoded.value.normalize("NFKC").trim().replace(/ +/g, " ").toLowerCase();
      }
      attributes.push(oid + encoded);
    }
    rdns.push(JSON.stringify(attributes.sort()));
  }
  return Result.ok({ rdns, emails });
});

// X509.parse writes canonical addresses and ranges. Anything else cannot be evaluated.
function inNetwork(ip: string, range: string) {
  const address = Ip.parse(ip), network = Ip.parseNetwork(range);
  return address.ok && network.ok ? Ip.contains(network.value, address.value) : undefined;
}

const domain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

// Undefined means the name cannot be evaluated, including under an excluded subtree.
function hostMatches(name: string, base: string, dns: boolean) {
  const host = name.toLowerCase(), suffix = base.toLowerCase();
  const subdomains = suffix.startsWith(".");
  if (!domain.test(host) || !domain.test(subdomains ? suffix.slice(1) : suffix)) return undefined;
  return subdomains ? host.endsWith(suffix) : host === suffix || (dns && host.endsWith("." + suffix));
}

function mailbox(value: string) {
  return /^([^@\s]+)@([^@\s]+)$/.exec(value);
}

/** Per-search cache and work budget, shared across alternate paths. */
export function nameChecks() {
  const cache = new Map<Uint8Array, { rdns: string[]; emails: string[] }>();
  function read(bytes: Uint8Array) {
    const known = cache.get(bytes);
    if (known) return known;
    const parsed = directory(bytes);
    if (!parsed.ok) return undefined;
    cache.set(bytes, parsed.value);
    return parsed.value;
  }
  function matches(name: GeneralName, base: GeneralName, excluded: boolean): boolean | undefined {
    if (name.type === "directory" && base.type === "directory") {
      const subject = read(name.der), subtree = read(base.der);
      if (subject && subtree) return subtree.rdns.every((rdn, i) => subject.rdns[i] === rdn);
    }
    if (name.type === "ip" && base.type === "ip") return inNetwork(name.value, base.value);
    if (name.type === "dns" && base.type === "dns") {
      if (!name.value.startsWith("*.")) return hostMatches(name.value, base.value, true);
      // Every wildcard expansion must be permitted; even one excluded expansion disqualifies it.
      const suffix = name.value.slice(2).toLowerCase(), rule = base.value.toLowerCase();
      if (excluded && !rule.startsWith(".") && rule.slice(rule.indexOf(".") + 1) === suffix) return true;
      return hostMatches(suffix, rule.startsWith(".") ? rule.slice(1) : rule, true);
    }
    if (name.type === "uri" && base.type === "uri") {
      const host = /^[a-z][a-z0-9+.-]*:\/\/(?:[^/?#@\\\s]*@)?([^:/?#@\\\s]+)(?::\d+)?(?:[/?#]|$)/i.exec(name.value)?.[1];
      if (host && !/^[\d.]+$/.test(host)) return hostMatches(host, base.value, false);
    }
    if (name.type === "email" && base.type === "email") {
      const email = mailbox(name.value), constraint = mailbox(base.value);
      if (!email || (constraint ? constraint[2].startsWith(".") : base.value.includes("@"))) return undefined;
      const host = hostMatches(email[2], constraint?.[2] ?? base.value, false);
      return host && (!constraint || email[1] === constraint[1]);
    }
  }

  let remaining = 100_000;
  function permits(cert: Certificate, constraints: NameConstraints) {
    const subject = read(cert.subjectDer);
    if (!subject) return false;
    const names: GeneralName[] = [...(cert.subjectAltName ?? [])];
    if (subject.rdns.length) names.push({ type: "directory", value: cert.subject, der: cert.subjectDer });
    if (!cert.subjectAltName) for (const value of subject.emails) names.push({ type: "email", value });
    const { permitted, excluded } = constraints;
    remaining -= (permitted.length + excluded.length) * (names.length + 1);
    if (remaining < 0) return false;
    for (const bases of [permitted, excluded]) {
      if (bases.some(base => !["dns", "email", "uri", "ip", "directory"].includes(base.type))) return false;
      for (const name of names) {
        let restricted = false, found = false;
        for (const base of bases) {
          if (base.type !== name.type) continue;
          restricted = true;
          const match = matches(name, base, bases === excluded);
          if (match === undefined || (match && bases === excluded)) return false;
          if (match) found = true;
        }
        if (bases === permitted && restricted && !found) return false;
      }
    }
    return true;
  }
  return { permits, exhausted: () => remaining < 0, key: (der: Uint8Array) => JSON.stringify(read(der)?.rdns) };
}
