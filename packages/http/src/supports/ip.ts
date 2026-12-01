import { isIP } from "node:net"

/**
 * The eight 16-bit groups of a valid IPv6 address (zone id already removed), an embedded IPv4 counting as two groups
 * (docs/v1/http.md › Request.ip()). `isIP()` has accepted the address: the `::` shorthand is expanded, and each group
 * parses as hex.
 */
export const hextets = (ip: string): number[] => {
  const groups = (part: string) =>
    part === ""
      ? []
      : part.split(":").flatMap((group) => {
          if (!group.includes(".")) return [Number.parseInt(group, 16)];
          const [a, b, c, d] = group.split(".").map(Number) as [number, number, number, number];
          return [(a << 8) | b, (c << 8) | d];
        });
  const [head = "", tail] = ip.split("::");
  const left = groups(head);
  const right = tail === undefined ? [] : groups(tail);
  return [...left, ...Array<number>(8 - left.length - right.length).fill(0), ...right];
};

/** The IPv4 address two 16-bit groups carry, as `a.b.c.d`. */
export const ipv4FromHextets = (high: number, low: number): string => [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");

/** The IPv4 address an IPv4-mapped IPv6 address (`::ffff:203.0.113.7`, any case) carries. */
const mappedIpv4 = (groups: readonly number[]): string | undefined =>
  groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff
    ? ipv4FromHextets(groups[6]!, groups[7]!)
    : undefined;

/**
 * The canonical RFC 5952 form of an IPv6 address's eight groups: lowercase, no leading zero in a group, and the first
 * longest run of two or more zero groups written `::` (a single zero group is never shortened).
 */
export const canonicalIpv6 = (groups: readonly number[]): string => {
  let runStart = -1;
  let runLength = 0;
  for (let i = 0; i < groups.length; ) {
    if (groups[i] !== 0) {
      i++;
      continue;
    }
    let end = i;
    while (end < groups.length && groups[end] === 0) end++;
    if (end - i > runLength) {
      runStart = i;
      runLength = end - i;
    }
    i = end;
  }
  if (runLength < 2) return groups.map((group) => group.toString(16)).join(":");
  const before = groups.slice(0, runStart).map((group) => group.toString(16)).join(":");
  const after = groups.slice(runStart + runLength).map((group) => group.toString(16)).join(":");
  return `${before}::${after}`;
};

/** The text without an IPv6 zone id (`fe80::1%eth0`, `fe80::1%3`): the scope is not part of the address. */
const withoutZone = (address: string): string => {
  const zone = address.indexOf("%");
  return zone === -1 ? address : address.slice(0, zone);
};

/**
 * The answer for text `isIP` accepted: an IPv4 address as written, an IPv6 one as the IPv4 address a mapped form
 * carries.
 */
const normalizeVersion = (address: string, version: 4 | 6): string => {
  const plain = withoutZone(address);
  return version === 4 ? plain : mappedIpv4(hextets(plain)) ?? plain;
};

/**
 * An address the registered `getConnInfo` returned, normalized (docs/v1/http.md › Request.ip()), or `undefined` when it
 * is not one: no string, an empty string, or something that is not an IPv4/IPv6 address. An IPv6 zone id (`fe80::1%eth0`,
 * a link-local address on one interface) is stripped, and an IPv4-mapped IPv6 address (`::ffff:203.0.113.7`, any case,
 * as Node's dual-stack listener reports an IPv4 client) becomes that IPv4 address. A zone id is a scope on an IPv6
 * literal only, and `isIP` accepts it only there and only non-empty: `203.0.113.7%junk` and `fe80::1%` are no address at
 * all, so a forwarded zone suffix on an IPv4 address is an invalid hop instead of the IPv4 address before the `%`.
 * Text that is not an address is `undefined`; a socket zone `isIP` refuses is handled by `normalizeSocketIp`.
 */
export const normalizeIp = (address: unknown): string | undefined => {
  if (typeof address !== "string") return undefined;
  // Validate the text as written: `isIP` lets a zone follow an IPv6 literal only (a plain IPv4 address with one is no
  // address), which is the rule for a forwarded hop, a list entry and the strict parser built below.
  const version = isIP(address);
  if (version === 4) return normalizeVersion(address, 4);
  if (version === 6) return normalizeVersion(address, 6);
  return undefined;
};

/**
 * The socket address a serving adapter's `getConnInfo` reported, normalized as `normalizeIp` does, with one difference:
 * an IPv6 zone id is stripped whatever its characters. The runtime reports the interface name (`fe80::1%br_lan`,
 * `fe80::1%vEthernet (WSL)`), and `isIP` accepts a zone only from a limited alphabet, so a zone it refuses here is
 * still the runtime's scope, not client text. An empty zone, a zone on an IPv4 address and a remainder that is not an
 * IPv6 literal are no address, as `normalizeIp` answers.
 */
export const normalizeSocketIp = (address: unknown): string | undefined => {
  const normalized = normalizeIp(address);
  if (normalized !== undefined) return normalized;
  if (typeof address !== "string") return undefined;
  const zone = address.indexOf("%");
  // No zone, or nothing before it (`%eth0`): no address, and `normalizeIp` has already refused it
  if (zone <= 0 || zone === address.length - 1) return undefined;
  // The runtime's own scope was refused only because of its characters: validate the address part alone
  const rest = address.slice(0, zone);
  return isIP(rest) === 6 ? normalizeVersion(rest, 6) : undefined;
};

/** An address that passed the strict parser, with the family its text used (a mapped IPv6 address is family 6). */
export interface ParsedIp {
  /** The canonical answer: IPv4 dotted decimal, or lowercase `::`-compressed IPv6 with no zone id. */
  readonly address: string;
  readonly version: 4 | 6;
  /** Whether an IPv6 spelling was an IPv4-mapped address; the canonical `address` is then IPv4. */
  readonly mapped: boolean;
}

/**
 * The strict IPv4/IPv6 parser of docs/v1/http.md › Trusted proxy for request.ip(), built on the socket normalization
 * above (one parser, not a second one): an IPv6 zone id is stripped (a zone on an IPv4 address or on no address at all
 * makes the whole value invalid), an IPv4-mapped IPv6 address becomes the IPv4 address it carries, and `isIP()` refuses
 * the short, octal and hex IPv4 forms (`127.1`, `0177.0.0.1`, `0x7f.1`) and anything that is not RFC 4291 IPv6. The
 * answer is canonical (RFC 5952), so `2001:DB8::1` and `2001:db8:0::1` are one address. `version` is the family the
 * text used, so a CIDR's prefix bound is the one its spelling asks for.
 */
export const parseIp = (address: unknown): ParsedIp | undefined => {
  if (typeof address !== "string") return undefined;
  const normalized = normalizeIp(address);
  if (normalized === undefined) return undefined;
  // `normalizeIp` answers an IPv4-mapped address as IPv4; the text still names the v6 family and its /128 bound.
  const version = address.includes(":") ? 6 : 4;
  if (isIP(normalized) === 4) return { address: normalized, version, mapped: version === 6 };
  return { address: canonicalIpv6(hextets(normalized)), version, mapped: false };
};
