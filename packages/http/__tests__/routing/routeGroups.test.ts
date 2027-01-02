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

/** A group of one contract route at `path` (name `<name>.index`), answering `{ group: <path> }`. */
const contractGroup = (path: string, method: Method = 'get', name = 'g') => {
  const contract = defineContract()({ index: endpoint[method]('/').response(anything) })
  const tree = defineApi({ [name]: { contract, path: path as `/${string}`, scopes: [] } })
  class GroupController extends Controller {
    index() {
      return { group: path }
    }
  }
  return Route.api(tree, (r) => [r.contract(contract as never, GroupController as never)] as never)
}

/** A group of ad-hoc routes, each answering `{ group: <path> }`. */
const adHocGroup = (path: string, method: Method = 'get') =>
  Route.api(emptyTree, (r) => [r[method](path as `/${string}`, () => ({ group: path }))])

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

  it('clashes a route without a domain with one that has a domain', () => {
    const hosted = app()
    contractGroup('/users/:user').domain('a.example.com').mount(hosted)
    expectRefused(hosted, contractGroup('/users/me'), shadowed(label('/users/me'), label('/users/:user')))

    const plain = app()
    contractGroup('/users/:user').mount(plain)
    expectRefused(plain, contractGroup('/users/me').domain('a.example.com'), shadowed(label('/users/me'), label('/users/:user')))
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
