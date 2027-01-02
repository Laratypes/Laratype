// The 0.5 response kernel reads controller metadata until H4 #107
import 'reflect-metadata'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runInNewContext } from 'node:vm'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { TrieRouter } from 'hono/router/trie-router'
import { Facade } from '@laratype/core'
import { ModelBindingRegistry } from '@laratype/support'
import { defineApi, defineContract, defineScope, endpoint } from '@laratype/contract'
import type { ContractPrefix } from '@laratype/contract'
import { Controller, Middleware, Route, defineMiddleware, registerContractAuth, registerContractPolicies } from '../../src/index'
import { UNENFORCED_NOTICE } from '../../src/routing/api/types'
import { contractAuth } from '../../src/routing/api/contractAuth'
import { contractPolicies } from '../../src/routing/api/contractPolicies'
import type { ApiRoutes, ContractPolicyChecks } from '../../src/index'

// A2 #120 / H8 #122: Route.api enforces a route's resolved auth and authorize. These tests exercise routing, not the
// guard or the policies, so stand-ins (which are not @laratype/auth) are enough. Their absence is tested in
// contractAuth and contractPolicies.
const permissiveAuth = () => defineMiddleware<{ user?: unknown }>((_request, next) => next())
if (!contractAuth()) registerContractAuth(permissiveAuth)
const permissivePolicies: ContractPolicyChecks = { check: async () => ({ by: 'ability', answer: true }), authorize: async () => {} }
if (!contractPolicies()) registerContractPolicies(permissivePolicies)

// A small tree, as `sauf types:generate` emits it for:
//   app/api/_scope.ts                    { auth: true }
//   app/api/users.ts                     /api/users
//   app/api/users/[user]/_scope.ts       { authorize: true }
//   app/api/users/[user]/posts.ts        /api/users/:user/posts
const root = defineScope()({ auth: true })
const usersUser = defineScope<ContractPrefix<'/api/users/:user', [typeof root]>>()({ authorize: true })
const anything = { '~standard': { version: 1, vendor: 'test', validate: (value: unknown) => ({ value }) } } as const
// Endpoints that answer with a JSON body declare a response schema: without one the status is 204 (CL2)
const users = defineContract()({ index: endpoint.get('/').response(anything), show: endpoint.get('/:id').response(anything) })
const posts = defineContract()({ index: endpoint.get('/').response(anything), store: endpoint.post('/').response(anything, 201) })
const appApi = defineApi({
  users: { contract: users, path: '/api/users', scopes: [{ scope: root, dir: '' }] },
  'users.posts': { contract: posts, path: '/api/users/:user/posts', scopes: [{ scope: root, dir: '' }, { scope: usersUser, dir: 'users/[user]' }] },
})

class UserController extends Controller {
  index() { return { users: ['ada'] } }
  show(ctx: { params: { id: string } }) { return { id: ctx.params.id } }
}

class PostController extends Controller {
  index(ctx: { params: { user: string } }) { return { user: ctx.params.user, posts: [] } }
  store() { return { created: true } }
}

class UserScopePolicy {}

class Audit extends Middleware {}
class Trace extends Middleware {}

const mount = (routes: ApiRoutes) => {
  const app = new Hono()
  return { app, entries: routes.mount(app) }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Route.api', () => {
  const routes = Route.api(appApi, (r) => [
    r.contract(users, UserController),
    r.middleware(Audit).scope('users/[user]', { policy: UserScopePolicy }),
    r.middleware(Trace).contract(posts, PostController),
  ])

  it('serves every contract route at the URL of its folder, [x] folders included', async () => {
    const { app } = mount(routes)
    expect(await (await app.request('/api/users')).json()).toEqual({ users: ['ada'] })
    expect(await (await app.request('/api/users/7')).json()).toEqual({ id: '7' })
    expect(await (await app.request('/api/users/7/posts')).json()).toEqual({ user: '7', posts: [] })
    const created = await app.request('/api/users/7/posts', { method: 'POST' })
    expect(created.status).toBe(201)
    expect(await created.json()).toEqual({ created: true })
    expect((await app.request('/api/posts')).status).toBe(404)
  })

  it("a parent's param route does not shadow a child's static route (registered by specificity)", async () => {
    // app/api/users.ts { show: '/:user' } and app/api/users/me.ts { index: '/' }: tree order registers /api/users/:user first
    const usersShow = defineContract()({ show: endpoint.get('/:user').response(anything) })
    const usersMe = defineContract()({ index: endpoint.get('/').response(anything) })
    const tree = defineApi({
      users: { contract: usersShow, path: '/api/users', scopes: [] },
      'users.me': { contract: usersMe, path: '/api/users/me', scopes: [] },
    })
    class UsersController extends Controller { show(_req: unknown, { user }: { user: string }) { return { show: user } } }
    class MeController extends Controller { index() { return { me: true } } }
    const routes = Route.api(tree, (r) => [r.contract(usersShow, UsersController), r.contract(usersMe, MeController)])
    const { app, entries } = mount(routes)
    expect(await (await app.request('/api/users/me')).json()).toEqual({ me: true })
    expect(await (await app.request('/api/users/ada')).json()).toEqual({ show: 'ada' })
    // the registry keeps the tree order
    expect(entries.map((e) => e.name)).toEqual(['users.show', 'users.me.index'])
  })

  it('a regex param that can span segments ranks after a plain param, so it does not catch a child route', async () => {
    // app/api/files.ts { show: '/:path{.+}' } and app/api/files/[id]/raw.ts { index: '/' }
    const files = defineContract()({ show: endpoint.get('/:path{.+}').response(anything) })
    const raw = defineContract()({ index: endpoint.get('/').response(anything) })
    const tree = defineApi({
      files: { contract: files, path: '/api/files', scopes: [] },
      'files.raw': { contract: raw, path: '/api/files/:id/raw', scopes: [] },
    })
    class FilesController extends Controller { show(_req: unknown, { path }: { path: string }) { return { path } } }
    class RawController extends Controller { index(_req: unknown, { id }: { id: string }) { return { raw: id } } }
    const { app } = mount(Route.api(tree, (r) => [r.contract(files, FilesController), r.contract(raw, RawController)]))
    expect(await (await app.request('/api/files/42/raw')).json()).toEqual({ raw: '42' })
    expect(await (await app.request('/api/files/a/b.txt')).json()).toEqual({ path: 'a/b.txt' })
  })

  it('a param constrained to one segment ranks before a plain param at the same position', async () => {
    // /api/posts/:slug and /api/posts/:id{[0-9]+}: the slug route comes first in tree order
    const bySlug = defineContract()({ show: endpoint.get('/:slug').response(anything) })
    const byId = defineContract()({ show: endpoint.get('/:id{[0-9]+}').response(anything) })
    const tree = defineApi({
      slugs: { contract: bySlug, path: '/api/posts', scopes: [] },
      ids: { contract: byId, path: '/api/posts', scopes: [] },
    })
    class SlugController extends Controller { show(_req: unknown, { slug }: { slug: string }) { return { slug } } }
    class IdController extends Controller { show(_req: unknown, { id }: { id: string }) { return { id } } }
    const { app } = mount(Route.api(tree, (r) => [r.contract(bySlug, SlugController), r.contract(byId, IdController)]))
    expect(await (await app.request('/api/posts/42')).json()).toEqual({ id: '42' })
    expect(await (await app.request('/api/posts/abc')).json()).toEqual({ slug: 'abc' })
  })

  it('a slash escape still spans, so it ranks after a plain param', async () => {
    // a\x2fraw is a/raw: the spanning route ranks after the child's plain param, which answers /api/files/a/raw.
    // The TrieRouter serves the first registration, so a 0.5 rank would hand the request to the spanning route
    const spanning = defineContract()({ show: endpoint.get('/:path{a\\x2fraw}').response(anything) })
    const raw = defineContract()({ index: endpoint.get('/').response(anything) })
    const tree = defineApi({
      files: { contract: spanning, path: '/api/files', scopes: [] },
      'files.raw': { contract: raw, path: '/api/files/:id/raw', scopes: [] },
    })
    class FilesController extends Controller { show(_req: unknown, { path }: { path: string }) { return { path } } }
    class RawController extends Controller { index(_req: unknown, { id }: { id: string }) { return { raw: id } } }
    const app = new Hono({ router: new TrieRouter() })
    Route.api(tree, (r) => [r.contract(spanning, FilesController), r.contract(raw, RawController)]).mount(app)
    expect(await (await app.request('/api/files/a/raw')).json()).toEqual({ raw: 'a' })
  })

  it('a tree node mounts its contract, so two contracts of the same shape can be told apart', async () => {
    const postsOnly = defineContract()({ index: endpoint.get('/').response(anything) })
    const comments = defineContract()({ index: endpoint.get('/').response(anything) })
    const twins = defineApi({
      posts: { contract: postsOnly, path: '/api/posts', scopes: [] },
      comments: { contract: comments, path: '/api/comments', scopes: [] },
    })
    class PostsController extends Controller { index() { return { from: 'posts' } } }
    class CommentsController extends Controller { index() { return { from: 'comments' } } }
    const { app } = mount(Route.api(twins, (r) => [r.contract(twins.posts, PostsController), r.contract(twins.comments, CommentsController)]))
    expect(await (await app.request('/api/posts')).json()).toEqual({ from: 'posts' })
    expect(await (await app.request('/api/comments')).json()).toEqual({ from: 'comments' })
    expect(() => Route.api(twins, (r) => [r.contract(twins.posts, PostsController)] as never)).toThrow('contract "comments" is not mounted')
    expect(() =>
      Route.api(twins, (r) => [r.contract(twins.posts, PostsController), r.contract(postsOnly, PostsController), r.contract(twins.comments, CommentsController)] as never),
    ).toThrow('contract "posts" is mounted twice')
  })

  it('a folder node or a node of another tree is not in the API tree', () => {
    const other = defineApi({ users: { contract: users, path: '/api/users', scopes: [] } })
    const folders = defineApi({ 'v1.health': { contract: posts, path: '/api/v1/health', scopes: [] } })
    expect(() => Route.api(appApi, (r) => [r.contract(other.users, UserController)] as never)).toThrow('a mounted contract is not in the API tree')
    expect(() => Route.api(folders, (r) => [r.contract(folders.v1, PostController)] as never)).toThrow('a mounted contract is not in the API tree')
  })

  it('answers with the endpoint status, not one guessed from the method name', async () => {
    const gone = defineContract()({
      destroy: endpoint.delete('/:id').response(anything),
      store: endpoint.post('/').response(anything),
      ping: endpoint.get('/ping'),
      queue: endpoint.post('/queue').status(202).response(anything),
    })
    class Gone extends Controller { destroy() { return { ok: true } } store() { return { ok: true } } ping() { return { ignored: true } } queue() { return { queued: true } } }
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { app } = mount(Route.api(defineApi({ gone: { contract: gone, path: '/gone', scopes: [] } }), (r) => [r.contract(gone, Gone as never)]))
    // the 0.5 kernel would guess 204 for destroy and 201 for store
    expect((await app.request('/gone/1', { method: 'DELETE' })).status).toBe(200)
    expect((await app.request('/gone', { method: 'POST' })).status).toBe(200)
    // no response schema: 204 with no body (CL2's default), even when the handler returns one (Gone and Reset return a
    // body the route proof rejects, so they are cast)
    const ping = await app.request('/gone/ping')
    expect(ping.status).toBe(204)
    expect(await ping.text()).toBe('')
    // 205 Reset Content has no body either
    const reset = defineContract()({ clear: endpoint.post('/').status(205) })
    class Reset extends Controller { clear() { return { ignored: true } } }
    const { app: resetApp } = mount(Route.api(defineApi({ reset: { contract: reset, path: '/reset', scopes: [] } }), (r) => [r.contract(reset, Reset as never)]))
    const cleared = await resetApp.request('/reset', { method: 'POST' })
    expect(cleared.status).toBe(205)
    expect(await cleared.text()).toBe('')
    // .status(n) before .response()
    const queued = await app.request('/gone/queue', { method: 'POST' })
    expect(queued.status).toBe(202)
    expect(await queued.json()).toEqual({ queued: true })
  })

  it('checks a status decorator against the 204 default and .status(n)', () => {
    const quiet = defineContract()({ remove: endpoint.delete('/:id'), accept: endpoint.post('/').status(202) })
    const quietApi = defineApi({ quiet: { contract: quiet, path: '/quiet', scopes: [] } })
    class Quiet extends Controller { remove() {} accept() {} }
    // a decorator saying 204 matches the schema-less default
    Reflect.defineMetadata('laratype:controller_status_code', 204, Quiet.prototype, 'remove')
    Reflect.defineMetadata('laratype:controller_status_code', 202, Quiet.prototype, 'accept')
    expect(() => Route.api(quietApi, (r) => [r.contract(quiet, Quiet)])).not.toThrow()
    Reflect.defineMetadata('laratype:controller_status_code', 200, Quiet.prototype, 'remove')
    expect(() => Route.api(quietApi, (r) => [r.contract(quiet, Quiet)])).toThrow(
      'quiet.remove: Quiet.remove has status 200 from its status decorator, but the endpoint declares 204',
    )
  })

  it('contract routes get the raw path params: no 0.5 implicit or Route.model binding', async () => {
    const lookups: string[] = []
    // A resolver bound to the param name, as the 0.5 router would use; the contract routes skip the registry
    const registry = ModelBindingRegistry.current()
    const saved = { bindings: registry.bindings, map: registry.paramModelMap }
    registry.bindings = { user: async (value: string) => (lookups.push(value), null) }
    registry.paramModelMap = { user: 'User' }
    try {
      const { app } = mount(routes)
      const res = await app.request('/api/users/7/posts')
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ user: '7', posts: [] })
      expect(lookups).toEqual([])
      // the handler's second argument is the raw params object
      const member = defineContract()({ show: endpoint.get('/').response(anything) })
      class Member extends Controller { show(_req: unknown, params: { user: string }) { return { user: params.user } } }
      const memberApp = mount(Route.api(defineApi({ member: { contract: member, path: '/members/:user', scopes: [] } }), (r) => [r.contract(member, Member)])).app
      expect(await (await memberApp.request('/members/7')).json()).toEqual({ user: '7' })
      expect(lookups).toEqual([])
    } finally {
      registry.bindings = saved.bindings
      registry.paramModelMap = saved.map
      Facade.setFacadeApplication(undefined)
    }
  })

  it('returns one registry entry per route: name, method, path, endpoint, controller, middleware, policies', () => {
    const { entries } = mount(routes)
    expect(entries.map((e) => [e.name, e.method, e.path])).toEqual([
      ['users.index', 'get', '/api/users'],
      ['users.show', 'get', '/api/users/:id'],
      ['users.posts.index', 'get', '/api/users/:user/posts'],
      ['users.posts.store', 'post', '/api/users/:user/posts'],
    ])
    // routes.routes holds the contract routes only, typed as RouteEntry
    const store = routes.routes[3]!
    expect(store.endpoint).toBe(posts.store)
    expect(store.contract).toBe(posts)
    expect(store.controller).toEqual([PostController, 'store'])
    expect(store.middleware).toEqual([Audit, Trace])
    expect(store.policies).toEqual([{ dir: 'users/[user]', policy: UserScopePolicy }])
    expect(store.scopes).toEqual([root, usersUser])
    expect(store.authorize).toBe(true)
    expect(store.domain).toBeUndefined()
    expect(store.unenforced).toEqual([])
    expect(routes.routes[0]!.unenforced).toEqual([])
    expect(routes.routes[0]!.policies).toEqual([])
    expect(routes.routes[0]!.middleware).toEqual([])
    expect(routes.routes).toEqual(entries)
  })

  it('.domain() matches the hostname and ignores the port; other hosts fall through', async () => {
    const app = new Hono()
    const entries = routes.domain('API.example.test').mount(app)
    app.get('/api/users', (c) => c.text('fallback'))
    expect(entries.every((e) => e.domain === 'api.example.test')).toBe(true)
    expect(await (await app.request('http://api.example.test:3000/api/users')).json()).toEqual({ users: ['ada'] })
    expect(await (await app.request('http://api.example.test/api/users/1/posts')).json()).toEqual({ user: '1', posts: [] })
    expect(await (await app.request('http://other.test/api/users')).text()).toBe('fallback')
    expect((await app.request('http://other.test:3000/api/users/1')).status).toBe(404)
  })

  it('.domain() reads the Host header (port and one trailing dot stripped), never X-Forwarded-Host', async () => {
    const app = new Hono()
    routes.domain('api.example.test').mount(app)
    app.get('/api/users', (c) => c.text('fallback'))
    const get = (host: string, extra: Record<string, string> = {}) => app.request('http://internal.test/api/users', { headers: { host, ...extra } })
    expect(await (await get('API.example.test:3000')).json()).toEqual({ users: ['ada'] })
    expect(await (await get('api.example.test.')).json()).toEqual({ users: ['ada'] })
    expect(await (await get('other.test', { 'x-forwarded-host': 'api.example.test' })).text()).toBe('fallback')
    const v6 = new Hono()
    routes.domain('localhost').mount(v6)
    expect((await v6.request('http://x/api/users', { headers: { host: '[::1]:3000' } })).status).toBe(404)
  })

  it('.domain() strips one trailing dot from the request hostname', async () => {
    const app = new Hono()
    routes.domain('api.example.test').mount(app)
    expect(await (await app.request('http://api.example.test.:3000/api/users')).json()).toEqual({ users: ['ada'] })
  })

  it('.domain() re-labels the checked routes without planning them again', () => {
    class Late extends Controller { index() { return [] } show() { return {} } }
    const late = Route.api(appApi, (r) => [
      r.contract(users, Late),
      r.scope('users/[user]', { policy: UserScopePolicy }),
      r.contract(posts, PostController),
    ])
    // A plan() rerun would now fail on the missing handler
    delete (Late.prototype as Partial<Late>).show
    const onHost = late.domain('api.example.test')
    expect(onHost.routes[0]!.domain).toBe('api.example.test')
    expect(onHost.routes.map((r) => r.domain)).toEqual(['api.example.test', 'api.example.test', 'api.example.test', 'api.example.test'])
    expect(onHost.routes[1]!.controller).toBe(late.routes[1]!.controller)
    expect(late.routes.every((r) => r.domain === undefined)).toBe(true)
  })

  it('rejects a domain that is not a hostname', () => {
    expect(() => routes.domain('https://api.example.test')).toThrow(/\.domain\("https:\/\/api.example.test"\) must be a hostname/)
    for (const bad of ['api.example.test:3000', '', 'api..example.test', '.api.example.test', 'api.example.test.', '-api.example.test', 'api-.example.test', 'api.ex_ample.test']) {
      expect(() => routes.domain(bad)).toThrow(/must be a hostname/)
    }
    expect(routes.domain('my-api.example-1.test').routes[0]!.domain).toBe('my-api.example-1.test')
  })
})

describe('headers validation is the only unenforced check', () => {
  // the warning is remembered per process
  beforeEach(() => { delete (globalThis as Record<symbol, unknown>)[Symbol.for('laratype.http.unenforcedWarned')] })

  it('does not warn for auth or authorize: they are enforced', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    mount(Route.api(appApi, (r) => [
      r.contract(users, UserController),
      r.scope('users/[user]', { policy: UserScopePolicy }),
      r.contract(posts, PostController),
    ]))
    expect(warn).not.toHaveBeenCalled()
  })

  it('warns once per process for the same routes (dev restarts re-mount them), again when they change', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    class Ping extends Controller { ping() {} index() {} }
    const head = defineContract()({ ping: endpoint.get('/').headers(anything) })
    const build = () => Route.api(defineApi({ ping: { contract: head, path: '/ping', scopes: [] } }), (r) => [r.contract(head, Ping)])
    mount(build())
    mount(build())
    expect(warn).toHaveBeenCalledTimes(1)
    mount(build().domain('api.example.test'))
    expect(warn).toHaveBeenCalledTimes(1)
    const open = defineContract()({ index: endpoint.get('/').headers(anything) })
    mount(Route.api(defineApi({ open: { contract: open, path: '/open', scopes: [] } }), (r) => [r.contract(open, Ping)]))
    expect(warn).toHaveBeenCalledTimes(2)
    // the first list is still remembered
    mount(build())
    expect(warn).toHaveBeenCalledTimes(2)
  })

  it('two Route.api groups warn once each, across restarts', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    class Ping extends Controller { ping() {} }
    const one = defineContract()({ ping: endpoint.get('/').headers(anything) })
    const two = defineContract()({ ping: endpoint.get('/').headers(anything) })
    const groups = () => [
      Route.api(defineApi({ one: { contract: one, path: '/one', scopes: [] } }), (r) => [r.contract(one, Ping)]),
      Route.api(defineApi({ two: { contract: two, path: '/two', scopes: [] } }), (r) => [r.contract(two, Ping)]).domain('api.example.test'),
    ]
    for (const restart of [1, 2, 3]) for (const group of groups()) mount(group)
    expect(warn).toHaveBeenCalledTimes(2)
  })

  it('the remembered lists are capped, dropping the oldest', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    class Ping extends Controller { ping() {} }
    const group = (i: number) => {
      const c = defineContract()({ ping: endpoint.get('/').headers(anything) })
      return Route.api(defineApi({ [`p${i}`]: { contract: c, path: `/p${i}`, scopes: [] } }), (r) => [r.contract(c, Ping)])
    }
    for (let i = 0; i < 40; i++) mount(group(i))
    expect(warn).toHaveBeenCalledTimes(40)
    const remembered = (globalThis as Record<symbol, Set<string>>)[Symbol.for('laratype.http.unenforcedWarned')]!
    expect(remembered.size).toBe(32)
    // the oldest were dropped: p0 warns again, p39 does not
    mount(group(39))
    expect(warn).toHaveBeenCalledTimes(40)
    mount(group(0))
    expect(warn).toHaveBeenCalledTimes(41)
  })

  it('mount() warns once, listing the routes with a headers schema', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    class Ping extends Controller { ping() {} }
    const head = defineContract()({ ping: endpoint.get('/').headers(anything) })
    mount(Route.api(defineApi({ ping: { contract: head, path: '/ping', scopes: [] } }), (r) => [r.contract(head, Ping)]))
    expect(UNENFORCED_NOTICE).toBe('headers schema validation is not enforced yet')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(
      '[@laratype/http] Route.api: headers schema validation is not enforced yet, so these routes skip those checks: ping.ping (validation)',
    )
  })

  it('lists routes whose headers schema is not validated yet: query and body are (#106)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const schema = { '~standard': { version: 1, vendor: 'test', validate: (value: unknown) => ({ value }) } } as const
    const forms = defineContract()({
      list: endpoint.get('/').query(schema),
      send: endpoint.post('/').body(schema),
      head: endpoint.get('/h').headers(schema),
      ping: endpoint.get('/ping'),
      slow: endpoint.get('/slow').throttle({ limit: 1, per: 60 }),
    })
    class Forms extends Controller { list() {} send() {} head() {} ping() {} slow() {} }
    const { entries } = mount(Route.api(defineApi({ forms: { contract: forms, path: '/forms', scopes: [] } }), (r) => [r.contract(forms, Forms)]))
    expect(entries.map((e) => [e.name, e.unenforced])).toEqual([
      ['forms.list', []], ['forms.send', []], ['forms.head', ['validation']], ['forms.ping', []], ['forms.slow', []],
    ])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(': forms.head (validation)'))
  })

  it('no warning without a headers schema', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const open = defineContract()({ ping: endpoint.get('/') })
    class Ping extends Controller { ping() {} }
    mount(Route.api(defineApi({ ping: { contract: open, path: '/ping', scopes: [] } }), (r) => [r.contract(open, Ping)]))
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('Route.api runtime checks', () => {
  const api = (build: (r: any) => unknown[]) => () => Route.api(appApi as any, build as never)

  it('a contract that is not mounted', () => {
    expect(api((r) => [r.contract(users, UserController), r.scope('users/[user]', { policy: UserScopePolicy })])).toThrow(
      '[@laratype/http] Route.api: contract "users.posts" is not mounted (add r.contract())',
    )
  })

  it('a contract mounted twice', () => {
    expect(api((r) => [
      r.contract(users, UserController),
      r.contract(posts, PostController),
      r.contract(users, UserController),
      r.scope('users/[user]', { policy: UserScopePolicy }),
    ])).toThrow('contract "users" is mounted twice')
  })

  it('a contract that is not in the tree', () => {
    const other = defineContract()({ index: endpoint.get('/') })
    expect(api((r) => [r.contract(other, UserController)])).toThrow('a mounted contract is not in the API tree')
  })

  it('refuses any other value as not in the API tree, without reading it', () => {
    const boom = (): never => {
      throw new Error('read')
    }
    const values: unknown[] = [
      undefined, null, 0, Number.NaN, '', 'users', true, Symbol.for('users'), {}, Object.create(null),
      '__proto__', 'constructor', Object.prototype, runInNewContext('({})'),
      { get index() { return boom() } },
      new Proxy({}, { get: boom, has: boom, ownKeys: boom, getPrototypeOf: boom }),
    ]
    for (const value of values) {
      expect(api((r) => [r.contract(value, UserController)])).toThrow('a mounted contract is not in the API tree')
    }
  })

  it('refuses a Hono cors() as route middleware: no route-level CORS runs before the 429 (#319)', () => {
    // A Hono MiddlewareHandler has no prototype and no typed-middleware brand: it is not a MiddlewareItem, so a route
    // cannot mount a CORS middleware of its own (the app-wide app/config/cors.ts is the supported path)
    expect(api((r) => [r.middleware(cors({ origin: '*' })).contract(users, UserController)])).toThrow(
      /is not middleware \(a 0\.5 Middleware class or defineMiddleware\(\.\.\.\)\)/,
    )
  })

  it('a scope with authorize and no policy', () => {
    expect(api((r) => [r.contract(users, UserController), r.contract(posts, PostController)])).toThrow(
      `scope "users/[user]" has authorize but no policy (add r.scope('users/[user]', { policy }))`,
    )
  })

  it('a scope mounted twice, an unknown folder, a scope without a policy', () => {
    const base = (r: any) => [r.contract(users, UserController), r.contract(posts, PostController)]
    expect(api((r) => [...base(r), r.scope('users/[user]', { policy: UserScopePolicy }), r.scope('users/[user]', { policy: UserScopePolicy })])).toThrow(
      'scope "users/[user]" is mounted twice',
    )
    expect(api((r) => [...base(r), r.scope('users', { policy: UserScopePolicy })])).toThrow(
      '"users" is not a scope folder of the API tree (folders: "", "users/[user]")',
    )
    expect(api((r) => [...base(r), r.scope('users/[user]', {})])).toThrow(`r.scope('users/[user]') needs { policy }`)
  })

  it('constructor, Object.prototype and base Controller methods are not handlers', () => {
    const odd = defineContract()({ constructor: endpoint.get('/c'), exposed: endpoint.get('/e'), toString: endpoint.get('/t') })
    const oddApi = defineApi({ odd: { contract: odd, path: '/odd', scopes: [] } })
    class Plain extends Controller {}
    for (const key of ['constructor', 'exposed', 'toString']) {
      const only = defineContract()({ [key]: endpoint.get('/x') } as Record<string, ReturnType<typeof endpoint.get>>)
      const onlyApi = defineApi({ only: { contract: only, path: '/only', scopes: [] } } as never)
      expect(() => Route.api(onlyApi as any, ((r: any) => [r.contract(only, Plain)]) as never)).toThrow(`only.${key}: Plain has no method "${key}"`)
    }
    // methods of the controller and of classes between it and Controller do count; an own exposed() override too
    class Base extends Controller { toString() { return 'base' } }
    class Own extends Base { exposed() { return ['x'] } }
    expect(() => Route.api(oddApi as any, ((r: any) => [r.contract(odd, Own)]) as never)).toThrow('odd.constructor: Own has no method "constructor"')
    const fine = defineContract()({ exposed: endpoint.get('/e'), toString: endpoint.get('/t') })
    // the runtime's handler rules for these odd keys, outside the route proof (which reads only the controller's own type)
    expect(() => Route.api(defineApi({ fine: { contract: fine, path: '/fine', scopes: [] } }), (r) => [r.contract(fine, Own as never)])).not.toThrow()
  })

  it('a middleware mounted twice runs once, at its first position', () => {
    const tree = defineScope()({ throws: [] })
    const inner = defineScope<ContractPrefix<'/a/:x', [typeof tree]>>()({ throws: [] })
    const deep = defineContract()({ index: endpoint.get('/') })
    const nested = defineApi({ 'a.b': { contract: deep, path: '/a/:x/b', scopes: [{ scope: tree, dir: '' }, { scope: inner, dir: 'a/[x]' }] } })
    class Deep extends Controller { index() {} }
    class Web extends Middleware {}
    const { entries } = mount(Route.api(nested, (r) => {
      const web = r.middleware(Web)
      return [
        web.scope('', { policy: UserScopePolicy }),
        web.middleware(Audit).scope('a/[x]', { policy: UserScopePolicy }),
        web.middleware(Trace, Audit).contract(deep, Deep),
      ]
    }))
    expect(entries[0]!.middleware).toEqual([Web, Audit, Trace])
  })

  it('a 0.5 status decorator that disagrees with the endpoint status fails, naming both', () => {
    const shop = defineContract()({ store: endpoint.post('/').response(anything, 201), show: endpoint.get('/') })
    const shopApi = defineApi({ shop: { contract: shop, path: '/shop', scopes: [] } })
    class Shop extends Controller { store() { return {} } show() {} }
    Reflect.defineMetadata('laratype:controller_status_code', 202, Shop.prototype, 'store')
    expect(() => Route.api(shopApi, (r) => [r.contract(shop, Shop)])).toThrow(
      '[@laratype/http] Route.api: shop.store: Shop.store has status 202 from its status decorator, but the endpoint declares 201: declare .response(schema, 202) on the endpoint, or drop the decorator',
    )
    // equal values are fine
    Reflect.defineMetadata('laratype:controller_status_code', 201, Shop.prototype, 'store')
    expect(() => Route.api(shopApi, (r) => [r.contract(shop, Shop)])).not.toThrow()
  })

  it('a controller without the endpoint method', () => {
    class Partial extends Controller { index() { return [] } }
    expect(api((r) => [r.contract(users, Partial), r.contract(posts, PostController), r.scope('users/[user]', { policy: UserScopePolicy })])).toThrow(
      'users.show: Partial has no method "show" (handlers must be class methods, not arrow-function fields)',
    )
  })

  it('an arrow-function field is not a handler', () => {
    class Arrows extends Controller { index = () => []; show() { return {} } }
    expect(api((r) => [r.contract(users, Arrows), r.contract(posts, PostController), r.scope('users/[user]', { policy: UserScopePolicy })])).toThrow(
      'users.index: Arrows has no method "index" (handlers must be class methods, not arrow-function fields)',
    )
  })

  it('an undefined controller (a circular import) names the contract', () => {
    expect(api((r) => [r.contract(users, UserController), r.contract(posts, undefined), r.scope('users/[user]', { policy: UserScopePolicy })])).toThrow(
      '[@laratype/http] Route.api: contract "users.posts": r.contract() got undefined as its controller (a circular import?)',
    )
  })

  it('a value that is not a defineApi tree', () => {
    expect(() => Route.api({ users: { index: 1 } } as any, (() => []) as never)).toThrow('expected the appApi tree built with defineApi')
    expect(() => Route.api({ users } as any, (() => []) as never)).toThrow('expected the appApi tree built with defineApi')
    // hand-made objects of real nodes carry no root brand (C10 #258)
    for (const fake of [{}, { users: appApi.users }, { ...appApi }, appApi.users]) {
      expect(() => Route.api(fake as any, (() => []) as never)).toThrow('[@laratype/http] Route.api: expected the appApi tree built with defineApi')
    }
  })

  it('an empty tree mounts nothing', () => {
    expect(Route.api(defineApi({}), () => []).routes).toEqual([])
  })
})
