import type { Context } from "hono"
import proxyaddr from "proxy-addr"
import { registerConfigValidator } from "@laratype/core"
import { normalizeSocketIp, parseIp } from "./ip"

/**
 * The trusted-proxy setting of docs/v1/http.md › Trusted proxy for request.ip(): `false` (or absent) is off, and every
 * string of the list is an IPv4 or IPv6 address, a CIDR range, or one of the `loopback` and `uniquelocal` presets.
 */
export type TrustProxy = false | readonly string[]

/** The per-media-type byte caps of docs/v1/http.md › Default body limit. */
export interface HttpBodyLimitConfig {
  readonly json?: number | false
  readonly form?: number | false
  readonly multipart?: number | false
}

/** `app/config/http.ts` (docs/v1/http.md › Default body limit and › Trusted proxy for request.ip()). */
export interface HttpConfig {
  readonly bodyLimit?: HttpBodyLimitConfig | false
  readonly trustProxy?: TrustProxy
}

/** A trust decision from `proxyaddr.compile()`, called only with an address that already passed the strict parser. */
type TrustPredicate = (address: string, index: number) => boolean

/** The two presets of docs/v1/http.md › Trusted proxy for request.ip() › Public API; `linklocal` is not one. */
const PRESETS: ReadonlySet<string> = new Set(["loopback", "uniquelocal"])

/** A CIDR prefix: plain decimal, no leading zero, no sign and no space (so `033`, `+8` and ` 8` are invalid). */
const PREFIX = /^(?:0|[1-9][0-9]*)$/

const MAX_PREFIX = { 4: 32, 6: 128 } as const

/** The value's boot error, for a `trustProxy` that is neither `false` nor an array of strings. */
const invalidValue = (value: unknown): TypeError =>
  new TypeError(`[@laratype/http] http.trustProxy: expected false or an array of addresses, CIDR ranges or presets, got ${typeof value}`)

/** The entry's boot error, naming the first invalid entry the list has. */
const invalidEntry = (entry: string): TypeError =>
  new TypeError(`[@laratype/http] http.trustProxy: invalid entry ${JSON.stringify(entry)}: expected an IPv4 or IPv6 address, a CIDR range, or loopback or uniquelocal`)

/** The family a strict address names: the spelling decides, so a mapped IPv6 range keeps its /128 bound. */
const strictVersion = (address: string): 4 | 6 | undefined => {
  // The list has no zone ids, ports or brackets (docs/v1/http.md › The list); the parser strips a zone for hops and
  // the socket, so it is refused here before the parser can silently accept and truncate it.
  if (address === "" || address.includes("%")) return undefined
  const parsed = parseIp(address)
  if (parsed === undefined) return undefined
  return address.includes(":") ? 6 : 4
}

/** Whether a list entry is a preset, a strict address, or a strict address with a plain-decimal prefix in range. */
const validEntry = (entry: string): boolean => {
  if (PRESETS.has(entry)) return true
  const slash = entry.indexOf("/")
  if (slash === -1) return strictVersion(entry) !== undefined
  if (entry.indexOf("/", slash + 1) !== -1) return false
  const version = strictVersion(entry.slice(0, slash))
  if (version === undefined) return false
  const prefix = entry.slice(slash + 1)
  return PREFIX.test(prefix) && Number(prefix) <= MAX_PREFIX[version]
}

/** What a config load compiled: the list's predicate, or `undefined` when the setting is off. */
interface TrustState {
  readonly configs: Readonly<Record<string, unknown>>
  readonly trust: TrustPredicate | undefined
}

/**
 * The compiled list, kept on `globalThis` like the config store: config load runs in `@laratype/core`, the capture in
 * whichever copy of `@laratype/http` the app mounted, and a `Symbol.for` slot is what the two copies share. The state
 * belongs to one config store object, so a test that unsets the store (or a bare app with no configs) has the setting
 * off even after an earlier load.
 */
const TRUST_STATE: unique symbol = Symbol.for("laratype.http.trustProxy")

const globalStore = globalThis as {
  [TRUST_STATE]?: TrustState
  __laratype_configs?: Readonly<Record<string, unknown>>
}

/**
 * `proxyaddr.compile()` refuses a `/0` range ("invalid range"), while the section accepts prefix 0. Its meaning is the
 * whole family, so a native `/0` is compiled as the two /1 halves that cover the same family; a mapped `/0` matches
 * nothing (a mapped prefix shorter than /96 does), so it is dropped. The list entry keeps its exact diagnostic text.
 */
const compileEntries = (entries: readonly string[]): string[] => {
  const compiled: string[] = []
  for (const entry of entries) {
    if (!entry.endsWith("/0")) {
      compiled.push(entry)
      continue
    }
    const parsed = parseIp(entry.slice(0, -2))!
    if (parsed.mapped) continue
    compiled.push(...(parsed.version === 4 ? ["0.0.0.0/1", "128.0.0.0/1"] : ["::/1", "8000::/1"]))
  }
  return compiled
}

/**
 * Validates `http.trustProxy` once, when the configs load (docs/v1/http.md › Trusted proxy for request.ip() ›
 * Diagnostics), and compiles its list once with `proxyaddr.compile()`. A non-list value, or the first invalid entry,
 * throws the section's exact `TypeError` and fails the boot; the list is never partly applied. `false`, an absent key
 * and `[]` are off.
 */
const loadTrustProxy = (configs: Readonly<Record<string, unknown>>): void => {
  const http = configs.http
  const raw = typeof http === "object" && http !== null ? (http as { trustProxy?: unknown }).trustProxy : undefined
  let trust: TrustPredicate | undefined
  if (raw !== undefined && raw !== false) {
    // An array with a non-string entry is not an array of strings (the section's first error), not an invalid entry.
    // `Array.from` reads a hole as `undefined` (a plain `some` skips it), so a sparse list fails the first error too.
    if (!Array.isArray(raw) || Array.from(raw).some((entry) => typeof entry !== "string")) throw invalidValue(raw)
    const entries = raw as string[]
    for (const entry of entries) if (!validEntry(entry)) throw invalidEntry(entry)
    // The list is compiled once. Only this predicate is used from proxy-addr: every address it is called with passed the
    // strict parser above, and the answer the walk returns is our canonical parse, never a string proxy-addr produced.
    if (entries.length > 0) trust = proxyaddr.compile(compileEntries(entries)) as TrustPredicate
  }
  globalStore[TRUST_STATE] = { configs, trust }
}

/**
 * Validates `http.trustProxy` for the configs in the store when their state is missing or belongs to another config
 * load. The hook above only runs for the validators registered when `setConfigs` runs, so a config load that happened
 * before this package was imported was never validated (H35 #320 round 1). The http boot calls this before the routes
 * mount, and `configuredTrust` calls it too, so an unvalidated list never reads as off by accident.
 * @internal
 */
export const ensureTrustProxy = (): void => {
  const configs = globalStore.__laratype_configs
  if (configs === undefined) return
  const state = globalStore[TRUST_STATE]
  if (state !== undefined && state.configs === configs) return
  loadTrustProxy(configs)
}

/**
 * The compiled predicate of the current config load, or `undefined` when the setting is off or no configs are loaded.
 * The store is filled with the same object the validator saw, so an unset or replaced store never reuses a predicate.
 * Configs no validator has seen are validated first, so an invalid list throws here rather than switching the setting
 * off (the boot validates them earlier; this is the direct-call path).
 */
const configuredTrust = (): TrustPredicate | undefined => {
  ensureTrustProxy()
  const state = globalStore[TRUST_STATE]
  if (state === undefined || globalStore.__laratype_configs !== state.configs) return undefined
  return state.trust
}

registerConfigValidator(loadTrustProxy)

/** The most `X-Forwarded-For` entries the walk examines, counted from the right (docs/v1/http.md › The walk is bounded). */
const MAX_HOPS = 32

/**
 * An entry without the port the two shapes of the section allow: a four-part dotted-decimal text with `:port`, or a
 * bracketed IPv6 with or without `:port`. The port is 0-65535. Anything else is returned as it is for the strict parser;
 * a shape with an invalid port is `undefined` (malformed). An unbracketed IPv6 is never split on its last colon, so
 * `2001:db8::1:443` stays an address.
 */
const stripPort = (entry: string): string | undefined => {
  const bracketed = /^\[([^\]]*)\](?::([0-9]{1,5}))?$/.exec(entry)
  if (bracketed !== null) {
    const port = bracketed[2]
    if (port !== undefined && Number(port) > 65535) return undefined
    const inner = bracketed[1]!
    // Brackets name an IPv6 address only; a bracketed IPv4 is malformed, not a second spelling
    return inner.includes(":") ? inner : undefined
  }
  const ipv4Port = /^([0-9]{1,3}(?:\.[0-9]{1,3}){3}):([0-9]{1,5})$/.exec(entry)
  if (ipv4Port === null) return entry
  return Number(ipv4Port[2]) > 65535 ? undefined : ipv4Port[1]!
}

/** A hop as a canonical strict address, or `undefined` when it is malformed. */
const parseHop = (entry: string): string | undefined => {
  const address = stripPort(entry)
  return address === undefined ? undefined : parseIp(address)?.address
}

/** The non-empty hops of the header, trimmed of the spaces and tabs around them, rightmost 32 only. */
const hopsOf = (header: string | undefined): string[] => {
  if (header === undefined) return []
  return header
    .split(",")
    .map((entry) => entry.replace(/^[ \t]+|[ \t]+$/g, ""))
    .filter((entry) => entry !== "")
    .slice(-MAX_HOPS)
}

/**
 * The address `request.ip()` answers after the trusted-proxy walk of docs/v1/http.md › Trusted proxy for request.ip():
 * `socket`, normalized by `normalizeSocketIp`, unless the setting is on and the strict socket peer matches the list.
 * Then the `X-Forwarded-For` entries are read once and walked right to left; a strict untrusted hop is the client, a
 * malformed hop gives the trusted hop to its right (the socket when it is the rightmost), and every trusted hop gives
 * the leftmost examined entry. The answer is canonical; with the setting off or the peer untrusted it is the socket as
 * H30 returns it.
 */
export const resolveClientAddress = (ctx: Context, socket: string | undefined): string | undefined => {
  const trust = configuredTrust()
  if (trust === undefined || socket === undefined) return socket
  // The peer is the runtime's socket address, so its zone follows the socket rule, not the stricter hop rule; parsing
  // the normalized address makes the trust decision see the same peer address `ip()` reports
  const peer = parseIp(normalizeSocketIp(socket))
  // No socket address, no trust decision; an untrusted peer ignores the header entirely (a client cannot opt itself in)
  if (peer === undefined || !trust(peer.address, 0)) return socket
  const hops = hopsOf(ctx.req.header("x-forwarded-for"))
  let answer = peer.address
  for (let index = hops.length - 1; index >= 0; index--) {
    const hop = parseHop(hops[index]!)
    // A malformed hop is the end of the chain: the answer is the trusted hop immediately to its right, never undefined
    if (hop === undefined) return answer
    if (!trust(hop, hops.length - index)) return hop
    answer = hop
  }
  return answer
}
