// H35 #320: the trusted-proxy setting for request.ip() (docs/v1/http.md › Trusted proxy for request.ip()). The socket
// and the header are captured once by mountConnInfo; ip(), clientIp() and the throttle read that one resolved address.
import "reflect-metadata"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Hono } from "hono"
import type { Context } from "hono"
import type { GetConnInfo } from "hono/conninfo"
import { Container, depsRegistry, setConfigs } from "@laratype/core"
import { HTTP_APP } from "@laratype/support"
import { Controller, mountConnInfo, Request as LaratypeRequest, RequestKernel, ResponseKernel } from "../../src/index"
import type { TrustProxy } from "../../src/index"
import { ipBucket, throttled } from "../../src/routing/api/throttle"
import type { ThrottleHit, ThrottleStore } from "../../src/routing/api/throttle"
import { parseIp } from "../../src/supports/ip"
import { resolveClientAddress } from "../../src/supports/trustProxy"

const store = globalThis as {
  __laratype_configs?: unknown
  __laratype_configValidators?: Array<(configs: Readonly<Record<string, unknown>>) => void>
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {})
})

afterEach(() => {
  delete store.__laratype_configs
  vi.restoreAllMocks()
})

/** The node adapter's getConnInfo, structurally: the socket of the incoming request (as the A5 tests drive it). */
const nodeConnInfo: GetConnInfo = (c) => {
  const { socket } = (c.env as { incoming: { socket: { remoteAddress: string } } }).incoming
  return { remote: { address: socket.remoteAddress } }
}

/** `hono/bun`'s getConnInfo, structurally: `Server.requestIP()`, as the A5 tests drive it (no real Bun.serve here). */
const bunConnInfo: GetConnInfo = (c) => {
  const server = (c.env as { requestIP(request: Request): { address: string } | null }).requestIP
  const info = server(c.req.raw)
  if (info === null) throw new Error("requestIP() found no socket")
  return { remote: { address: info.address } }
}

type Adapter = "node" | "bun"

/** The request env each adapter's getConnInfo reads: the socket address, and nothing else. */
const envFor = (adapter: Adapter, address: string): unknown =>
  adapter === "node"
    ? { incoming: { socket: { remoteAddress: address, remotePort: 51234, remoteFamily: address.includes(":") ? "IPv6" : "IPv4" } } }
    : { requestIP: () => ({ address, family: address.includes(":") ? "IPv6" : "IPv4", port: 51234 }) }

/** The route whose handler answers request.ip(); the throttle wrapper counts it and records the key it used. */
class WhoAmI extends Controller {
  index(request: LaratypeRequest) {
    return { ip: request.ip() ?? null }
  }
}

/** A store that records the key the throttle counted, and always lets the first hit through. */
const recordingStore = () => {
  const keys: string[] = []
  const store: ThrottleStore = {
    hit(key: string): ThrottleHit {
      keys.push(key)
      return { hits: 1, resetAt: Date.now() + 60_000 }
    },
  }
  return { store, keys }
}

/** An app booted like `sauf dev`, with /ip for request.ip() and /throttle for the counter's key. */
const bootApp = (getConnInfo: GetConnInfo) => {
  const container = new Container({ deps: depsRegistry })
  const app = new Hono()
  mountConnInfo(app, getConnInfo)
  container.instance(HTTP_APP, app)
  new RequestKernel(container).boot()
  new ResponseKernel(container).boot()
  app.get("/ip", RequestKernel.handle({ method: "get", path: "/ip", controller: [WhoAmI, "index"] }))
  const { store, keys } = recordingStore()
  app.get(
    "/throttle",
    throttled(
      { name: "probe", method: "GET", path: "/throttle", domain: undefined },
      { limit: 100, per: "1m" },
      RequestKernel.handle({ method: "get", path: "/throttle", controller: [WhoAmI, "index"] }),
      store,
    ),
  )
  return { app, keys }
}

/** The request headers for one or more X-Forwarded-For lines; a list is one line per element. */
const forwarded = (value: string | readonly string[] | undefined) => {
  if (value === undefined) return undefined
  if (typeof value === "string") return { "x-forwarded-for": value }
  return value.map((line): [string, string] => ["x-forwarded-for", line])
}

/**
 * Loads `trustProxy`, boots an app for `adapter`, and answers request.ip() from `/throttle`, with the bucket the
 * throttle counted for the same request. Every row asserts the two agree, the malformed-hop rows included.
 */
const resolve = async (
  trustProxy: TrustProxy | undefined,
  adapter: Adapter,
  socket: string,
  xff?: string | readonly string[],
): Promise<{ ip: string | null; bucket: string; key: string }> => {
  setConfigs(trustProxy === undefined ? {} : { http: { trustProxy } })
  const { app, keys } = bootApp(adapter === "node" ? nodeConnInfo : bunConnInfo)
  const response = await app.request("/throttle", { headers: forwarded(xff) }, envFor(adapter, socket))
  const body = (await response.json()) as { ip: string | null }
  const key = keys[0]!
  return { ip: body.ip, bucket: key.slice(key.lastIndexOf(" ") + 1), key }
}

/** An app that answers request.ip() only, for the rows that need no throttle key. */
const resolveIp = async (
  trustProxy: TrustProxy | undefined,
  adapter: Adapter,
  socket: string,
  xff?: string | readonly string[],
): Promise<string | null> => {
  setConfigs(trustProxy === undefined ? {} : { http: { trustProxy } })
  const { app } = bootApp(adapter === "node" ? nodeConnInfo : bunConnInfo)
  const response = await app.request("/ip", { headers: forwarded(xff) }, envFor(adapter, socket))
  return ((await response.json()) as { ip: string | null }).ip
}

/** The 19 rows of docs/v1/http.md › Trusted proxy for request.ip() › Example, in table order. */
const EXAMPLE_ROWS: ReadonlyArray<{ trustProxy: TrustProxy; socket: string; xff?: string; ip: string }> = [
  { trustProxy: ["10.0.0.0/8"], socket: "10.0.0.2", xff: "203.0.113.7", ip: "203.0.113.7" },
  { trustProxy: ["10.0.0.0/8"], socket: "10.0.0.2", xff: "198.51.100.4, 203.0.113.7", ip: "203.0.113.7" },
  { trustProxy: ["10.0.0.0/8"], socket: "10.0.0.3", xff: "203.0.113.7, 10.0.0.2", ip: "203.0.113.7" },
  { trustProxy: ["10.0.0.0/8"], socket: "10.0.0.3", xff: "10.0.0.2, 10.0.0.1", ip: "10.0.0.2" },
  { trustProxy: ["10.0.0.0/8"], socket: "10.0.0.2", ip: "10.0.0.2" },
  { trustProxy: ["10.0.0.0/8"], socket: "203.0.113.9", xff: "203.0.113.7", ip: "203.0.113.9" },
  { trustProxy: ["10.0.0.0/8"], socket: "10.0.0.2", xff: "unknown", ip: "10.0.0.2" },
  { trustProxy: ["10.0.0.0/8"], socket: "10.0.0.2", xff: "UNKNOWN", ip: "10.0.0.2" },
  { trustProxy: ["10.0.0.0/8"], socket: "10.0.0.3", xff: "unknown, 10.0.0.2", ip: "10.0.0.2" },
  { trustProxy: ["10.0.0.0/8"], socket: "10.0.0.2", xff: "203.0.113.7:443", ip: "203.0.113.7" },
  { trustProxy: ["10.0.0.0/8"], socket: "10.0.0.2", xff: "203.0.113.7:99999", ip: "10.0.0.2" },
  { trustProxy: ["10.0.0.0/8"], socket: "10.0.0.2", xff: "[2001:db8::7]:443", ip: "2001:db8::7" },
  { trustProxy: ["10.0.0.0/8"], socket: "10.0.0.2", xff: "[2001:db8::7]", ip: "2001:db8::7" },
  { trustProxy: ["10.0.0.0/8"], socket: "10.0.0.2", xff: "2001:db8::1:443", ip: "2001:db8::1:443" },
  { trustProxy: ["10.0.0.0/8"], socket: "10.0.0.2", xff: "::ffff:203.0.113.7", ip: "203.0.113.7" },
  { trustProxy: ["10.0.0.0/8"], socket: "10.0.0.2", xff: "2001:DB8::1", ip: "2001:db8::1" },
  { trustProxy: ["10.0.0.0/8"], socket: "10.0.0.2", xff: "0177.0.0.1", ip: "10.0.0.2" },
  { trustProxy: ["::ffff:10.0.0.0/104"], socket: "::ffff:10.0.0.2", xff: "203.0.113.7", ip: "203.0.113.7" },
  { trustProxy: ["2001:db8::/32"], socket: "2001:db8::2", xff: "2001:db8:1::7", ip: "2001:db8:1::7" },
]

describe("trusted proxy for request.ip(): the Example table on both adapters", () => {
  const cases = EXAMPLE_ROWS.flatMap((row, index) =>
    (["node", "bun"] as const).map((adapter) => ({ ...row, index: index + 1, adapter })),
  )

  it.each(cases)("row $index on $adapter: $socket / $xff -> $ip", async ({ trustProxy, adapter, socket, xff, ip }) => {
    const result = await resolve(trustProxy, adapter, socket, xff)
    expect(result.ip).toBe(ip)
    // The throttle reads the same capture: its key ends in the resolved address's bucket, which is the address for IPv4
    expect(result.bucket).toBe(ipBucket(ip))
  })
})

describe("trusted proxy for request.ip(): the header and the chain", () => {
  it.each(["node", "bun"] as const)("joins two X-Forwarded-For lines in order on %s", async (adapter) => {
    const result = await resolve(["10.0.0.0/8"], adapter, "10.0.0.2", ["198.51.100.4", "203.0.113.7"])
    expect(result.ip).toBe("203.0.113.7")
  })

  it.each(["node", "bun"] as const)("keeps the rightmost untrusted hop and stops at it on %s", async (adapter) => {
    // 203.0.113.7 is untrusted; the entries to its left (which a client could have written) are never read
    const result = await resolve(["10.0.0.0/8"], adapter, "10.0.0.3", "198.51.100.4, 203.0.113.7, 10.0.0.2")
    expect(result.ip).toBe("203.0.113.7")
  })

  it.each(["node", "bun"] as const)("an absent, empty or whitespace-only header is the trusted socket on %s", async (adapter) => {
    expect(await resolveIp(["10.0.0.0/8"], adapter, "10.0.0.2")).toBe("10.0.0.2")
    expect(await resolveIp(["10.0.0.0/8"], adapter, "10.0.0.2", "")).toBe("10.0.0.2")
    expect(await resolveIp(["10.0.0.0/8"], adapter, "10.0.0.2", " \t ")).toBe("10.0.0.2")
    expect(await resolveIp(["10.0.0.0/8"], adapter, "10.0.0.2", ",,")).toBe("10.0.0.2")
  })

  it.each(["node", "bun"] as const)("skips empty entries without counting them as hops on %s", async (adapter) => {
    expect(await resolveIp(["10.0.0.0/8"], adapter, "10.0.0.2", ", 203.0.113.7,, 10.0.0.1,,  ")).toBe("203.0.113.7")
  })

  it.each(["node", "bun"] as const)("an untrusted peer's header is ignored, even when it names trusted addresses on %s", async (adapter) => {
    expect(await resolveIp(["10.0.0.0/8"], adapter, "203.0.113.9", "10.0.0.1, 10.0.0.2")).toBe("203.0.113.9")
  })

  it("the leftmost examined entry is the answer when every hop is trusted", async () => {
    expect(await resolveIp(["10.0.0.0/8"], "node", "10.0.0.4", "10.0.0.3, 10.0.0.2, 10.0.0.1")).toBe("10.0.0.3")
  })
})

describe("trusted proxy for request.ip(): malformed hops and strict addresses", () => {
  it.each([
    ["unknown", "10.0.0.2"],
    ["UNKNOWN", "10.0.0.2"],
    ["unknown:443", "10.0.0.2"],
    ["[unknown]", "10.0.0.2"],
    ["[unknown]:443", "10.0.0.2"],
    ["0177.0.0.1", "10.0.0.2"],
    ["0x7f.0.0.1", "10.0.0.2"],
    ["127.1", "10.0.0.2"],
    ["203.0.113.7:99999", "10.0.0.2"],
    ["[2001:db8::7]:99999", "10.0.0.2"],
    ["::ffff:0177.0.0.1", "10.0.0.2"],
    ["::ffff:1.2.3.04", "10.0.0.2"],
    ["::ffff:0x7f.0.0.1", "10.0.0.2"],
    ["__proto__", "10.0.0.2"],
    ["constructor", "10.0.0.2"],
  ])("%s is malformed and answers the trusted hop to its right (%s)", async (hop, expected) => {
    expect(await resolveIp(["10.0.0.0/8"], "node", "10.0.0.2", hop)).toBe(expected)
  })

  it("the strict parser refuses control characters, a lone surrogate, unicode digits and a very long string", () => {
    // These cannot travel through a Headers value (fetch refuses a non-ByteString), so the parser is checked directly
    expect(parseIp("127.0.0.1\u0000")).toBeUndefined()
    expect(parseIp("127.0.0.1\uD800")).toBeUndefined()
    expect(parseIp("１０.０.０.１")).toBeUndefined()
    expect(parseIp("1".repeat(100_000))).toBeUndefined()
  })

  it("a very long hop is malformed and answers the proxy", async () => {
    expect(await resolveIp(["10.0.0.0/8"], "node", "10.0.0.2", "1".repeat(100_000))).toBe("10.0.0.2")
  })

  it("a malformed entry deeper in the chain answers the trusted hop immediately to its right", async () => {
    expect(await resolveIp(["10.0.0.0/8"], "node", "10.0.0.4", "198.51.100.4, unknown, 10.0.0.2")).toBe("10.0.0.2")
  })

  it.each([
    ["203.0.113.7:0", "203.0.113.7"],
    ["203.0.113.7:65535", "203.0.113.7"],
    ["203.0.113.7:65536", "10.0.0.2"],
    ["[2001:db8::7]:0", "2001:db8::7"],
    ["[2001:db8::7]:65535", "2001:db8::7"],
    ["[2001:db8::7]:65536", "10.0.0.2"],
    ["203.0.113.7:abc", "10.0.0.2"],
    ["[2001:db8::7]:", "10.0.0.2"],
    ["[2001:db8::7]extra", "10.0.0.2"],
    ["[2001:db8::7] :443", "10.0.0.2"],
  ])("ports: %s -> %s", async (hop, expected) => {
    expect(await resolveIp(["10.0.0.0/8"], "node", "10.0.0.2", hop)).toBe(expected)
  })

  it("strips a zone id inside brackets, like the socket normalization", async () => {
    // Security #2: [fe80::1%eth0]:443 strips the zone and the port, and the answer is fe80::1
    expect(await resolveIp(["10.0.0.0/8"], "node", "10.0.0.2", "[fe80::1%eth0]:443")).toBe("fe80::1")
    expect(await resolveIp(["10.0.0.0/8"], "node", "10.0.0.2", "[fe80::1%3]")).toBe("fe80::1")
    expect(await resolveIp(["10.0.0.0/8"], "node", "10.0.0.2", "fe80::1%eth0")).toBe("fe80::1")
  })

  it.each(["node", "bun"] as const)("canonicalizes IPv6 and maps IPv4 the same way on %s", async (adapter) => {
    expect(await resolveIp(["10.0.0.0/8"], adapter, "10.0.0.2", "2001:DB8:0::1")).toBe("2001:db8::1")
    expect(await resolveIp(["10.0.0.0/8"], adapter, "10.0.0.2", "::ffff:203.0.113.7")).toBe("203.0.113.7")
    expect(await resolveIp(["10.0.0.0/8"], adapter, "10.0.0.2", "0:0:0:0:0:ffff:cb00:7107")).toBe("203.0.113.7")
  })
})

describe("trusted proxy for request.ip(): a zone id is a scope on an IPv6 literal only", () => {
  /** The ip() and the throttle bucket of one request with `headers`, both read from the same capture. */
  const resolveHeaders = async (headers: Record<string, string>) => {
    setConfigs({ http: { trustProxy: ["10.0.0.0/8"] } })
    const { app, keys } = bootApp(nodeConnInfo)
    const response = await app.request("/throttle", { headers }, envFor("node", "10.0.0.2"))
    const body = (await response.json()) as { ip: string | null }
    const key = keys[0]!
    return { ip: body.ip, bucket: key.slice(key.lastIndexOf(" ") + 1) }
  }

  /**
   * A zone on an IPv6 literal is stripped (`::ffff:203.0.113.7%eth0` maps to its IPv4 address, `fe80::1%eth0` keeps its
   * address); a zone on an IPv4 address or an empty zone is not an address at all, so the hop is invalid and the walk
   * answers the trusted socket (`10.0.0.2`). `Forwarded` is never read (the section's Non-goals), so its column is the
   * socket for every row: the `for=` text changes nothing, which is the rule to pin.
   */
  const ROWS: ReadonlyArray<{ value: string; xff: string }> = [
    { value: "203.0.113.7%junk", xff: "10.0.0.2" },
    { value: "203.0.113.7%", xff: "10.0.0.2" },
    { value: "::ffff:203.0.113.7%eth0", xff: "203.0.113.7" },
    { value: "fe80::1%eth0", xff: "fe80::1" },
    // An empty zone is not a zone: Node's `isIP` (and ipaddr.js) refuse `fe80::1%`, so the hop is invalid
    { value: "fe80::1%", xff: "10.0.0.2" },
  ]

  it.each(ROWS)("X-Forwarded-For $value answers $xff, and the throttle keys on it", async ({ value, xff }) => {
    const result = await resolveHeaders({ "x-forwarded-for": value })
    expect(result.ip).toBe(xff)
    expect(result.bucket).toBe(ipBucket(xff))
  })

  it.each(ROWS)("Forwarded: for=$value is never read, so ip() stays the trusted socket", async ({ value }) => {
    const result = await resolveHeaders({ forwarded: `for=${value}` })
    expect(result.ip).toBe("10.0.0.2")
    expect(result.bucket).toBe(ipBucket("10.0.0.2"))
  })

  it.each(["node", "bun"] as const)("a zoned socket peer is the trusted peer on %s", async (adapter) => {
    // The runtime reports the interface name, so the peer is fe80::1 and fe80::/10 trusts it; the throttle reads the
    // same capture, whose resolved client is 203.0.113.9
    const result = await resolve(["fe80::/10"], adapter, "fe80::1%br_lan", "203.0.113.9")
    expect(result.ip).toBe("203.0.113.9")
    expect(result.bucket).toBe(ipBucket("203.0.113.9"))
  })

  it.each(["node", "bun"] as const)("a zone the socket rule strips still makes a hop malformed on %s", async (adapter) => {
    // A hop is client text, not the runtime's scope: the zone `isIP` refuses is malformed and the walk answers the
    // trusted socket, which pins that the hop path did not relax with the socket
    expect(await resolveIp(["10.0.0.0/8"], adapter, "10.0.0.2", "fe80::1%br_lan")).toBe("10.0.0.2")
  })
})

describe("trusted proxy for request.ip(): the 32-entry bound", () => {
  const trusted = (count: number) => Array.from({ length: count }, (_, index) => `10.0.0.${index + 2}`)

  it.each(["node", "bun"] as const)("32 trusted entries with a malformed 33rd from the right never read it on %s", async (adapter) => {
    // The malformed entry is the leftmost (33rd from the right), outside the window: the answer is the leftmost examined
    const hops = ["nope", ...trusted(32)]
    const result = await resolve(["10.0.0.0/8"], adapter, "10.0.0.1", hops.join(", "))
    expect(result.ip).toBe("10.0.0.2")
  })

  it.each(["node", "bun"] as const)("a malformed entry at position 32 answers position 31 on %s", async (adapter) => {
    // 31 trusted entries to the right, then the malformed one at position 32, then an unexamined entry to its left
    const hops = ["10.0.0.99", "nope", ...trusted(31)]
    const result = await resolve(["10.0.0.0/8"], adapter, "10.0.0.1", hops.join(", "))
    expect(result.ip).toBe("10.0.0.2")
  })

  it("examines only the 32 rightmost trusted entries of a longer chain", async () => {
    const hops = Array.from({ length: 40 }, (_, index) => `10.0.0.${index + 1}`)
    // The last 32 are 10.0.0.9 .. 10.0.0.40, so the leftmost examined is 10.0.0.9
    expect(await resolveIp(["10.0.0.0/8"], "node", "10.0.0.1", hops.join(", "))).toBe("10.0.0.9")
  })
})

describe("trusted proxy for request.ip(): off", () => {
  it.each(["node", "bun"] as const)("an absent key, false and [] leave H30's answer unchanged on %s", async (adapter) => {
    // The runtime's own spelling is kept when the setting does not apply, and the header is never read
    const socket = "2001:DB8::1"
    expect(await resolveIp(undefined, adapter, socket, "203.0.113.7")).toBe(socket)
    expect(await resolveIp(false, adapter, socket, "203.0.113.7")).toBe(socket)
    expect(await resolveIp([], adapter, socket, "203.0.113.7")).toBe(socket)
  })

  it("a bare app with no config store has the setting off", async () => {
    delete store.__laratype_configs
    const { app } = bootApp(nodeConnInfo)
    const response = await app.request("/ip", { headers: { "x-forwarded-for": "203.0.113.7" } }, envFor("node", "2001:DB8::1"))
    expect(((await response.json()) as { ip: string | null }).ip).toBe("2001:DB8::1")
  })

  it("an untrusted peer is unchanged, even with a valid header", async () => {
    expect(await resolveIp(["10.0.0.0/8"], "node", "2001:DB8::9", "10.0.0.2")).toBe("2001:DB8::9")
  })
})

describe("trusted proxy for request.ip(): the config errors", () => {
  const VALUE = "[@laratype/http] http.trustProxy: expected false or an array of addresses, CIDR ranges or presets, got"
  const ENTRY = "[@laratype/http] http.trustProxy: invalid entry"

  it.each([
    [true, `${VALUE} boolean`],
    [1, `${VALUE} number`],
    [Number.NaN, `${VALUE} number`],
    [Number.POSITIVE_INFINITY, `${VALUE} number`],
    [Number.NEGATIVE_INFINITY, `${VALUE} number`],
    ["loopback", `${VALUE} string`],
    [null, `${VALUE} object`],
    [{ length: 1e9 }, `${VALUE} object`],
    [[1], `${VALUE} object`],
    [[null], `${VALUE} object`],
    [[{}], `${VALUE} object`],
  ])("a non-list value %j fails the boot", (value, message) => {
    expect(() => setConfigs({ http: { trustProxy: value } })).toThrow(new TypeError(message))
  })

  it("a hole in the list is a non-string entry, not a raw TypeError", () => {
    // A plain `some` skips a hole; the list then reached the entry check with `undefined` and threw an unrelated TypeError
    const sparse: string[] = []
    sparse[1] = "10.0.0.1"
    expect(() => setConfigs({ http: { trustProxy: sparse } })).toThrow(new TypeError(`${VALUE} object`))
  })

  it.each([
    "0177.0.0.1",
    "0x7f.0.0.1",
    "127.1",
    "0177.0.0.0/8",
    "10.0.0.0/33",
    "2001:db8::/129",
    "10.0.0.1/033",
    "10.0.0.0/+8",
    "10.0.0.0/ 8",
    "10.0.0.0/255.0.0.0",
    "10.0.0.0/8/",
    "loopback/8",
    "LOOPBACK",
    "fe80::1%eth0",
    "proxy.local",
    "[::1]",
    "203.0.113.7:443",
    "__proto__",
    "constructor",
    "prototype",
    "１０.０.０.１",
    "127.0.0.1\u0000",
    "127.0.0.1\uD800",
  ])("invalid entry %j fails the boot with the exact text", (entry) => {
    expect(() => setConfigs({ http: { trustProxy: [entry] } })).toThrow(
      new TypeError(`${ENTRY} ${JSON.stringify(entry)}: expected an IPv4 or IPv6 address, a CIDR range, or loopback or uniquelocal`),
    )
  })

  it("a very long list entry fails the boot with the exact text", () => {
    const entry = "1".repeat(100_000)
    expect(() => setConfigs({ http: { trustProxy: [entry] } })).toThrow(
      new TypeError(`${ENTRY} ${JSON.stringify(entry)}: expected an IPv4 or IPv6 address, a CIDR range, or loopback or uniquelocal`),
    )
  })

  it("names the first invalid entry of the list", () => {
    expect(() => setConfigs({ http: { trustProxy: ["loopback", "10.0.0.0/8", "nope", "0x7f.0.0.1"] } })).toThrow(
      new TypeError(`${ENTRY} "nope": expected an IPv4 or IPv6 address, a CIDR range, or loopback or uniquelocal`),
    )
  })

  it.each([
    ["10.0.0.0/0", "10.0.0.2"],
    ["0.0.0.0/0", "203.0.113.9"],
    ["loopback", "127.0.0.1"],
    ["uniquelocal", "192.168.1.2"],
    ["::1/128", "::1"],
    ["2001:db8::/32", "2001:db8::1"],
  ] as ReadonlyArray<[string, string]>)("a valid entry %j boots and trusts %s", async (entry, socket) => {
    expect(() => setConfigs({ http: { trustProxy: [entry] } })).not.toThrow()
    // A distinct client hop only answers when the entry matched the socket: trust that always returned false, or an
    // entry that never compiled, would answer the socket address instead
    const { app } = bootApp(nodeConnInfo)
    const response = await app.request("/ip", { headers: { "x-forwarded-for": "203.0.113.7" } }, envFor("node", socket))
    expect(((await response.json()) as { ip: string | null }).ip).toBe("203.0.113.7")
  })

  it("false, [] and an absent key boot", () => {
    expect(() => setConfigs({})).not.toThrow()
    expect(() => setConfigs({ http: {} })).not.toThrow()
    expect(() => setConfigs({ http: { trustProxy: false } })).not.toThrow()
    expect(() => setConfigs({ http: { trustProxy: [] } })).not.toThrow()
  })
})

describe("trusted proxy for request.ip(): a config load this package never validated", () => {
  const ENTRY = "[@laratype/http] http.trustProxy: invalid entry"
  const INVALID = `${ENTRY} "10.0.0.0/33": expected an IPv4 or IPv6 address, a CIDR range, or loopback or uniquelocal`

  /**
   * Loads configs as a boot whose config load ran before `@laratype/http` was imported: only the validators registered
   * by then run, and this package's is not one of them. The list is restored whatever `setConfigs` does.
   */
  const loadUnvalidated = (configs: Readonly<Record<string, unknown>>): void => {
    const registered = store.__laratype_configValidators
    store.__laratype_configValidators = []
    try {
      setConfigs(configs)
    } finally {
      store.__laratype_configValidators = registered
    }
  }

  /** `bootApp` with the configs loaded after `mountConnInfo`, as `sauf dev` does (mount, then `bootProvider`). */
  const bootAppLoadingLate = (trustProxy: TrustProxy) => {
    const container = new Container({ deps: depsRegistry })
    const app = new Hono()
    mountConnInfo(app, nodeConnInfo)
    loadUnvalidated({ http: { trustProxy } })
    container.instance(HTTP_APP, app)
    new RequestKernel(container).boot()
    new ResponseKernel(container).boot()
    app.get("/ip", RequestKernel.handle({ method: "get", path: "/ip", controller: [WhoAmI, "index"] }))
    return app
  }

  it("the kernel boot fails with the section's exact text", () => {
    // mountConnInfo ran before the configs loaded, so only the kernel boot can validate them
    expect(() => bootAppLoadingLate(["10.0.0.0/33"])).toThrow(new TypeError(INVALID))
  })

  it("mountConnInfo fails with the same text when the configs loaded first", () => {
    loadUnvalidated({ http: { trustProxy: ["10.0.0.0/33"] } })
    expect(() => mountConnInfo(new Hono(), nodeConnInfo)).toThrow(new TypeError(INVALID))
  })

  it("the kernel boot compiles a valid list, so ip() resolves through the proxy", async () => {
    const app = bootAppLoadingLate(["10.0.0.0/8"])
    const response = await app.request("/ip", { headers: { "x-forwarded-for": "203.0.113.7" } }, envFor("node", "10.0.0.2"))
    expect(((await response.json()) as { ip: string | null }).ip).toBe("203.0.113.7")
  })

  it("mountConnInfo compiles a valid list too", async () => {
    loadUnvalidated({ http: { trustProxy: ["10.0.0.0/8"] } })
    const { app } = bootApp(nodeConnInfo)
    const response = await app.request("/ip", { headers: { "x-forwarded-for": "203.0.113.7" } }, envFor("node", "10.0.0.2"))
    expect(((await response.json()) as { ip: string | null }).ip).toBe("203.0.113.7")
  })

  it("resolveClientAddress validates the store instead of reading an unvalidated list as off", () => {
    loadUnvalidated({ http: { trustProxy: ["10.0.0.0/33"] } })
    const ctx = { req: { header: (): undefined => undefined } } as unknown as Context
    expect(() => resolveClientAddress(ctx, "10.0.0.2")).toThrow(new TypeError(INVALID))
  })

  it("with the validator registered, the same list still fails at setConfigs", () => {
    expect(() => setConfigs({ http: { trustProxy: ["10.0.0.0/33"] } })).toThrow(new TypeError(INVALID))
  })
})

describe("trusted proxy for request.ip(): the throttle counts the resolved address", () => {
  it("two proxies that saw the same client share its bucket; another client keeps its own", async () => {
    setConfigs({ http: { trustProxy: ["10.0.0.0/8"] } })
    const { app, keys } = bootApp(nodeConnInfo)
    await app.request("/throttle", { headers: { "x-forwarded-for": "203.0.113.7" } }, envFor("node", "10.0.0.2"))
    await app.request("/throttle", { headers: { "x-forwarded-for": "203.0.113.7" } }, envFor("node", "10.0.0.3"))
    await app.request("/throttle", { headers: { "x-forwarded-for": "203.0.113.8" } }, envFor("node", "10.0.0.2"))
    expect(keys).toHaveLength(3)
    expect(keys[0]).toBe(keys[1])
    expect(keys[2]).not.toBe(keys[0])
    expect(keys[0]!.endsWith(" 203.0.113.7")).toBe(true)
    expect(keys[2]!.endsWith(" 203.0.113.8")).toBe(true)
  })

  it("the malformed-hop rows count in the proxy's bucket, not an unthrottled one", async () => {
    const result = await resolve(["10.0.0.0/8"], "node", "10.0.0.2", "unknown")
    expect(result.ip).toBe("10.0.0.2")
    expect(result.bucket).toBe("10.0.0.2")
  })
})
