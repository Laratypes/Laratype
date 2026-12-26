import 'reflect-metadata'
import { describe, expect, it } from 'vitest'
import { Hono } from 'hono'
import { TrieRouter } from 'hono/router/trie-router'
import { defineApi, defineContract, endpoint } from '@laratype/contract'
import { Controller, Route, defineRouteGroup } from '../../src/index'

const anything = { '~standard': { version: 1, vendor: 'test', validate: (value: unknown) => ({ value }) } } as const

class PingController extends Controller {
  index() {
    return { route: 'ping' }
  }
}

class ShowController extends Controller {
  show(ctx: { params: Record<string, string> }) {
    return { route: 'v', params: ctx.params }
  }
}

class IndexController extends Controller {
  index() {
    return { route: 'v', params: {} }
  }
}

class LegacyController extends Controller {
  show(request: { param(): Record<string, string> }) {
    return { route: 'legacy', params: request.param() }
  }
}

const ping = defineContract()({ index: endpoint.get('/').response(anything) })
const pingTree = defineApi({ ping: { contract: ping, path: '/api/ping', scopes: [] } })

describe('route path refusal', () => {
  it('refuses a bad endpoint param regex at endpoint definition', () => {
    const path = String.raw`/x/:p{[\.*$]}`
    const pattern = String.raw`[\.*$]`
    expect(() => endpoint.get(path as `/${string}`)).toThrow(
      `[@laratype/contract] endpoint.get(): route ${JSON.stringify(path)}: param "p": the regex ${JSON.stringify(pattern)} contains ".*$"; a param regex must not contain "#" or "@" followed by a digit, or ".*$"`,
    )
  })

  it('refuses a bad api.base prefix param at defineApi', () => {
    const contract = defineContract()({ index: endpoint.get('/').response(anything) })
    const path = String.raw`/api/:base{[\.*$]}/users`
    const pattern = String.raw`[\.*$]`
    expect(() => defineApi({ users: { contract, path, scopes: [] } } as never)).toThrow(
      `[@laratype/contract] defineApi: "users": route ${JSON.stringify(path)}: param "base": the regex ${JSON.stringify(pattern)} contains ".*$"; a param regex must not contain "#" or "@" followed by a digit, or ".*$"`,
    )
  })

  it('refuses a bad plain segment in the full joined contract path at Route.api', () => {
    const contract = defineContract()({ show: endpoint.get('/a|b').response(anything) })
    const tree = defineApi({ users: { contract, path: '/api/:base', scopes: [] } })
    expect(() => Route.api(tree, (r) => [r.contract(contract, ShowController as never)])).toThrow(
      '[@laratype/http] Route.api: users.show (GET /api/:base/a|b): the segment "a|b" contains "|"; a literal segment of a route path with a param or wildcard must not contain "|", "{", "}", "?", or "#" or "@" followed by a digit',
    )
  })

  it('refuses a bad ad-hoc param regex and a bad plain segment at Route.api', () => {
    const path = String.raw`/api/v/:p{[\.*$]}`
    const pattern = String.raw`[\.*$]`
    expect(() =>
      Route.api(pingTree, (r) => [r.contract(ping, PingController as never), r.get(path, () => 'bad')]),
    ).toThrow(
      `[@laratype/http] Route.api: r.get('${path}'): param "p": the regex ${JSON.stringify(pattern)} contains ".*$"; a param regex must not contain "#" or "@" followed by a digit, or ".*$"`,
    )
    expect(() =>
      Route.api(pingTree, (r) => [r.contract(ping, PingController as never), r.get('/api/a|b/:id', () => 'bad')]),
    ).toThrow(
      '[@laratype/http] Route.api: r.get(\'/api/a|b/:id\'): the segment "a|b" contains "|"; a literal segment of a route path with a param or wildcard must not contain "|", "{", "}", "?", or "#" or "@" followed by a digit',
    )
  })

  it('refuses a bad 0.5 route path at registration, on the full joined path with its prefix', () => {
    const pattern = String.raw`[\.*$]`
    const path = String.raw`/v/:p{[\.*$]}`
    const app = new Hono()
    expect(() =>
      defineRouteGroup(
        '/api',
        { path, method: 'get', controller: [LegacyController, 'show'] } as never,
        { apps: app } as never,
      ),
    ).toThrow(
      `[@laratype/http] route GET ${JSON.stringify(`/api${path}`)}: param "p": the regex ${JSON.stringify(pattern)} contains ".*$"; a param regex must not contain "#" or "@" followed by a digit, or ".*$"`,
    )
    const basePattern = String.raw`[\.*$]`
    const basePath = String.raw`/:base{[\.*$]}`
    expect(() =>
      defineRouteGroup(
        '/api',
        {
          path: basePath,
          children: [{ path: '/users', method: 'get', controller: [LegacyController, 'show'] }],
        } as never,
        { apps: app } as never,
      ),
    ).toThrow(
      `[@laratype/http] route GET ${JSON.stringify(`/api${basePath}/users`)}: param "base": the regex ${JSON.stringify(basePattern)} contains ".*$"; a param regex must not contain "#" or "@" followed by a digit, or ".*$"`,
    )
    expect(() =>
      defineRouteGroup(
        '/api/a|b',
        { path: '/users/:id', method: 'get', controller: [LegacyController, 'show'] } as never,
        { apps: app } as never,
      ),
    ).toThrow(
      '[@laratype/http] route GET "/api/a|b/users/:id": the segment "a|b" contains "|"; a literal segment of a route path with a param or wildcard must not contain "|", "{", "}", "?", or "#" or "@" followed by a digit',
    )
  })

  it('does not check a path without a param or a wildcard', () => {
    expect(() => endpoint.get('/a|b')).not.toThrow()
    expect(() =>
      Route.api(pingTree, (r) => [r.contract(ping, PingController as never), r.get('/a|b', () => 'ok')]),
    ).not.toThrow()
    const app = new Hono()
    expect(() =>
      defineRouteGroup('/api/a|b', { path: '/users', method: 'get', controller: [LegacyController, 'show'] } as never, {
        apps: app,
      } as never),
    ).not.toThrow()
  })

  it('accepts the ? forms of a param accepted by the rule', () => {
    expect(() => endpoint.get('/x/:id?')).not.toThrow()
    expect(() => endpoint.get('/x/:id{[0-9]+}?')).not.toThrow()
    expect(() =>
      Route.api(pingTree, (r) => [r.contract(ping, PingController as never), r.get('/x/:id?/y', () => 'ok')]),
    ).not.toThrow()
    const app = new Hono()
    expect(() =>
      defineRouteGroup('/api', { path: '/x/:id?/y', method: 'get', controller: [LegacyController, 'show'] } as never, {
        apps: app,
      } as never),
    ).not.toThrow()
  })

  it('refuses a mid-path ? after a regex and a regex with "/" when the path ends with ?', () => {
    const incomplete = (path: string) =>
      `[@laratype/http] Route.api: r.get('${path}'): the segment ${JSON.stringify(path.split('/')[3])} is not a complete param; write ":name" or ":name{regex}" (a trailing "?" is optional only when the path ends with "?")`
    for (const path of ['/api/c/:p{a|admin}?/y', '/api/c/:p{[0-9]+}?/y']) {
      expect(() =>
        Route.api(pingTree, (r) => [r.contract(ping, PingController as never), r.get(path, () => 'ok')]),
      ).toThrow(incomplete(path))
    }
    for (const pattern of ['[^/]+', 'a/b']) {
      const path = `/x/:p{${pattern}}?`
      expect(() => endpoint.get(path as `/${string}`)).toThrow(
        `[@laratype/contract] endpoint.get(): route ${JSON.stringify(path)}: param "p": the regex ${JSON.stringify(pattern)} contains "/", which a param regex must not contain when the path ends with "?"`,
      )
      expect(() =>
        Route.api(pingTree, (r) => [r.contract(ping, PingController as never), r.get(path, () => 'ok')]),
      ).toThrow(
        `[@laratype/http] Route.api: r.get('${path}'): param "p": the regex ${JSON.stringify(pattern)} contains "/", which a param regex must not contain when the path ends with "?"`,
      )
    }
  })

  it('refuses an incomplete colon segment and an unbalanced brace in an ad-hoc or 0.5 path', () => {
    for (const path of ['/api/c/:ext{x}|admin', '/api/c/:{x}|admin', '/api/c/:', '/api/c/:x{a}(?:)|.']) {
      const segment = path.split('/')[3]!
      expect(() =>
        Route.api(pingTree, (r) => [r.contract(ping, PingController as never), r.get(path, () => 'ok')]),
      ).toThrow(
        `[@laratype/http] Route.api: r.get('${path}'): the segment ${JSON.stringify(segment)} is not a complete param; write ":name" or ":name{regex}" (a trailing "?" is optional only when the path ends with "?")`,
      )
    }
    const app = new Hono()
    for (const [suffix, token] of [
      ['/:a}b', '}'],
      ['/{/*', '{'],
    ] as const) {
      const path = `/api${suffix}`
      expect(() =>
        Route.api(pingTree, (r) => [r.contract(ping, PingController as never), r.get(path, () => 'ok')]),
      ).toThrow(`[@laratype/http] Route.api: r.get('${path}'): the path has an unbalanced ${JSON.stringify(token)}`)
      expect(() =>
        defineRouteGroup(
          '/api',
          { path: suffix, method: 'get', controller: [LegacyController, 'show'] } as never,
          { apps: app } as never,
        ),
      ).toThrow(`[@laratype/http] route GET ${JSON.stringify(path)}: the path has an unbalanced ${JSON.stringify(token)}`)
    }
  })

  it('refuses regex punctuation in a literal directly after a regex param', () => {
    for (const token of ['(', ')', '[', ']', '\\', '+', '^', '$']) {
      const segment = `${token}draft`
      const path = `/api/u/:id{[0-9]+}/${segment}`
      expect(() =>
        Route.api(pingTree, (r) => [r.contract(ping, PingController as never), r.get(path, () => 'ok')]),
      ).toThrow(
        `[@laratype/http] Route.api: r.get('${path}'): the segment ${JSON.stringify(segment)} contains ${JSON.stringify(token)}; a literal segment directly after a regex param must not contain "(", ")", "[", "]", "\\", "+", "^" or "$"`,
      )
    }
    for (const path of ['/api/u/:id{[0-9]+}/v1.0', '/api/u/:id{[0-9]+}/draft', '/api/u/:id{[0-9]+}/*']) {
      expect(() =>
        Route.api(pingTree, (r) => [r.contract(ping, PingController as never), r.get(path, () => 'ok')]),
      ).not.toThrow()
    }
  })
})

describe('route paths that are accepted keep serving', () => {
  it('serves a contract endpoint param, an api.base param, an ad-hoc route and a 0.5 route', async () => {
    const users = defineContract()({ show: endpoint.get('/:id{[0-9]+}').response(anything) })
    const usersTree = defineApi({ users: { contract: users, path: '/api/users', scopes: [] } })
    const usersApp = new Hono()
    Route.api(usersTree, (r) => [r.contract(users, ShowController as never)]).mount(usersApp)
    const usersRes = await usersApp.request('/api/users/7')
    expect(await usersRes.json()).toEqual({ route: 'v', params: { id: '7' } })

    const things = defineContract()({ index: endpoint.get('/').response(anything) })
    const baseTree = defineApi({ things: { contract: things, path: '/api/:base{[a-z0-9]+}/things', scopes: [] } })
    const baseApp = new Hono()
    Route.api(baseTree, (r) => [r.contract(things, IndexController as never)]).mount(baseApp)
    const baseRes = await baseApp.request('/api/v2/things')
    expect(await baseRes.json()).toEqual({ route: 'v', params: {} })

    const withBase = defineContract()({ show: endpoint.get('/:id{[a-z]+}').response(anything) })
    const prefixedTree = defineApi({ items: { contract: withBase, path: '/api/:base{[a-z0-9]+}/items', scopes: [] } })
    const prefixedApp = new Hono()
    Route.api(prefixedTree, (r) => [r.contract(withBase, ShowController as never)]).mount(prefixedApp)
    const prefixedRes = await prefixedApp.request('/api/v2/items/ada')
    expect(await prefixedRes.json()).toEqual({
      route: 'v',
      params: { base: 'v2', id: 'ada' },
    })

    const adHocApp = new Hono()
    Route.api(pingTree, (r) => [
      r.contract(ping, PingController as never),
      r.get('/adhoc/:name{[a-z]+}', (_req, params) => ({ route: 'ad-hoc', params })),
    ]).mount(adHocApp)
    const adHocRes = await adHocApp.request('/adhoc/ada')
    expect(await adHocRes.json()).toEqual({ route: 'ad-hoc', params: { name: 'ada' } })

    const legacyApp = new Hono()
    defineRouteGroup(
      '/api',
      { path: '/legacy/:name{[a-z]+}', method: 'get', controller: [LegacyController, 'show'] } as never,
      { apps: legacyApp } as never,
    )
    const legacyResponse = await legacyApp.request('/api/legacy/ada')
    expect(await legacyResponse.json()).toEqual({
      route: 'legacy',
      params: { name: 'ada' },
    })
  })

  it('accepts (?!admin).+ and routes with it', async () => {
    const users = defineContract()({ show: endpoint.get('/:name{(?!admin).+}').response(anything) })
    const tree = defineApi({
      users: { contract: users, path: '/users', scopes: [] },
      other: { contract: ping, path: '/other', scopes: [] },
    })
    const app = new Hono()
    Route.api(tree, (r) => [r.contract(users, ShowController as never), r.contract(ping, PingController as never)]).mount(
      app,
    )
    expect(await (await app.request('/users/ada')).json()).toEqual({ route: 'v', params: { name: 'ada' } })
    expect((await app.request('/users/admin')).status).toBe(404)
    expect(await (await app.request('/other')).json()).toEqual({ route: 'ping' })
  })

  const ordinary: Array<[pattern: string, sample: string]> = [
    ['[0-9]+', '123'],
    ['[a-z0-9]+', 'abc123'],
    ['[a-z0-9_-]+', 'a_b-1'],
    ['[a-zA-Z0-9_-]+', 'Ab_1-x'],
    ['[a-z]+', 'ada'],
    ['[a-z-]+', 'a-b'],
    ['[a-z-0]+', 'a-0'],
    ['[-a]+', '-a'],
    ['[\\d-]+', '1-2'],
    ['[A-Za-z_]\\w*', 'Foo_1'],
    ['\\d+', '42'],
    ['\\d{4}', '2026'],
    ['v\\d+', 'v2'],
    ['\\d{2,3}', '123'],
    ['[a-z]{2,3}', 'abc'],
    ['[0-9]{2,4}', '1234'],
    ['[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', '0123abcd-0000-1111-2222-333344445555'],
    ['([\\w ]+)', 'ada'],
    ['.+', 'a'],
    ['.*', 'a'],
    ['.+/.+', 'a/b'],
    ['a/b{2}', 'a/bb'],
    ['a|.+/.+', 'a'],
    ['a/b|a/b/c', 'a/b/c'],
    ['(a)|.+/.+', 'a'],
    ['(.+)/(.+)', 'a/b'],
    ['[a-z/]+', 'a/b'],
    ['[a-z]+/[0-9]+', 'a/12'],
    ['[^/]+', 'a'],
    ['[^.]+', 'a'],
    ['[^]+', 'a'],
    ['.+?/.+?', 'a/b'],
    ['a.*', 'abc'],
    ['(?:json|xml)', 'json'],
    ['(?:acme|zzz)', 'zzz'],
    ['acme|zzz', 'acme'],
    ['x|members', 'x'],
    ['(a)|b', 'a'],
    ['acme[,-0]members', 'acme-members'],
    ['a[^x]b', 'a-b'],
    ['[\\w ]+', 'ada'],
    ['a(?<=a)b', 'ab'],
    ['(?<!x)a', 'a'],
    ['(?=a)a', 'a'],
    ['(a|b)', 'b'],
    ['((a))', 'a'],
    ['(?:a)', 'a'],
    ['a{2}', 'aa'],
    ['a{2,}', 'aaaa'],
    ['a{2,4}?', 'aa'],
    ['\\x31', '1'],
    ['[\\x30-\\x39]+', '123'],
    ['\\u0041', 'A'],
    ['a\\x2fraw', 'a/raw'],
    ['zzz\\u002fa', 'zzz/a'],
    ['a*', 'aaa'],
    ['public|draft', 'public'],
  ]

  it('proves every ordinary regex from docs/v1, examples and tests on both routers', async () => {
    for (const makeRouter of [() => new Hono(), () => new Hono({ router: new TrieRouter() })]) {
      const app = makeRouter()
      const adHoc = ordinary.map(([pattern], index) =>
        Route.api(pingTree, (r) => [
          r.contract(ping, PingController as never),
          r.get(`/n${index}/:p{${pattern}}`, (_req, params) => ({ route: 'v', params })),
        ]).mount(app),
      )
      expect(adHoc.length).toBe(ordinary.length)
      for (let index = 0; index < ordinary.length; index++) {
        const [pattern, sample] = ordinary[index]!
        const res = await app.request(`/n${index}/${sample}`)
        expect(res.status, `${pattern} ${sample}`).toBe(200)
        expect(await res.json(), `${pattern} ${sample}`).toEqual({ route: 'v', params: { p: sample } })
      }
    }
  })
})

/** Deterministic PRNG for the seeded route property (mulberry32). */
const random = (seed: number) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

interface RouteSpec {
  readonly method: 'get' | 'delete'
  readonly pattern: string
  readonly sample: string
}

const generatedPatterns: ReadonlyArray<(rng: () => number) => { readonly pattern: string; readonly sample: string }> = [
  () => ({ pattern: '(?:foo|bar)', sample: 'foo' }),
  (rng) => {
    const literal = rng() < 0.5 ? 'a' : 'x1'
    return { pattern: `${literal}[a-z0-9]+`, sample: `${literal}abc` }
  },
  (rng) => ({
    pattern: '[a-z0-9]+',
    sample: `a${Math.floor(rng() * 100)}`,
  }),
  (rng) => ({
    pattern: `[0-9]{${1 + Math.floor(rng() * 2)},${3 + Math.floor(rng() * 2)}}`,
    sample: '123',
  }),
  () => ({ pattern: '(?:foo|bar)[0-9]+', sample: 'foo12' }),
  (rng) => ({ pattern: 'foo|bar', sample: rng() < 0.5 ? 'foo' : 'bar' }),
  () => ({ pattern: '[a-z]+(?:-[a-z]+)*', sample: 'a-b' }),
  () => ({ pattern: 'foo.*', sample: 'foobar' }),
  () => ({ pattern: 'foo.+', sample: 'foobar' }),
  () => ({ pattern: '[a-f]{2,4}', sample: 'beef' }),
  () => ({ pattern: 'v\\d+', sample: 'v12' }),
  () => ({ pattern: '.+/.+', sample: 'a/b' }),
  () => ({ pattern: 'a/.+', sample: 'a/x1' }),
  () => ({ pattern: 'a/b{2}', sample: 'a/bb' }),
  () => ({ pattern: '\\d+-\\d+', sample: '12-34' }),
  () => ({ pattern: '(?:a|b)c[0-9]*', sample: 'ac12' }),
  () => ({ pattern: '[a-z]+(?:/[a-z]+)?', sample: 'abc' }),
  () => ({ pattern: 'x[0-9]+|[a-z]{2}', sample: 'x42' }),
  // Patterns that do not boot are skipped by the property: these are refused at registration.
  () => ({ pattern: String.raw`a#0#0`, sample: 'a' }),
  () => ({ pattern: String.raw`a@0`, sample: 'a' }),
  () => ({ pattern: String.raw`[\.*$]`, sample: 'a' }),
  () => ({ pattern: String.raw`a.*$`, sample: 'a' }),
  () => ({ pattern: 'a)|(?:b', sample: 'a' }),
  () => ({ pattern: '(?<n>a)', sample: 'a' }),
  () => ({ pattern: String.raw`a\1`, sample: 'a' }),
  () => ({ pattern: String.raw`a{2}/x`, sample: 'aa/x' }),
]

const generateApp = (rng: () => number, maxRoutes: number) => {
  const count = 1 + Math.floor(rng() * maxRoutes)
  const specs: RouteSpec[] = []
  for (let index = 0; index < count; index++) {
    const made = generatedPatterns[Math.floor(rng() * generatedPatterns.length)]!(rng)
    const method = rng() < 0.75 ? 'get' : 'delete'
    specs.push({ method, pattern: made.pattern, sample: made.sample })
  }
  return specs
}

const routePatternFor = (index: number, spec: RouteSpec) => `/r${index}/:p{${spec.pattern}}`

const oracleFor = (index: number, spec: RouteSpec, method: string, path: string) => {
  if (method.toUpperCase() !== spec.method.toUpperCase()) return undefined
  if (!path.startsWith(`/r${index}/`)) return undefined
  let match: RegExpExecArray | null
  try {
    match = new RegExp(`^/r${index}/((?:${spec.pattern}))$`).exec(path)
  } catch {
    return undefined
  }
  return match === null ? null : { param: match[1] }
}

const propertyCases = (() => {
  const raw = process.env.ROUTE_REGEX_PROPERTY_CASES
  if (raw === undefined || raw === '') return 400
  const parsed = Number(raw)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 400
})()

const propertySeed = 0x5eed1234

describe('seeded route matching property (both routers)', () => {
  for (const [routerName, makeApp] of [
    ['SmartRouter', () => new Hono()],
    ['TrieRouter', () => new Hono({ router: new TrieRouter() })],
  ] as const) {
    it(`every request reaches the route whose own regex matches it or 404 (${routerName}, ${propertyCases} cases)`, async () => {
      const rng = random(propertySeed)
      let checked = 0
      let booted = 0
      let skipped = 0
      for (let attempt = 0; attempt < propertyCases * 5 && checked < propertyCases; attempt++) {
        const specs = generateApp(rng, 4)
        const app = makeApp()
        try {
          Route.api(pingTree, (r) => [
            r.contract(ping, PingController as never),
            ...specs.map((spec, index) => {
              const handler = (_req: unknown, params: Record<string, string>) => ({ route: index, params })
              return spec.method === 'delete'
                ? r.delete(routePatternFor(index, spec), handler)
                : r.get(routePatternFor(index, spec), handler)
            }),
          ]).mount(app)
          booted++
        } catch {
          skipped++
          continue
        }
        const perApp = Math.min(propertyCases - checked, 1 + Math.floor(rng() * 4))
        for (let request = 0; request < perApp; request++) {
          const index = Math.floor(rng() * specs.length)
          const spec = specs[index]!
          const method = rng() < 0.15 ? 'POST' : rng() < 0.5 ? 'GET' : 'DELETE'
          const valueSource = specs[Math.floor(rng() * specs.length)]!
          const sample = rng() < 0.85 ? valueSource.sample : rng() < 0.5 ? 'unknown' : ''
          const pathKind = rng()
          const path =
            pathKind < 0.75
              ? `/r${index}/${sample}`
              : pathKind < 0.85
                ? `/r${index}`
                : pathKind < 0.95
                  ? `/r${index}/${sample}/extra`
                  : `/other/${sample}`
          const oracle = method === 'POST' ? undefined : oracleFor(index, spec, method, path)
          const res = await app.request(path, { method })
          checked++
          if (oracle === undefined || oracle === null) {
            expect(res.status, `${routerName} ${method} ${path} ${JSON.stringify(specs)}`).toBe(404)
          } else {
            expect(res.status, `${routerName} ${method} ${path} ${JSON.stringify(specs)}`).toBe(200)
            expect(await res.json(), `${routerName} ${method} ${path}`).toEqual({
              route: index,
              params: { p: oracle.param },
            })
          }
        }
      }
      expect(booted, `${routerName} booted apps`).toBeGreaterThan(0)
      expect(checked, `${routerName} checked requests`).toBe(propertyCases)
    })
  }
})

const rawAlphabet = ':{}()[]|?*+.\\/#@^$0123456789abcdefghijklmnopqrstuvwxyz'

const randomRawText = (rng: () => number, min: number, max: number) => {
  const length = min + Math.floor(rng() * (max - min + 1))
  let text = ''
  for (let index = 0; index < length; index++) text += rawAlphabet[Math.floor(rng() * rawAlphabet.length)]
  return text
}

const rawLettersAndDigits = '0123456789abcdefghijklmnopqrstuvwxyz'
const randomWord = (rng: () => number, min: number, max: number) => {
  const length = min + Math.floor(rng() * (max - min + 1))
  let text = ''
  for (let index = 0; index < length; index++) {
    text += rawLettersAndDigits[Math.floor(rng() * rawLettersAndDigits.length)]
  }
  return text
}

const generateRawRoutePath = (rng: () => number) => {
  const kind = Math.floor(rng() * 4)
  if (kind === 0) {
    const count = 1 + Math.floor(rng() * 3)
    const segments: string[] = []
    for (let index = 0; index < count; index++) {
      const body = randomRawText(rng, 0, 7)
      segments.push(rng() < 0.5 ? `:${body}` : body === '' ? randomRawText(rng, 1, 6) : body)
    }
    return `/api/${segments.join('/')}`
  }
  if (kind === 1) {
    // raw path ends with "?": optional param segments before the end too
    return `/api/:${randomWord(rng, 1, 3)}?/${randomRawText(rng, 0, 4)}/:${randomWord(rng, 1, 3)}?`
  }
  if (kind === 2) {
    // raw path does not end with "?": plain :name? and :name{regex}? both generated
    const name = randomWord(rng, 1, 3)
    const optional = rng() < 0.5 ? `:${name}?` : `:${name}{${randomRawText(rng, 0, 4)}}?`
    return `/api/${optional}/${randomRawText(rng, 0, 4)}/${randomWord(rng, 1, 3)}`
  }
  // raw path ends with "?": a param regex contains "/"
  return `/api/:${randomWord(rng, 1, 3)}{${randomRawText(rng, 0, 3)}/${randomRawText(rng, 0, 3)}}?`
}

describe('seeded raw route path property (both routers)', () => {
  for (const [routerName, makeApp] of [
    ['SmartRouter', () => new Hono()],
    ['TrieRouter', () => new Hono({ router: new TrieRouter() })],
  ] as const) {
    it(`accepted paths keep each route reachable (${routerName}, ${propertyCases} cases)`, async () => {
      const rng = random(propertySeed ^ 0x5a17)
      let booted = 0
      let skipped = 0
      for (let testCase = 0; testCase < propertyCases; testCase++) {
        const path = generateRawRoutePath(rng)
        const app = makeApp()
        let routes
        try {
          routes = Route.api(pingTree, (r) => [
            r.contract(ping, PingController as never),
            r.get('/api/sibling', () => ({ route: 'sibling' })),
            r.get('/api/force/:x{.*}', () => ({ route: 'force' })),
            r.get(path, () => ({ route: 'candidate' })),
          ])
        } catch (error) {
          if (error instanceof Error && error.message.startsWith('[@laratype/http]')) {
            skipped++
            continue
          }
          throw error
        }
        routes.mount(app)
        const sibling = await app.request('/api/sibling')
        expect(sibling.status, `${routerName} ${path}`).toBe(200)
        expect(await sibling.json(), `${routerName} ${path}`).toEqual({ route: 'sibling' })
        for (const probe of ['/api/a', '/api/0']) await app.request(probe)
        booted++
      }
      expect(booted, `${routerName} booted apps`).toBeGreaterThan(0)
      expect(booted + skipped, `${routerName} cases`).toBe(propertyCases)
    })
  }
})
