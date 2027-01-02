import 'reflect-metadata'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { Hono } from 'hono'
import { TrieRouter } from 'hono/router/trie-router'
import { defineApi, defineContract, endpoint } from '@laratype/contract'
import { Controller, Route } from '../../src/index'

const anything = { '~standard': { version: 1, vendor: 'test', validate: (value: unknown) => ({ value }) } } as const
const emptyTree = defineApi({})

type Method = 'get' | 'post'

/** A group of one contract route at `path` (name `<name>.index`), answering `{ group: <tag> }`, the path by default. */
const contractGroup = (path: string, method: Method = 'get', tag = path, name = 'g') => {
  const contract = defineContract()({ index: endpoint[method]('/').response(anything) })
  const tree = defineApi({ [name]: { contract, path: path as `/${string}`, scopes: [] } })
  class GroupController extends Controller {
    index() {
      return { group: tag }
    }
  }
  return Route.api(tree, (r) => [r.contract(contract as never, GroupController as never)] as never)
}

/** A group of one ad-hoc route, answering `{ group: <tag> }`, the path by default. */
const adHocGroup = (path: string, method: Method = 'get', tag = path) =>
  Route.api(emptyTree, (r) => [r[method](path as `/${string}`, () => ({ group: tag }))])

const label = (path: string, method: Method = 'get') => `g.index (${method.toUpperCase()} ${path})`

const routers = {
  SmartRouter: () => new Hono(),
  TrieRouter: () => new Hono({ router: new TrieRouter() }),
}

const answer = async (app: Hono, path: string, init?: RequestInit) => {
  const res = await app.request(path, init)
  return res.status === 200 ? ((await res.json()) as { group: string }).group : res.status
}

/** `later` is refused on an app holding `earlier`, and registers nothing. */
const expectRefused = (app: Hono, later: { mount(app: Hono): unknown }, message: string) => {
  const registered = app.routes.length
  expect(() => later.mount(app)).toThrow(message)
  expect(app.routes.length).toBe(registered)
}

const shadowed = (later: string, earlier: string) =>
  `[@laratype/http] Route.api: ${later} can match the same requests as ${earlier}, which another group mounted first: ` +
  `mount the group of ${later} first, or put both routes in one Route.api() call`

const repeated = (later: string, earlier: string) =>
  `[@laratype/http] Route.api: ${later} is the same route as ${earlier}, which another group already mounted: keep one of them`

const plainFirst = (later: string, domain: string, earlier: string) =>
  `[@laratype/http] Route.api: ${later} on ${domain} can match the same requests as ${earlier}, which another group without a domain ` +
  `mounted first: mount the group with .domain() first`

const overlapping = (later: string, earlier: string) =>
  `[@laratype/http] Route.api: ${later} can match the same requests as ${earlier}, which another group already mounted: change one of the paths`

describe.each(Object.entries(routers))('two Route.api() groups on one app (%s)', (_, app) => {
  // [static or more specific path, the path that would shadow it, a request both answer]
  it.each([
    ['/users/me', '/users/:user', '/users/me'],
    ['/users/:id{[0-9]+}', '/users/:slug', '/users/1'],
    ['/files/:name/raw', '/files/*', '/files/a/raw'],
    ['/files/:name', '/files/:path{.+}', '/files/a'],
    ['/users/me/posts', '/users/:user/posts', '/users/me/posts'],
    ['/posts/latest', '/posts/:id?', '/posts/latest'],
  ])('refuses %s mounted after %s, and accepts the other order', async (first, second, request) => {
    const refused = app()
    contractGroup(second).mount(refused)
    expectRefused(refused, contractGroup(first), shadowed(label(first), label(second)))

    const accepted = app()
    contractGroup(first).mount(accepted)
    contractGroup(second).mount(accepted)
    expect(await answer(accepted, request)).toBe(first)
  })

  it.each([
    ['/users/me', '/users/me'],
    ['/users/:user', '/users/:id'],
    ['/posts/:id?', '/posts'],
    ['/posts', '/posts/:id?'],
    ['/files/*', '/files/*'],
  ])('refuses %s after %s as the same route', (later, earlier) => {
    const target = app()
    contractGroup(earlier).mount(target)
    expectRefused(target, contractGroup(later), repeated(label(later), label(earlier)))
  })

  it('accepts routes of two groups that never answer the same request', async () => {
    const target = app()
    contractGroup('/users/:user').mount(target)
    contractGroup('/posts/:post').mount(target)
    contractGroup('/users/:user', 'post').mount(target)
    contractGroup('/users/:user/posts').mount(target)
    expect(await answer(target, '/posts/1')).toBe('/posts/:post')
    expect(await answer(target, '/users/1', { method: 'POST' })).toBe('/users/:user')
  })

  it('compares every route of the later group, and registers none when one is refused', () => {
    const target = app()
    contractGroup('/users/:user').mount(target)
    const later = Route.api(emptyTree, (r) => [r.get('/health', () => 'ok'), r.get('/users/me', () => 'me')])
    expectRefused(target, later, overlapping("r.get('/users/me')", label('/users/:user')))
  })

  it('refuses an overlap with an ad-hoc route in either order', () => {
    const contractFirst = app()
    contractGroup('/users/:user').mount(contractFirst)
    expectRefused(contractFirst, adHocGroup('/users/me'), overlapping("r.get('/users/me')", label('/users/:user')))

    const adHocFirst = app()
    adHocGroup('/users/me').mount(adHocFirst)
    expectRefused(adHocFirst, contractGroup('/users/:user'), overlapping(label('/users/:user'), "r.get('/users/me')"))

    const both = app()
    adHocGroup('/a/:x').mount(both)
    expectRefused(both, adHocGroup('/a/b'), overlapping("r.get('/a/b')", "r.get('/a/:x')"))
    expectRefused(both, adHocGroup('/a/:y'), repeated("r.get('/a/:y')", "r.get('/a/:x')"))
  })

  it('compares with every group mounted before, not only the last one', () => {
    const target = app()
    contractGroup('/users/:user').mount(target)
    contractGroup('/posts').mount(target)
    expectRefused(target, contractGroup('/users/me'), shadowed(label('/users/me'), label('/users/:user')))
  })

  it('never clashes two different domains', async () => {
    const target = app()
    contractGroup('/users/:user').domain('a.example.com').mount(target)
    contractGroup('/users/me').domain('b.example.com').mount(target)
    contractGroup('/users/:user').domain('c.example.com').mount(target)
    expect(await answer(target, '/users/me', { headers: { host: 'b.example.com' } })).toBe('/users/me')
  })

  it('clashes the same domain, whatever its case', () => {
    const target = app()
    contractGroup('/users/:user').domain('a.example.com').mount(target)
    expectRefused(target, contractGroup('/users/me').domain('A.Example.com'), shadowed(label('/users/me'), label('/users/:user')))
  })

  const kinds = { contract: contractGroup, 'ad-hoc': adHocGroup }
  const names = { contract: label, 'ad-hoc': (path: string) => `r.get('${path}')` }
  // [path of the route with a domain, path of the route without one, a request both answer]
  const pairs = [
    ['/users/me', '/users/me', '/users/me'],
    ['/users/:user', '/users/me', '/users/me'],
    ['/users/me', '/users/:user', '/users/me'],
    ['/files/*', '/files/:name', '/files/a'],
    ['/posts/:id?', '/posts', '/posts'],
  ] as const
  const cases = (['contract', 'ad-hoc'] as const).flatMap((hosted) =>
    (['contract', 'ad-hoc'] as const).flatMap((plain) => pairs.map((pair) => [hosted, plain, ...pair] as const)),
  )

  it.each(cases)(
    'accepts a %s route with a domain then a %s route without one (%s, %s), and answers each host',
    async (hostedKind, plainKind, hostedPath, plainPath, request) => {
      const target = app()
      kinds[hostedKind](hostedPath, 'get', 'hosted').domain('A.Example.com').mount(target)
      kinds[plainKind](plainPath, 'get', 'plain').mount(target)
      for (const host of ['a.example.com', 'a.EXAMPLE.com:3000']) {
        expect(await answer(target, request, { headers: { host } })).toBe('hosted')
      }
      expect(await answer(target, request, { headers: { host: 'b.example.com' } })).toBe('plain')
    },
  )

  it.each(cases)(
    'refuses a %s route with a domain after a %s route without one (%s, %s)',
    (hostedKind, plainKind, hostedPath, plainPath) => {
      const target = app()
      kinds[plainKind](plainPath).mount(target)
      expectRefused(
        target,
        kinds[hostedKind](hostedPath).domain('A.Example.com'),
        plainFirst(names[hostedKind](hostedPath), 'a.example.com', names[plainKind](plainPath)),
      )
    },
  )

  it('accepts a route with a domain after one without that answers none of its requests', () => {
    const target = app()
    contractGroup('/posts').mount(target)
    contractGroup('/users/me', 'post').mount(target)
    contractGroup('/users/me').domain('a.example.com').mount(target)
  })

  it('judges each earlier route by its own domain', async () => {
    const target = app()
    contractGroup('/users/:user', 'get', 'a').domain('a.example.com').mount(target)
    contractGroup('/users/me', 'get', 'b').domain('b.example.com').mount(target)
    contractGroup('/users/:user', 'get', 'plain').mount(target)
    // against the route of its own domain, mounted first of all, the present rule answers
    expectRefused(target, contractGroup('/users/me').domain('a.example.com'), shadowed(label('/users/me'), label('/users/:user')))
    // a domain of its own still follows the route without a domain
    expectRefused(
      target,
      contractGroup('/users/me').domain('d.example.com'),
      plainFirst(label('/users/me'), 'd.example.com', label('/users/:user')),
    )
    for (const [host, group] of [['a.example.com', 'a'], ['b.example.com', 'b'], ['c.example.com', 'plain']] as const) {
      expect(await answer(target, '/users/me', { headers: { host } })).toBe(group)
    }
  })

  it('keeps two apps of one process apart', () => {
    const first = contractGroup('/users/:user')
    first.mount(app())
    const second = app()
    contractGroup('/users/me').mount(second)
    first.mount(second)
  })

  it('accepts the same group mounted again, on a new app and on the same one', async () => {
    const group = contractGroup('/users/me')
    const param = contractGroup('/users/:user')
    for (const target of [app(), app()]) {
      group.mount(target)
      param.mount(target)
      group.mount(target)
      param.mount(target)
      expect(await answer(target, '/users/me')).toBe('/users/me')
    }
  })

  it('does not remember a group that failed to mount', () => {
    const contract = defineContract()({ index: endpoint.get('/').response(anything).auth() })
    const tree = defineApi({ g: { contract, path: '/users/me', scopes: [] } })
    class GroupController extends Controller {
      index() {
        return {}
      }
    }
    const broken = Route.api(tree, (r) => [r.contract(contract, GroupController)])
    const target = app()
    // no @laratype/auth in this test: mount() fails before it registers anything
    expect(() => broken.mount(target)).toThrow('@laratype/auth is not imported')
    contractGroup('/users/me').mount(target)
  })

  it('reads inherited names as ordinary segments', () => {
    const target = app()
    contractGroup('/__proto__').mount(target)
    contractGroup('/constructor').mount(target)
    expectRefused(target, contractGroup('/constructor'), repeated(label('/constructor'), label('/constructor')))
  })
})

describe('mount() of a value that is not an app', () => {
  const group = contractGroup('/x')

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['a number', 1],
    ['a string', 'app'],
    ['an empty object', {}],
    ['an object of another realm', vm.runInNewContext('({})')],
  ])('throws on %s', (_, value) => {
    expect(() => group.mount(value as never)).toThrow(TypeError)
  })

  it('passes on the error of a getter or a Proxy that throws', () => {
    const boom = () => {
      throw new Error('boom')
    }
    expect(() => group.mount({ get on() { return boom() } } as never)).toThrow('boom')
    expect(() => group.mount(new Proxy({}, { get: boom }) as never)).toThrow('boom')
  })
})
