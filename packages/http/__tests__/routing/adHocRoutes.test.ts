import { afterEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { TrieRouter } from 'hono/router/trie-router'
import { splitRoutingPath } from 'hono/utils/url'
import { Facade } from '@laratype/core'
import { ModelBindingRegistry } from '@laratype/support'
import { apiRoutes, defineApi, defineContract, endpoint } from '@laratype/contract'
import { Controller, Middleware, Route } from '../../src/index'
import type { ApiRoutes } from '../../src/index'

// Ad-hoc routes (H12 #139): `r.get('/health', () => 'ok')` next to the contract routes of a Route.api group
const anything = { '~standard': { version: 1, vendor: 'test', validate: (value: unknown) => ({ value }) } } as const
const users = defineContract()({ show: endpoint.get('/:id').response(anything) })
const appApi = defineApi({ users: { contract: users, path: '/api/users', scopes: [] } })

class UserController extends Controller {
  // A contract route's handler gets the ctx (H3 #106), not the 0.5 request
  show(ctx: { params: { id: string } }) { return { id: ctx.params.id } }
}

const calls: string[] = []
class Audit extends Middleware {
  async handle(request: any, res: Response, next: (request: any) => unknown) {
    calls.push('audit')
    return next(request)
  }
}

const mount = (routes: ApiRoutes) => {
  const app = new Hono()
  return { app, entries: routes.mount(app) }
}

afterEach(() => {
  calls.length = 0
  vi.restoreAllMocks()
})

describe('ad-hoc routes', () => {
  const routes = Route.api(appApi, (r) => [
    r.contract(users, UserController),
    r.get('/health', () => 'ok'),
    r.get('/hello/:name', (req, { name }) => ({ hello: name })),
    r.post('/echo', async (req) => ({ echo: req.input('text') })),
    r.put('/items/:id', (req, { id }) => ({ put: id })),
    r.patch('/items/:id', (req, { id }) => ({ patch: id })),
    r.delete('/items/:id', (req, { id }) => ({ delete: id })),
    r.middleware(Audit).get('/audited', () => ({ audited: true })),
  ])

  it('serves the handler result as a controller method result, at the path as written', async () => {
    const { app } = mount(routes)
    const health = await app.request('/health')
    expect(health.status).toBe(200)
    expect(await health.text()).toBe('ok')
    expect(await (await app.request('/hello/ada')).json()).toEqual({ hello: 'ada' })
    expect(await (await app.request('/api/users/7')).json()).toEqual({ id: '7' })
  })

  it('serves every method', async () => {
    const { app } = mount(routes)
    const echo = await app.request('/echo', { method: 'POST', body: JSON.stringify({ text: 'hi' }), headers: { 'Content-Type': 'application/json' } })
    expect(echo.status).toBe(200)
    expect(await echo.json()).toEqual({ echo: 'hi' })
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      expect(await (await app.request('/items/3', { method })).json()).toEqual({ [method.toLowerCase()]: '3' })
    }
    expect((await app.request('/health', { method: 'POST' })).status).toBe(404)
  })

  it('runs the middleware of the builder', async () => {
    const { app } = mount(routes)
    expect(await (await app.request('/audited')).json()).toEqual({ audited: true })
    expect(calls).toEqual(['audit'])
    await app.request('/health')
    expect(calls).toEqual(['audit'])
  })

  it('passes the raw path params, with no 0.5 model binding', async () => {
    const lookup = vi.fn(() => ({ bound: true }))
    ModelBindingRegistry.current().bindings = { name: lookup }
    try {
      const { app } = mount(routes)
      expect(await (await app.request('/hello/ada')).json()).toEqual({ hello: 'ada' })
      expect(lookup).not.toHaveBeenCalled()
    } finally {
      ModelBindingRegistry.current().bindings = {}
      Facade.setFacadeApplication(undefined)
    }
  })

  it('keeps ad-hoc routes out of the contract routes, so OpenAPI and typegen never see them', () => {
    const { entries } = mount(routes)
    expect(routes.routes.map((e) => e.name)).toEqual(['users.show'])
    expect(apiRoutes(appApi).map((e) => e.name)).toEqual(['users.show'])
    expect(routes.adHoc.map((e) => [e.method, e.path])).toEqual([
      ['get', '/health'], ['get', '/hello/:name'], ['post', '/echo'], ['put', '/items/:id'], ['patch', '/items/:id'], ['delete', '/items/:id'], ['get', '/audited'],
    ])
    // The registry: the contract routes, then the ad-hoc ones, which have no name or controller
    expect(entries).toEqual([...routes.routes, ...routes.adHoc])
    const audited = routes.adHoc[6]!
    expect(audited).toEqual({ method: 'get', path: '/audited', name: undefined, controller: undefined, handler: expect.any(Function), middleware: [Audit], domain: undefined })
    expect(Object.isFrozen(audited)).toBe(true)
  })

  it('keeps an ad-hoc route of another shape and the contract route reachable', async () => {
    const { app } = mount(
      Route.api(appApi, (r) => [
        r.contract(users, UserController),
        r.post('/api/users/me', () => ({ me: 'posted' })),
        r.get('/api/users/:id/export', (_req, { id }) => ({ export: id })),
      ]),
    )
    expect(await (await app.request('/api/users/7')).json()).toEqual({ id: '7' })
    expect(await (await app.request('/api/users/me', { method: 'POST' })).json()).toEqual({ me: 'posted' })
    expect(await (await app.request('/api/users/7/export')).json()).toEqual({ export: '7' })
  })

  it('.domain() applies to ad-hoc routes', async () => {
    const scoped = routes.domain('api.example.test')
    expect(scoped.adHoc.every((e) => e.domain === 'api.example.test')).toBe(true)
    const { app } = mount(scoped)
    expect(await (await app.request('http://api.example.test/health')).text()).toBe('ok')
    expect((await app.request('http://other.example.test/health')).status).toBe(404)
  })

  it('still needs every contract of the tree', () => {
    expect(() => Route.api(appApi, (r) => [r.get('/health', () => 'ok')] as never)).toThrow(
      '[@laratype/http] Route.api: contract "users" is not mounted (add r.contract())',
    )
  })

  it('rejects an ad-hoc route that repeats a contract route or another ad-hoc route', () => {
    expect(() => Route.api(appApi, (r) => [r.contract(users, UserController), r.get('/api/users/:id', () => 'shadowed')])).toThrow(
      "[@laratype/http] Route.api: r.get('/api/users/:id') is the same route as users.show",
    )
    expect(() => Route.api(appApi, (r) => [r.contract(users, UserController), r.get('/health', () => 'a'), r.get('/health', () => 'b')])).toThrow(
      "[@laratype/http] Route.api: r.get('/health') is the same route as another r.get('/health')",
    )
    // A param name does not change what a path matches
    expect(() => Route.api(appApi, (r) => [r.contract(users, UserController), r.get('/api/users/:user', () => 'shadowed')])).toThrow(
      "[@laratype/http] Route.api: r.get('/api/users/:user') is the same route as users.show",
    )
    // Hono serves a last optional param as two routes: /api/users/:id? also answers /api/users/:id
    expect(() => Route.api(appApi, (r) => [r.contract(users, UserController), r.get('/api/users/:x?', () => 'shadowed')])).toThrow(
      "[@laratype/http] Route.api: r.get('/api/users/:x?') is the same route as users.show",
    )
    expect(() => Route.api(appApi, (r) => [r.contract(users, UserController), r.get('/health', () => 'a'), r.get('/health/:check?', () => 'b')])).toThrow(
      "[@laratype/http] Route.api: r.get('/health/:check?') is the same route as another r.get('/health')",
    )
    // Another method or a trailing slash on the same path is another route; a pattern does not make one (H37 #322)
    expect(() => Route.api(appApi, (r) => [r.contract(users, UserController), r.get('/items', () => 'a'), r.get('/items/', () => 'b')])).not.toThrow()
    expect(() => Route.api(appApi, (r) => [r.contract(users, UserController), r.get('/health', () => 'a'), r.post('/health', () => 'b')])).not.toThrow()
  })

  it('rejects a path without a leading "/", a non-string path and a missing handler', () => {
    expect(() => Route.api(appApi, (r) => [r.contract(users, UserController), r.get('health' as '/health', () => 'ok')])).toThrow(
      "[@laratype/http] Route.api: r.get('health'): the path must start with \"/\"",
    )
    expect(() => Route.api(appApi, (r) => [r.contract(users, UserController), r.get(42 as never, () => 'ok')])).toThrow(
      "[@laratype/http] Route.api: r.get('42'): the path must start with \"/\"",
    )
    // Every non-string is refused as a path, never coerced or iterated as an array-like
    for (const path of [null, undefined, {}, { length: 1e9 }, Number.NaN, Number.POSITIVE_INFINITY, ['/health']]) {
      expect(() => Route.api(appApi, (r) => [r.contract(users, UserController), r.get(path as never, () => 'ok')])).toThrow(
        'the path must start with "/"',
      )
    }
    expect(() => Route.api(appApi, (r) => [r.contract(users, UserController), r.post('/echo', undefined as never)])).toThrow(
      "[@laratype/http] Route.api: r.post('/echo') needs a handler function",
    )
  })

  it('reads a long, a non-ASCII or a control-character path as the string it is', () => {
    const long = `/${'a'.repeat(10_000)}`
    // A lone surrogate and a control character are path bytes here, not an error of the check
    const odd = '/caf\u00e9/\uD800\u0007'
    const built = Route.api(appApi, (r) => [
      r.contract(users, UserController),
      r.get(long, () => 'long'),
      r.get(odd, () => 'odd'),
    ])
    expect(built.adHoc.map((entry) => entry.path)).toEqual([long, odd])
  })
})

// H37 #322: a more specific ad-hoc route would answer a contract route's requests without its scope middleware,
// policies and auth, and two contract routes with the same method and shape shadow each other with no error.
describe('the same-route check (H37 #322)', () => {
  // One controller for every fixture: these tests never call a handler, and fewer parameters is assignable
  class OkController extends Controller {
    index() { return { ok: true } }
    show() { return { ok: true } }
    flat() { return { ok: true } }
    lit() { return { ok: true } }
    raw() { return { ok: true } }
    store() { return { ok: true } }
  }
  const me = defineContract()({ index: endpoint.get('/me').response(anything) })
  const meApi = defineApi({ 'users.me': { contract: me, path: '/api/users', scopes: [] } })

  it('rejects an ad-hoc param with a constraint that can answer the contract param', () => {
    expect(() => Route.api(appApi, (r) => [r.contract(users, UserController), r.get('/api/users/:id{[0-9]+}', () => 'shadowed')])).toThrow(
      "[@laratype/http] Route.api: r.get('/api/users/:id{[0-9]+}') can match the same requests as users.show (GET /api/users/:id)",
    )
  })

  it('rejects a literal ad-hoc route that shadows the contract param, whichever is registered first', () => {
    const message = "[@laratype/http] Route.api: r.get('/api/users/me') can match the same requests as users.show (GET /api/users/:id)"
    expect(() => Route.api(appApi, (r) => [r.contract(users, UserController), r.get('/api/users/me', () => 'shadowed')])).toThrow(message)
    expect(() => Route.api(appApi, (r) => [r.get('/api/users/me', () => 'shadowed'), r.contract(users, UserController)])).toThrow(message)
  })

  it('rejects an ad-hoc param that can answer a contract literal', () => {
    expect(() => Route.api(meApi, (r) => [r.contract(me, OkController), r.get('/api/users/:x', () => 'shadowed')])).toThrow(
      "[@laratype/http] Route.api: r.get('/api/users/:x') can match the same requests as users.me.index (GET /api/users/me)",
    )
  })

  it('checks a last optional ad-hoc param in both of its registrations', () => {
    // /api/users/:x? is served as /api/users and /api/users/:x: the /api/users/:x form repeats users.show
    expect(() => Route.api(appApi, (r) => [r.contract(users, UserController), r.get('/api/users/:x?', () => 'shadowed')])).toThrow(
      "[@laratype/http] Route.api: r.get('/api/users/:x?') is the same route as users.show",
    )
    // The /api/users form repeats a contract route without a param
    const home = defineContract()({ index: endpoint.get('/').response(anything) })
    const homeApi = defineApi({ home: { contract: home, path: '/api/users', scopes: [] } })
    expect(() => Route.api(homeApi, (r) => [r.contract(home, OkController), r.get('/api/users/:x?', () => 'shadowed')])).toThrow(
      "[@laratype/http] Route.api: r.get('/api/users/:x?') is the same route as home.index",
    )
  })

  it('follows Hono strict routing for a trailing slash', () => {
    expect(() => Route.api(appApi, (r) => [r.contract(users, UserController), r.get('/api/users/:id/', () => 'slash')])).not.toThrow()
    expect(() =>
      Route.api(appApi, (r) => [r.contract(users, UserController), r.get('/items/', () => 'a'), r.get('/items/', () => 'b')]),
    ).toThrow("[@laratype/http] Route.api: r.get('/items/') is the same route as another r.get('/items/')")
    // Hono expands an optional param only when the path ends with it: /items/:id?/ is not /items/
    expect(() =>
      Route.api(appApi, (r) => [r.contract(users, UserController), r.get('/items/:id?/', () => 'a'), r.get('/items/', () => 'b')]),
    ).not.toThrow()
  })

  it('accepts ad-hoc routes that cannot answer a contract route', () => {
    // A different segment count, a different literal, a different method, and a constrained param that cannot span
    expect(() => Route.api(appApi, (r) => [r.contract(users, UserController), r.get('/api/users', () => 'list')])).not.toThrow()
    expect(() => Route.api(appApi, (r) => [r.contract(users, UserController), r.get('/api/people/:id', () => 'x')])).not.toThrow()
    expect(() => Route.api(appApi, (r) => [r.contract(users, UserController), r.post('/api/users/:id', () => 'x')])).not.toThrow()
    expect(() =>
      Route.api(appApi, (r) => [r.contract(users, UserController), r.get('/api/users/:id{[0-9]+}/export', () => 'x')]),
    ).not.toThrow()
  })

  it('rejects two contract routes with the same method and shape', () => {
    const one = defineContract()({ show: endpoint.get('/:id').response(anything) })
    const two = defineContract()({ show: endpoint.get('/:user').response(anything) })
    const tree = defineApi({
      one: { contract: one, path: '/api/users', scopes: [] },
      two: { contract: two, path: '/api/users', scopes: [] },
    })
    expect(() => Route.api(tree, (r) => [r.contract(one, OkController), r.contract(two, OkController)])).toThrow(
      '[@laratype/http] Route.api: one.show (GET /api/users/:id) and two.show (GET /api/users/:user) are the same route',
    )
  })

  it('rejects an ad-hoc route that overlaps an earlier ad-hoc route', () => {
    expect(() =>
      Route.api(appApi, (r) => [
        r.contract(users, UserController),
        r.get('/health/:id', () => 'a'),
        r.get('/health/:check{[0-9]+}', () => 'b'),
      ]),
    ).toThrow("[@laratype/http] Route.api: r.get('/health/:check{[0-9]+}') can match the same requests as another r.get('/health/:id')")
  })

  it('does not refuse two contract routes with the same shape but different methods', () => {
    const get = defineContract()({ show: endpoint.get('/:id').response(anything) })
    const post = defineContract()({ store: endpoint.post('/:id').response(anything) })
    const tree = defineApi({
      g: { contract: get, path: '/api/things', scopes: [] },
      p: { contract: post, path: '/api/things', scopes: [] },
    })
    expect(() => Route.api(tree, (r) => [r.contract(get, OkController), r.contract(post, OkController)])).not.toThrow()
  })

  it('does not refuse two contract routes that only overlap', () => {
    // A literal next to a param is a contract design matter, a follow-up of H37 #322: only an exact repeat is refused
    const tree = defineApi({
      users: { contract: users, path: '/api/users', scopes: [] },
      me: { contract: me, path: '/api/users', scopes: [] },
    })
    expect(() => Route.api(tree, (r) => [r.contract(users, UserController), r.contract(me, OkController)])).not.toThrow()
  })

  it('rejects a wildcard that can answer a contract route', () => {
    // Without the check, /api/* answers /api/users/:id requests: a tail wildcard matches the rest, `/` included
    expect(() => Route.api(appApi, (r) => [r.contract(users, UserController), r.get('/api/*', () => 'shadowed')])).toThrow(
      "[@laratype/http] Route.api: r.get('/api/*') can match the same requests as users.show (GET /api/users/:id)",
    )
    // A `*` that is not the last token is Hono's [^/]+, so it matches the contract's static segment
    const a = defineContract()({ flat: endpoint.get('/b').response(anything), lit: endpoint.get('/x/b').response(anything) })
    const aApi = defineApi({ a: { contract: a, path: '/a', scopes: [] } })
    expect(() => Route.api(aApi, (r) => [r.contract(a, OkController), r.get('/a/*/b', () => 'shadowed')])).toThrow(
      "[@laratype/http] Route.api: r.get('/a/*/b') can match the same requests as a.lit (GET /a/x/b)",
    )
  })

  it('rejects a regex param that can span segments', () => {
    // A `:path{.+}` ad-hoc route reaches a longer contract route; a spanning param elsewhere does not conflict
    const files = defineContract()({ raw: endpoint.get('/:id/raw').response(anything) })
    const filesApi = defineApi({ files: { contract: files, path: '/api/files', scopes: [] } })
    expect(() => Route.api(filesApi, (r) => [r.contract(files, OkController), r.get('/api/files/:path{.+}', () => 'shadowed')])).toThrow(
      "[@laratype/http] Route.api: r.get('/api/files/:path{.+}') can match the same requests as files.raw (GET /api/files/:id/raw)",
    )
    expect(() => Route.api(appApi, (r) => [r.contract(users, UserController), r.get('/health/:path{.+}', () => 'x')])).not.toThrow()
    // An escaped slash is a `/` to the compiler: /:p{a\u002fb} answers the two-segment /a/b
    const flat = defineContract()({ flat: endpoint.get('/b').response(anything) })
    const flatApi = defineApi({ a: { contract: flat, path: '/a', scopes: [] } })
    expect(() => Route.api(flatApi, (r) => [r.contract(flat, OkController), r.get('/:p{a\\u002fb}', () => 'shadowed')])).toThrow(
      "[@laratype/http] Route.api: r.get('/:p{a\\u002fb}') can match the same requests as a.flat (GET /a/b)",
    )
    // A literal prefix before the escaped slash is not one of the probes; the escape itself is enough
    const slash = defineContract()({ flat: endpoint.get('/a').response(anything) })
    const slashApi = defineApi({ z: { contract: slash, path: '/zzz', scopes: [] } })
    expect(() => Route.api(slashApi, (r) => [r.contract(slash, OkController), r.get('/:p{zzz\\u002fa}', () => 'shadowed')])).toThrow(
      "[@laratype/http] Route.api: r.get('/:p{zzz\\u002fa}') can match the same requests as z.flat (GET /zzz/a)",
    )
  })

  it('reads the groups Hono splits, nested braces and a class brace included', () => {
    // Pin the Hono rule the check now reads: a group runs from { to the FIRST }, without nesting or escapes.
    // A later Hono bump that changes it fails here instead of reopening the shadowing gap.
    expect(splitRoutingPath('/api/users/:x{\\{}/me')).toEqual(['api', 'users', ':x{\\{}', 'me'])
    expect(splitRoutingPath('/api/users/:x{[}]}/me')).toEqual(['api', 'users', ':x{[}]}', 'me'])
    // Without the first-} rule the nested-brace route reads as three segments and misses /api/users/:a/:b
    const nested = defineContract()({ show: endpoint.get('/:a/:b').response(anything) })
    const nestedApi = defineApi({ n: { contract: nested, path: '/api/users', scopes: [] } })
    expect(() =>
      Route.api(nestedApi, (r) => [r.contract(nested, OkController), r.get('/api/users/:x{\\{}/me', () => 'shadowed')]),
    ).toThrow("[@laratype/http] Route.api: r.get('/api/users/:x{\\{}/me') can match the same requests as n.show (GET /api/users/:a/:b)")
    // A } inside a class ends the group too; the route still splits as Hono serves it
    const cls = defineContract()({ show: endpoint.get('/:a/:b').response(anything) })
    const clsApi = defineApi({ c: { contract: cls, path: '/api/users', scopes: [] } })
    expect(() => Route.api(clsApi, (r) => [r.contract(cls, OkController), r.get('/api/users/:x{[}]}/me', () => 'shadowed')])).toThrow(
      "[@laratype/http] Route.api: r.get('/api/users/:x{[}]}/me') can match the same requests as c.show (GET /api/users/:a/:b)",
    )
    // A `/` inside a group stays in its segment, and spansSegments still reads the pattern as spanning
    const grouped = defineContract()({ show: endpoint.get('/:x/:y').response(anything) })
    const groupedApi = defineApi({ g: { contract: grouped, path: '/a', scopes: [] } })
    expect(() => Route.api(groupedApi, (r) => [r.contract(grouped, OkController), r.get('/a/:p{.+/.+}', () => 'shadowed')])).toThrow(
      "[@laratype/http] Route.api: r.get('/a/:p{.+/.+}') can match the same requests as g.show (GET /a/:x/:y)",
    )
  })

  it('proves a regex param single-segment instead of detecting spans', () => {
    // Security: [,-0] is 0x2C-0x30 and includes 0x2F, so acme[,-0]members can answer acme/members
    const orgs = defineContract()({ show: endpoint.get('/:org/members').response(anything) })
    const orgsApi = defineApi({ orgs: { contract: orgs, path: '/api', scopes: [] } })
    // Route.api refuses the pair, so registrationOrder is never reached with the ad-hoc route first
    expect(() => Route.api(orgsApi, (r) => [r.contract(orgs, OkController), r.get('/api/:p{acme[,-0]members}', () => 'shadowed')])).toThrow(
      "[@laratype/http] Route.api: r.get('/api/:p{acme[,-0]members}') can match the same requests as orgs.show (GET /api/:org/members)",
    )
    expect(() => Route.api(appApi, (r) => [r.contract(users, UserController), r.get('/api/:p{users[,-0]me}', () => 'shadowed')])).toThrow(
      "[@laratype/http] Route.api: r.get('/api/:p{users[,-0]me}') can match the same requests as users.show (GET /api/users/:id)",
    )
    // A class range that holds `/` is spanning, whatever its endpoints look like
    const flat = defineContract()({ show: endpoint.get('/a/b').response(anything) })
    const flatApi = defineApi({ flat: { contract: flat, path: '/api', scopes: [] } })
    for (const pattern of ['a[.-/]b', 'a[\\x2c-\\x30]b', 'a[!-~]b', 'a[--0]b']) {
      const path = `/api/:p{${pattern}}` as `/${string}`
      expect(() => Route.api(flatApi, (r) => [r.contract(flat, OkController), r.get(path, () => 'shadowed')])).toThrow(
        `[@laratype/http] Route.api: r.get('${path}') can match the same requests as flat.show (GET /api/a/b)`,
      )
    }
    // A negated class may match `/`
    expect(() => Route.api(flatApi, (r) => [r.contract(flat, OkController), r.get('/api/:p{a[^x]b}', () => 'shadowed')])).toThrow(
      "[@laratype/http] Route.api: r.get('/api/:p{a[^x]b}') can match the same requests as flat.show (GET /api/a/b)",
    )
    // An alternation is single-segment only when every alternative is; [,-0] may match `/`
    expect(() => Route.api(orgsApi, (r) => [r.contract(orgs, OkController), r.get('/api/:p{a|[,-0]}', () => 'shadowed')])).toThrow(
      "[@laratype/http] Route.api: r.get('/api/:p{a|[,-0]}') can match the same requests as orgs.show (GET /api/:org/members)",
    )
    // A `|` at depth 0 stays spanning: Hono 4.13.22 and older compiled it bare (`^acme` or `zzz$`), so it could span a
    // `/`; 4.13.23 groups it, and the conservative read is kept
    for (const pattern of ['acme|zzz', 'x|members', '(a)|b']) {
      const path = `/api/:p{${pattern}}` as `/${string}`
      expect(() => Route.api(orgsApi, (r) => [r.contract(orgs, OkController), r.get(path, () => 'shadowed')])).toThrow(
        `[@laratype/http] Route.api: r.get('${path}') can match the same requests as orgs.show (GET /api/:org/members)`,
      )
    }
  })

  it('accepts a regex param whose pattern is proven single-segment', () => {
    // The contract is two segments; a false spanning read would refuse these three-segment ad-hoc routes
    const list = defineContract()({ index: endpoint.get('/').response(anything) })
    const listApi = defineApi({ list: { contract: list, path: '/api/users', scopes: [] } })
    for (const pattern of ['\\d+', '[a-z0-9-]+', '[a-z-0]+', '[-a]+', '[\\d-]+', '[A-Za-z_]\\w*', '\\d{4}', 'v\\d+', '(?:json|xml)', '(?:acme|zzz)']) {
      const path = `/api/users/:p{${pattern}}` as `/${string}`
      expect(() => Route.api(listApi, (r) => [r.contract(list, OkController), r.get(path, () => 'ok')])).not.toThrow()
    }
  })

  it('pins the grouped top-level alternation on the locked Hono', async () => {
    // Hono 4.13.23 compiles a param pattern as `^(?:p)$`: a top-level `acme|zzz` is one segment, so the contract route
    // answers acme/members and acmex is no match. 4.13.22 and older compiled it bare (`^acme` or `zzz$`), which is why
    // the overlap check still reads a top-level `|` as spanning
    const bare = new Hono()
    bare.get('/api/:p{acme|zzz}', (c) => c.text('ad-hoc'))
    bare.get('/api/:org/members', (c) => c.text('contract'))
    expect(await (await bare.request('/api/acme/members')).text()).toBe('contract')
    expect(await (await bare.request('/api/acme')).text()).toBe('ad-hoc')
    expect((await bare.request('/api/acmex')).status).toBe(404)
    // A grouped alternation is one segment; the contract route answers acme/members
    const grouped = new Hono()
    grouped.get('/api/:p{(?:acme|zzz)}', (c) => c.text('ad-hoc'))
    grouped.get('/api/:org/members', (c) => c.text('contract'))
    expect(await (await grouped.request('/api/acme/members')).text()).toBe('contract')
  })

  it('reads an empty segment as Hono does', () => {
    // Hono serves /a//b and /a/b separately: an empty segment is not dropped from the registration
    const flat = defineContract()({ flat: endpoint.get('/b').response(anything) })
    const flatApi = defineApi({ a: { contract: flat, path: '/a', scopes: [] } })
    expect(() => Route.api(flatApi, (r) => [r.contract(flat, OkController), r.get('/a//b', () => 'shadowed')])).not.toThrow()
    // A param pattern Hono lets match an empty segment (`:x{.*}`, `:x{a*}`) really does answer /a//b
    const span = defineContract()({ show: endpoint.get('/:x{.*}/b').response(anything) })
    const spanApi = defineApi({ s: { contract: span, path: '/a', scopes: [] } })
    expect(() => Route.api(spanApi, (r) => [r.contract(span, OkController), r.get('/a//b', () => 'shadowed')])).toThrow(
      "[@laratype/http] Route.api: r.get('/a//b') can match the same requests as s.show (GET /a/:x{.*}/b)",
    )
    const empty = defineContract()({ show: endpoint.get('/:x{a*}/b').response(anything) })
    const emptyApi = defineApi({ e: { contract: empty, path: '/a', scopes: [] } })
    expect(() => Route.api(emptyApi, (r) => [r.contract(empty, OkController), r.get('/a//b', () => 'shadowed')])).toThrow(
      "[@laratype/http] Route.api: r.get('/a//b') can match the same requests as e.show (GET /a/:x{a*}/b)",
    )
    // An ad-hoc pattern Hono cannot compile is read as able to match the empty segment (the route fails at mount)
    expect(() =>
      Route.api(appApi, (r) => [r.contract(users, UserController), r.get('/a//b', () => 'a'), r.get('/a/:x{[}/b', () => 'b')]),
    ).toThrow("[@laratype/http] Route.api: r.get('/a/:x{[}/b') can match the same requests as another r.get('/a//b')")
  })

  it('reads an optional expansion as Hono rebuilds it, so an empty segment is dropped', () => {
    // Hono's checkOptionalParameter rebuilds /a//:x? from its segments: it registers /a and /a/:x, never /a//:x
    const a = defineContract()({ show: endpoint.get('/:x').response(anything) })
    const aApi = defineApi({ a: { contract: a, path: '/a', scopes: [] } })
    expect(() => Route.api(aApi, (r) => [r.contract(a, OkController), r.get('/a//:x?', () => 'shadowed')])).toThrow(
      "[@laratype/http] Route.api: r.get('/a//:x?') is the same route as a.show",
    )
  })

  it('reads a non-last ? as part of the param name, as Hono does', () => {
    // Hono expands only a path that ends with "?", so /a/:x?/b is a one-segment param named "x?" and matches /a/b
    const y = defineContract()({ show: endpoint.get('/:y/b').response(anything) })
    const yApi = defineApi({ y: { contract: y, path: '/a', scopes: [] } })
    expect(() => Route.api(yApi, (r) => [r.contract(y, OkController), r.get('/a/:x?/b', () => 'shadowed')])).toThrow(
      "[@laratype/http] Route.api: r.get('/a/:x?/b') is the same route as y.show",
    )
  })

  it('rejects two contract routes that Hono registers with the same shape, multiple optionals included', () => {
    const optional = defineContract()({ index: endpoint.get('/:a?/:b?').response(anything) })
    const root = defineContract()({ index: endpoint.get('/').response(anything) })
    const tree = defineApi({
      opt: { contract: optional, path: '/api', scopes: [] },
      root: { contract: root, path: '/api', scopes: [] },
    })
    expect(() => Route.api(tree, (r) => [r.contract(optional, OkController), r.contract(root, OkController)])).toThrow(
      '[@laratype/http] Route.api: opt.index (GET /api/:a?/:b?) and root.index (GET /api) are the same route',
    )
  })

  it('matches a bare interior * against an empty segment, as the TrieRouter does', () => {
    // Hono's TrieRouter advances through an interior * when the request's segment is empty, so GET /a/*/b and
    // GET /a//b both answer /a//b; the overlap check must not miss that pair
    const wild = defineContract()({ flat: endpoint.get('/*/b').response(anything) })
    const wildApi = defineApi({ a: { contract: wild, path: '/a', scopes: [] } })
    const message = "[@laratype/http] Route.api: r.get('/a//b') can match the same requests as a.flat (GET /a/*/b)"
    expect(() => Route.api(wildApi, (r) => [r.contract(wild, OkController), r.get('/a//b', () => 'shadowed')])).toThrow(message)
    expect(() => Route.api(wildApi, (r) => [r.get('/a//b', () => 'shadowed'), r.contract(wild, OkController)])).toThrow(message)
    // A non-empty literal still overlaps the interior wildcard, as it did before
    expect(() => Route.api(wildApi, (r) => [r.contract(wild, OkController), r.get('/a/x/b', () => 'shadowed')])).toThrow(
      "[@laratype/http] Route.api: r.get('/a/x/b') can match the same requests as a.flat (GET /a/*/b)",
    )
    // A plain param never matches an empty segment, so /a/:id/b and /a//b can both be served
    const param = defineContract()({ flat: endpoint.get('/:id/b').response(anything) })
    const paramApi = defineApi({ a: { contract: param, path: '/a', scopes: [] } })
    expect(() => Route.api(paramApi, (r) => [r.contract(param, OkController), r.get('/a//b', () => 'shadowed')])).not.toThrow()
  })

  it('reads a hex escape as the literal it decodes to, outside and inside a class', () => {
    // /a/:p{...}/b leaves /a//b to the contract when the pattern is one segment, and absorbs the empty segment when
    // it can span: a plain param never matches an empty segment
    const message = (pattern: string) =>
      `[@laratype/http] Route.api: r.get('/a//b') can match the same requests as a.show (GET /a/:p{${pattern}}/b)`
    for (const pattern of ['\\x31', '[\\x30-\\x39]+', '\\u0041']) {
      const single = defineContract()({ show: endpoint.get(`/:p{${pattern}}/b`).response(anything) })
      const singleApi = defineApi({ a: { contract: single, path: '/a', scopes: [] } })
      expect(() => Route.api(singleApi, (r) => [r.contract(single, OkController), r.get('/a//b', () => 'shadowed')])).not.toThrow()
    }
    for (const pattern of ['\\x2f', '\\u002f', '[\\x2c-\\x30]', '\\x2', '\\u002', '\\/']) {
      const spanning = defineContract()({ show: endpoint.get(`/:p{${pattern}}/b`).response(anything) })
      const spanningApi = defineApi({ a: { contract: spanning, path: '/a', scopes: [] } })
      expect(() => Route.api(spanningApi, (r) => [r.contract(spanning, OkController), r.get('/a//b', () => 'shadowed')])).toThrow(
        message(pattern),
      )
    }
  })

  it('keeps the constrained route first on both Hono routers (hex escape)', async () => {
    // RegExpRouter refuses this pair and SmartRouter falls back to the TrieRouter, so a *spanning* \x31 would rank the
    // general route first and answer /items/1 with it; both routers must reach the constrained controller
    const items = defineContract()({
      constrained: endpoint.get('/:id{\\x31}').response(anything),
      general: endpoint.get('/:value').response(anything),
    })
    const tree = defineApi({ items: { contract: items, path: '/items', scopes: [] } })
    class ItemsController extends Controller {
      constrained() { return { constrained: true } }
      general() { return { general: true } }
    }
    const grouped = Route.api(tree, (r) => [r.contract(items, ItemsController)])
    const smart = new Hono()
    grouped.mount(smart)
    expect(await (await smart.request('/items/1')).json()).toEqual({ constrained: true })
    expect(await (await smart.request('/items/2')).json()).toEqual({ general: true })
    const trie = new Hono({ router: new TrieRouter() })
    grouped.mount(trie)
    expect(await (await trie.request('/items/1')).json()).toEqual({ constrained: true })
    expect(await (await trie.request('/items/2')).json()).toEqual({ general: true })
  })
})
