import 'reflect-metadata'
import { describe, expect, it } from 'vitest'
import { Hono } from 'hono'
import { TrieRouter } from 'hono/router/trie-router'
import { Endpoint, defineApi, defineContract, endpoint } from '@laratype/contract'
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

const LITERAL_REFUSED =
  'a literal segment of a checked route path must not contain "\\", "^", "$", "+", "(", ")", "[", "]", "{", "}", "|", "?", "*", or "#" or "@" followed by a digit, or ":" when the path has a param or a wildcard'
const literalRefused = (segment: string, token: string) =>
  `the segment ${JSON.stringify(segment)} contains ${JSON.stringify(token)}; ${LITERAL_REFUSED}${
    token === ':' ? `; write ${JSON.stringify(segment.replaceAll(':', '/'))} instead` : ''
  }`
const dollarRefused = (pattern: string) =>
  `the regex ${JSON.stringify(pattern)} contains "$"; a param regex always matches the whole segment, so "$" is not needed, and neither is "^"; write "\\x24" for a literal dollar`

describe('route path refusal', () => {
  it('refuses a bad endpoint param regex at endpoint definition', () => {
    const path = String.raw`/api/p/:a{[\.$'*$]}`
    const pattern = String.raw`[\.$'*$]`
    expect(() => endpoint.get(path as `/${string}`)).toThrow(
      `[@laratype/contract] endpoint.get(): route ${JSON.stringify(path)}: param "a": ${dollarRefused(pattern)}`,
    )
  })

  it('refuses a bad api.base prefix param at defineApi', () => {
    const contract = defineContract()({ index: endpoint.get('/').response(anything) })
    const path = String.raw`/api/:base{[\.*$]}/users`
    const pattern = String.raw`[\.*$]`
    expect(() => defineApi({ users: { contract, path, scopes: [] } } as never)).toThrow(
      `[@laratype/contract] defineApi: "users": route ${JSON.stringify(path)}: param "base": ${dollarRefused(pattern)}`,
    )
  })

  it('refuses a bad plain segment in the full joined contract path at Route.api', () => {
    const contract = defineContract()({ show: endpoint.get('/a|b').response(anything) })
    const tree = defineApi({ users: { contract, path: '/api/:base', scopes: [] } })
    expect(() => Route.api(tree, (r) => [r.contract(contract, ShowController as never)])).toThrow(
      `[@laratype/contract] users.show (GET /api/:base/a|b): ${literalRefused('a|b', '|')}`,
    )
  })

  it('refuses a bad ad-hoc param regex and a bad plain segment at Route.api', () => {
    const path = String.raw`/api/p/:a{[\.$'*$]}`
    const pattern = String.raw`[\.$'*$]`
    expect(() =>
      Route.api(pingTree, (r) => [r.contract(ping, PingController as never), r.get(path, () => 'bad')]),
    ).toThrow(`[@laratype/http] Route.api: r.get('${path}'): param "a": ${dollarRefused(pattern)}`)
    expect(() =>
      Route.api(pingTree, (r) => [r.contract(ping, PingController as never), r.get('/api/a|b/:id', () => 'bad')]),
    ).toThrow(`[@laratype/http] Route.api: r.get('/api/a|b/:id'): ${literalRefused('a|b', '|')}`)
  })

  it('refuses a bad 0.5 route path at registration, on the full joined path with its prefix', () => {
    const pattern = String.raw`[\.$'*$]`
    const path = String.raw`/v/:a{[\.$'*$]}`
    const app = new Hono()
    expect(() =>
      defineRouteGroup(
        '/api',
        { path, method: 'get', controller: [LegacyController, 'show'] } as never,
        { apps: app } as never,
      ),
    ).toThrow(
      `[@laratype/http] route GET ${JSON.stringify(`/api${path}`)}: param "a": ${dollarRefused(pattern)}`,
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
      `[@laratype/http] route GET ${JSON.stringify(`/api${basePath}/users`)}: param "base": ${dollarRefused(basePattern)}`,
    )
    expect(() =>
      defineRouteGroup(
        '/api/a|b',
        { path: '/users/:id', method: 'get', controller: [LegacyController, 'show'] } as never,
        { apps: app } as never,
      ),
    ).toThrow(`[@laratype/http] route GET "/api/a|b/users/:id": ${literalRefused('a|b', '|')}`)
  })

  it('refuses a reserved param name at Route.api and 0.5 registration', () => {
    for (const name of ['__proto__', 'constructor', 'prototype']) {
      const path = `/api/p/:${name}`
      const detail = `param "${name}": a param must not be named "__proto__", "constructor" or "prototype"`
      expect(() =>
        Route.api(pingTree, (r) => [r.contract(ping, PingController as never), r.get(path as never, () => 'bad')]),
      ).toThrow(`[@laratype/http] Route.api: r.get('${path}'): ${detail}`)
      expect(() =>
        defineRouteGroup('', { path, method: 'get', controller: [LegacyController, 'show'] } as never, {
          apps: new Hono(),
        } as never),
      ).toThrow(`[@laratype/http] route GET "${path}": ${detail}`)
    }
  })

  it('refuses "|" in a plain ad-hoc path at Route.api', () => {
    for (const path of ['/a|b', '/x/a|b', '/a|', '/|', '/a|b:publish', '/a|b?']) {
      expect(() =>
        Route.api(pingTree, (r) => [r.contract(ping, PingController as never), r.get(path as never, () => 'bad')]),
      ).toThrow(`[@laratype/http] Route.api: r.get('${path}'): the path contains "|"; a path must not contain "|", register one route for each alternative`)
    }
    // a "|" in the regex of a param is an alternation, not path text
    expect(() =>
      Route.api(pingTree, (r) => [r.contract(ping, PingController as never), r.get('/x/:p{a|b}', () => 'ok')]),
    ).not.toThrow()
  })

  it('refuses each of these spellings at boot, next to a contract route of its method', () => {
    const contract = defineContract()({ show: endpoint.delete('/:id').response(anything) })
    const tree = defineApi({ admin: { contract, path: '/admin', scopes: [] } })
    for (const [spelling, detail] of [
      ['/a|/:id', 'the segment "a|" contains "|"'],
      ['/:id{[0-9]+}|/:x', 'the segment ":id{[0-9]+}|" is not a complete param'],
      ['/admi/?n/:id', 'the segment "?n" contains "?"'],
      ['/a:x{.+}/:id', 'the segment "a:x{.+}" contains ":"'],
      ['/ad*n/:id', 'the segment "ad*n" contains "*"'],
      ['/adm@0in/*', 'the segment "adm@0in" contains "@0"'],
      ['/@0/:id', 'the segment "@0" contains "@0"'],
      ['/:id{a)|(?:b}/:x', 'param "id": the regex "a)|(?:b" is not a valid regular expression by itself'],
    ] as const) {
      expect(
        () => Route.api(tree, (r) => [r.contract(contract, ShowController as never), r.delete(spelling as never, () => 'bad')]),
        spelling,
      ).toThrow(`[@laratype/http] Route.api: r.delete('${spelling}'): ${detail}`)
    }
  })

  it('adds no route of a 0.5 group when one of its routes is refused', () => {
    const good = { path: '/ok', method: 'get', controller: [LegacyController, 'show'] }
    const bad = { path: '/a|b/:id', method: 'get', controller: [LegacyController, 'show'] }
    for (const group of [
      [good, bad],
      [good, { path: '/nested', children: [good, bad] }],
      { path: '', children: [good, bad] },
      { ...good, children: [bad] },
    ]) {
      const app = new Hono()
      expect(() => defineRouteGroup('/api', group as never, { apps: app } as never)).toThrow(literalRefused('a|b', '|'))
      expect(app.routes, JSON.stringify(group)).toEqual([])
    }
  })

  it('adds every route of an accepted 0.5 group, parents before children', () => {
    const route = (path: string) => ({ path, method: 'get', controller: [LegacyController, 'show'] })
    const app = new Hono()
    const routes = defineRouteGroup('/api', [{ ...route('/a'), children: [route('/b')] }, route('/c')] as never, { apps: app } as never)
    expect(routes.map((r) => r.path)).toEqual(['/api/a', '/api/a/b', '/api/c'])
    expect([...new Set(app.routes.map((r) => r.path))]).toEqual(['/api/a', '/api/a/b', '/api/c'])
  })

  it('refuses the named paths at Route.api ad-hoc, Route.api contract full path and 0.5 registration', () => {
    const paths: Array<[path: string, detail: string]> = [
      [String.raw`/api/p/:a{[\.$'*$]}`, `param "a": ${dollarRefused(String.raw`[\.$'*$]`)}`],
      [String.raw`/api/r/:c{z\.$'*$}`, `param "c": ${dollarRefused(String.raw`z\.$'*$`)}`],
      ['/u/:id{[0-9]+}//(draft/:z?', literalRefused('(draft', '(')],
      ['/:id{[0-9]+}/a**', literalRefused('a**', '*')],
      ['/api/:id/posts:publish', literalRefused('posts:publish', ':')],
      ['/api/:id/a#0b', literalRefused('a#0b', '#0')],
      ['/api/:id/a@1b', literalRefused('a@1b', '@1')],
      ['/api/:id/a{b}', literalRefused('a{b}', '{')],
      ['/api/:id/a)b', literalRefused('a)b', ')')],
    ]
    const app = new Hono()
    for (const [path, detail] of paths) {
      expect(() =>
        Route.api(pingTree, (r) => [r.contract(ping, PingController as never), r.get(path, () => 'bad')]),
      ).toThrow(`[@laratype/http] Route.api: r.get('${path}'): ${detail}`)
      expect(() =>
        defineRouteGroup('', { path, method: 'get', controller: [LegacyController, 'show'] } as never, {
          apps: app,
        } as never),
      ).toThrow(`[@laratype/http] route GET ${JSON.stringify(path.replaceAll('//', '/'))}: ${detail}`)
    }
    // The same paths on a contract route's endpoint and api.base prefix are refused earlier, at definition.
    expect(() => endpoint.get(String.raw`/api/r/:c{z\.$'*$}` as `/${string}`)).toThrow(
      `param "c": ${dollarRefused(String.raw`z\.$'*$`)}`,
    )
    for (const [path, detail] of [
      ['/api/:id/posts:publish', literalRefused('posts:publish', ':')],
      ['/api/:id/a**', literalRefused('a**', '*')],
      ['/api/:id/a)b', literalRefused('a)b', ')')],
    ] as const) {
      expect(() => defineRouteGroup('', { path, method: 'get', controller: [LegacyController, 'show'] } as never, { apps: app } as never)).toThrow(
        `[@laratype/http] route GET ${JSON.stringify(path)}: ${detail}`,
      )
    }
    const contract = defineContract()({ show: endpoint.get('/a|b').response(anything) })
    const tree = defineApi({ users: { contract, path: '/api/:base{[0-9]+}', scopes: [] } })
    expect(() => Route.api(tree, (r) => [r.contract(contract, ShowController as never)])).toThrow(
      `[@laratype/contract] users.show (GET /api/:base{[0-9]+}/a|b): ${literalRefused('a|b', '|')}`,
    )
    const colonContract = defineContract()({ show: endpoint.get('/posts:publish').response(anything) })
    const colonTree = defineApi({ posts: { contract: colonContract, path: '/api/:base', scopes: [] } })
    expect(() => Route.api(colonTree, (r) => [r.contract(colonContract, ShowController as never)])).toThrow(
      `[@laratype/contract] posts.show (GET /api/:base/posts:publish): ${literalRefused('posts:publish', ':')}`,
    )
  })

  it('refuses a bad param name at Route.api and 0.5 registration, and shows no hint with a control character', () => {
    const rule = 'a param name is one or more ASCII letters, digits, "_" or "-"'
    for (const [path, detail] of [
      [String.raw`/api/p/:id(\d+)`, `param "id": ${rule}; write ":id{\\d+}"`],
      ['/api/p/:id(a\nb)', `param "id": ${rule}; write ":name{regex}"`],
      ['/api/p/:a\u0000b', `param "a\\u0000b": ${rule}`],
    ] as const) {
      expect(() =>
        Route.api(pingTree, (r) => [r.contract(ping, PingController as never), r.get(path, () => 'bad')]),
      ).toThrow(`[@laratype/http] Route.api: r.get('${path}'): ${detail}`)
      expect(() =>
        defineRouteGroup('', { path, method: 'get', controller: [LegacyController, 'show'] } as never, {
          apps: new Hono(),
        } as never),
      ).toThrow(`[@laratype/http] route GET ${JSON.stringify(path)}: ${detail}`)
    }
  })

  it('refuses a mid-path optional param on every route kind, before any binding is read', () => {
    const detail = 'param "post?": a param name is one or more ASCII letters, digits, "_" or "-"; a param is optional only when its segment ends with "?" and the path ends with "?"'
    expect(() => endpoint.get('/:post?/details')).toThrow(detail)
    // a forged endpoint skips the definition check and is refused when Route.api reads the tree
    const forged = new Endpoint({ method: 'get', path: '/:post?/details', status: 204, throws: [] })
    const contract = defineContract()({ show: forged as never })
    const tree = defineApi({ mid: { contract, path: '/mid', scopes: [] } })
    expect(() => Route.api(tree, (r) => [r.contract(contract, ShowController as never)])).toThrow(detail)
    expect(() =>
      Route.api(pingTree, (r) => [r.contract(ping, PingController as never), r.get('/:post?/details', () => 'bad')]),
    ).toThrow(`[@laratype/http] Route.api: r.get('/:post?/details'): ${detail}`)
    expect(() =>
      defineRouteGroup('', { path: '/:post?/details', method: 'get', controller: [LegacyController, 'show'] } as never, {
        apps: new Hono(),
      } as never),
    ).toThrow(`[@laratype/http] route GET "/:post?/details": ${detail}`)
  })

  it('refuses # or @ followed by a backslash and a digit at Route.api and 0.5 registration', () => {
    const rule = 'followed by a digit, or by a backslash and a digit'
    for (const [path, detail] of [
      [
        String.raw`/:a{1}/:@\0(`,
        String.raw`param "@\\0(": a param name is one or more ASCII letters, digits, "_" or "-"`,
      ],
      [
        String.raw`/:a{[0-9]+}/:b@\0`,
        String.raw`param "b@\\0": a param name is one or more ASCII letters, digits, "_" or "-"`,
      ],
      [
        String.raw`/:a{[0-9]+}/:b{y@\0}`,
        String.raw`param "b": the regex "y@\\0" contains "@\\0"; a param regex must not contain "#" or "@" ${rule}`,
      ],
    ] as const) {
      expect(() =>
        Route.api(pingTree, (r) => [r.contract(ping, PingController as never), r.get(path, () => 'bad')]),
      ).toThrow(`[@laratype/http] Route.api: r.get('${path}'): ${detail}`)
      expect(() =>
        defineRouteGroup('', { path, method: 'get', controller: [LegacyController, 'show'] } as never, {
          apps: new Hono(),
        } as never),
      ).toThrow(`[@laratype/http] route GET ${JSON.stringify(path)}: ${detail}`)
    }
  })

  it('serves "@" not followed by a digit or a backslash and a digit, on RegExpRouter', async () => {
    for (const [path, url, params] of [
      [String.raw`/api/m/:p{[a-z]+@\d+}`, '/api/m/abc@12', { p: 'abc@12' }],
      [String.raw`/api/w/:p{@\w+}`, '/api/w/@abc', { p: '@abc' }],
    ] as const) {
      const app = new Hono()
      Route.api(pingTree, (r) => [
        r.contract(ping, PingController as never),
        r.post('/api/static', () => 'ok'),
        r.get(path, (_req, params) => ({ params })),
      ]).mount(app)
      expect(await (await app.request(url)).json(), path).toEqual({ params })
      expect(app.router.name, path).toContain('RegExpRouter')
    }
  })

  it('checks the leading slash of a 0.5 route path as registered', () => {
    const app = new Hono()
    expect(() =>
      defineRouteGroup('', { path: ':a{)}', method: 'get', controller: [LegacyController, 'show'] } as never, {
        apps: app,
      } as never),
    ).toThrow('[@laratype/http] route GET "/:a{)}": param "a": the regex ")" is not a valid regular expression by itself')
    expect(() =>
      defineRouteGroup('', { path: ':id/a|b', method: 'get', controller: [LegacyController, 'show'] } as never, {
        apps: app,
      } as never),
    ).toThrow(`[@laratype/http] route GET "/:id/a|b": ${literalRefused('a|b', '|')}`)
    expect(() =>
      defineRouteGroup('', { path: ':a#0', method: 'get', controller: [LegacyController, 'show'] } as never, {
        apps: app,
      } as never),
    ).toThrow(
      '[@laratype/http] route GET "/:a#0": param "a#0": a param name is one or more ASCII letters, digits, "_" or "-"',
    )
  })

  it('does not check a path without a param or a wildcard', () => {
    expect(() => endpoint.get('/a|b')).not.toThrow()
    expect(() =>
      Route.api(pingTree, (r) => [r.contract(ping, PingController as never), r.get('/a^b', () => 'ok')]),
    ).not.toThrow()
    const app = new Hono()
    expect(() =>
      defineRouteGroup('/api/a|b', { path: '/users', method: 'get', controller: [LegacyController, 'show'] } as never, {
        apps: app,
      } as never),
    ).not.toThrow()
  })

  it('accepts an optional param at the end of a path and refuses a "?" in the middle of one', () => {
    for (const path of ['/x/:id?', '/x/:id{[0-9]+}?', '/x/:a?/:b?']) {
      expect(() => endpoint.get(path as `/${string}`), path).not.toThrow()
    }
    const detail = 'param "id?": a param name is one or more ASCII letters, digits, "_" or "-"; a param is optional only when its segment ends with "?" and the path ends with "?"'
    expect(() =>
      Route.api(pingTree, (r) => [r.contract(ping, PingController as never), r.get('/x/:id?/y', () => 'ok')]),
    ).toThrow(`[@laratype/http] Route.api: r.get('/x/:id?/y'): ${detail}`)
    expect(() =>
      defineRouteGroup('/api', { path: '/x/:id?/y', method: 'get', controller: [LegacyController, 'show'] } as never, {
        apps: new Hono(),
      } as never),
    ).toThrow(`[@laratype/http] route GET "/api/x/:id?/y": ${detail}`)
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

  it('refuses refused text in a literal segment in every position and accepts ordinary literals', () => {
    for (const [segment, token] of [
      ['a|b', '|'],
      ['a?b', '?'],
      ['a#0b', '#0'],
      ['a@1b', '@1'],
      ['a:b', ':'],
      ['a**', '*'],
      ['a{b}', '{'],
      ['a\\b', '\\'],
      ['a^b', '^'],
      ['a$b', '$'],
      ['a+b', '+'],
      ['(draft', '('],
      ['a)', ')'],
      ['[draft', '['],
      ['a]', ']'],
    ] as const) {
      for (const path of [
        `/api/${segment}/:id`,
        `/api/:id/${segment}`,
        `/api/:id/${segment}/:other`,
        `/api/${segment}/*`,
        `/api/*/${segment}`,
      ]) {
        expect(() =>
          Route.api(pingTree, (r) => [r.contract(ping, PingController as never), r.get(path, () => 'ok')]),
        ).toThrow(`[@laratype/http] Route.api: r.get('${path}'): ${literalRefused(segment, token)}`)
      }
    }
    for (const path of [
      '/api/u/:id{[0-9]+}/v1.0',
      '/api/u/:id{[0-9]+}/draft',
      '/api/:id/a-b_c~',
      '/api/:id/a%20b',
      '/api/:id/@me',
      '/api/:id/a!b,c;d=e&f',
      "/api/:id/a'b",
      '/api/:id/café',
      '/api/u/:id{[0-9]+}/*',
    ]) {
      expect(() =>
        Route.api(pingTree, (r) => [r.contract(ping, PingController as never), r.get(path, () => 'ok')]),
      ).not.toThrow()
    }
  })

  it('serves the URLs docs/v1/http.md lists for the wide forms', async () => {
    for (const makeRouter of [() => new Hono(), () => new Hono({ router: new TrieRouter() })]) {
      const app = makeRouter()
      Route.api(pingTree, (r) => [
        r.contract(ping, PingController as never),
        r.get('/wide/:x?/purge/:y?', (_req, params) => ({ params })),
        r.get('/files/*/:id?', (_req, params) => ({ params })),
      ]).mount(app)
      for (const [url, params] of [
        ['/wide', {}],
        ['/wide/a', { x: 'a' }],
        ['/wide/purge', { x: 'purge' }],
        ['/wide/a/purge', { x: 'a' }],
        ['/wide/a/purge/b', { x: 'a', y: 'b' }],
        ['/files', {}],
        ['/files/a', {}],
        ['/files/a/b', {}],
        ['/files/a/b/c/d', {}],
      ] as const) {
        const res = await app.request(url)
        expect(res.status, url).toBe(200)
        expect(await res.json(), url).toEqual({ params })
      }
      for (const url of ['/', '/wide/purge/b', '/wide/a/b', '/wide/a/purge/b/c', '/filesx']) {
        expect((await app.request(url)).status, url).toBe(404)
      }
    }
  })

  it('keeps ":" in a path without a param or wildcard', async () => {
    for (const makeRouter of [() => new Hono(), () => new Hono({ router: new TrieRouter() })]) {
      const app = makeRouter()
      Route.api(pingTree, (r) => [
        r.contract(ping, PingController as never),
        r.get('/api/posts:publish', () => ({ route: 'publish' })),
      ]).mount(app)
      expect(await (await app.request('/api/posts:publish')).json()).toEqual({ route: 'publish' })
      expect((await app.request('/api/postsdelete')).status).toBe(404)
    }
  })

  it('checks a path without a param or wildcard only when it contains a colon and ends with ?', () => {
    expect(() =>
      Route.api(pingTree, (r) => [r.contract(ping, PingController as never), r.get('/api/a:b', () => 'ok')]),
    ).not.toThrow()
    expect(() =>
      Route.api(pingTree, (r) => [r.contract(ping, PingController as never), r.get('/api/a:b?', () => 'ok')]),
    ).toThrow(`[@laratype/http] Route.api: r.get('/api/a:b?'): ${literalRefused('a:b?', '?')}`)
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

    const rootLegacyApp = new Hono()
    defineRouteGroup('', { path: 'root/:name{[a-z]+}', method: 'get', controller: [LegacyController, 'show'] } as never, {
      apps: rootLegacyApp,
    } as never)
    expect(await (await rootLegacyApp.request('/root/ada')).json()).toEqual({
      route: 'legacy',
      params: { name: 'ada' },
    })
  })

  it('serves the accepted named regex route on both routers and keeps its own URLs only', async () => {
    for (const makeRouter of [() => new Hono(), () => new Hono({ router: new TrieRouter() })]) {
      const app = makeRouter()
      Route.api(pingTree, (r) => [
        r.contract(ping, PingController as never),
        r.delete('/api/q/:b{(?:[y])|admin}', (_req, params) => ({ route: 'q', params })),
      ]).mount(app)
      for (const segment of ['y', 'admin']) {
        const res = await app.request(`/api/q/${segment}`, { method: 'DELETE' })
        expect(res.status, segment).toBe(200)
        expect(await res.json(), segment).toEqual({ route: 'q', params: { b: segment } })
      }
      expect((await app.request('/api/admin', { method: 'DELETE' })).status).toBe(404)
      expect((await app.request('/api/q/other', { method: 'DELETE' })).status).toBe(404)
      expect((await app.request('/api/admin')).status).toBe(404)
    }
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
  ...['@\\0', '@\\1', '#\\0'].map((token) => () => ({ pattern: `y${token}`, sample: 'y' })),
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

const rawAlphabet = ":{}()[]|?*+.\\/#@^$&'`<>,=!-0123456789abcdefghijklmnopqrstuvwxyz"
const rawTokens: readonly string[] = [...rawAlphabet, '@\\0', '@\\1', '#\\0']

const randomRawText = (rng: () => number, min: number, max: number) => {
  const length = min + Math.floor(rng() * (max - min + 1))
  let text = ''
  for (let index = 0; index < length; index++) text += rawTokens[Math.floor(rng() * rawTokens.length)]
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

const validRawPaths = [
  '/api/users/:id',
  '/api/users/:id{[0-9]+}',
  '/api/posts/:id/comments',
  '/api/files/:path{.+}',
  '/api/files/*',
  '/api/q/:b{(?:[y])|admin}',
  '/api/:a?/:b?',
  '/api/:id{[0-9]+}?',
  '/api/:a/:b?/end',
  '/api/u/:id{[0-9]+}/v1.0',
  '/api/u/:id{[a-z]+}/@me',
  '/api/team/:team{[a-z-]+}/doc',
  '/api/items/:id{([0-9]+)}',
  '/api/x/:p{[a-z]{2,3}}/y',
  '/api/:name{(?!admin).+}',
  '/api/a.b/:id',
  '/api/:p{a/b}',
  '/api/:first?/:id',
  '/api/:id//a',
  '/api/:id/',
  '/api/*/draft',
  // two params: a router that numbers them must keep them apart
  '/api/:a/:b',
  '/api/:a{[0-9]+}/:b{[a-z]+}',
  '/api/:a{[a-z]+}/x/:b{[0-9]+}',
]

const regexTokens = ['a', '0', '[0-9]+', '[a-z]+', '+', '|', '@', '#', '\\0', '@0', '@\\0', '#\\0']

const generateRawRoutePath = (rng: () => number) => {
  if (rng() < 0.5) {
    let path = validRawPaths[Math.floor(rng() * validRawPaths.length)]!
    const insertions = 1 + Math.floor(rng() * 2)
    for (let count = 0; count < insertions; count++) {
      const at = Math.floor(rng() * (path.length + 1))
      path = path.slice(0, at) + rawTokens[Math.floor(rng() * rawTokens.length)] + path.slice(at)
    }
    return path
  }
  const kind = Math.floor(rng() * 5)
  if (kind === 4) {
    // two params with short regexes: one param's regex must not change what the other one reads
    const regex = () => {
      let text = ''
      const length = 1 + Math.floor(rng() * 3)
      for (let index = 0; index < length; index++) text += regexTokens[Math.floor(rng() * regexTokens.length)]
      return text
    }
    return `/api/:a{${regex()}}/:b{${regex()}}`
  }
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

const escapeRegExpText = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const oracleSegments = (path: string): string[] => {
  const segments: string[] = []
  let current = ''
  let depth = 0
  for (let index = 0; index < path.length; index++) {
    const char = path[index]!
    if (char === '{') depth++
    else if (char === '}' && depth > 0) depth--
    if (char === '/' && depth === 0) {
      segments.push(current)
      current = ''
    } else current += char
  }
  segments.push(current)
  if (segments[0] === '') segments.shift()
  return segments
}

const oracleExpandedPaths = (path: string): string[] => {
  if (!path.endsWith('?') || !path.includes(':')) return [path]
  const segments = path.split('/')
  const results: string[] = []
  let basePath = ''
  for (const segment of segments) {
    if (segment !== '' && !segment.includes(':')) basePath += '/' + segment
    else if (segment.includes(':')) {
      if (segment.endsWith('?')) {
        if (results.length === 0 && basePath === '') results.push('/')
        else results.push(basePath)
        const optionalSegment = segment.slice(0, -1)
        basePath += '/' + optionalSegment
        results.push(basePath)
      } else basePath += '/' + segment
    }
  }
  return results.filter((value, index, all) => all.indexOf(value) === index)
}

const oracleMatchersFor = (path: string): RegExp[] => {
  const matchers: RegExp[] = []
  for (const expanded of oracleExpandedPaths(path)) {
    const segments = oracleSegments(expanded)
    let source = '^'
    for (const segment of segments) {
      if (segment === '*') {
        source += '(?:/.*)?'
      } else if (segment.startsWith(':')) {
        const brace = segment.indexOf('{')
        if (brace !== -1 && segment.endsWith('}')) {
          const pattern = segment.slice(brace + 1, -1)
          source += `/(?:${pattern})`
        } else {
          source += '/[^/]+'
        }
      } else {
        source += '/' + escapeRegExpText(segment)
      }
    }
    source += '$'
    try {
      matchers.push(new RegExp(source))
    } catch {
      // An unbuildable oracle matcher must not hide the route: leave it out of the matcher list.
    }
  }
  return matchers
}

const probeSamples = ['a', '0', 'admin', 'y', 'x1']
const safeProbePath = /^[A-Za-z0-9/._~%@!,;=&'-]+$/
const fixedProbes = ['/api/admin', '/api/a', '/api/0', '/api/a/0', '/api/0/a', '/api/a/x/0']
const concreteProbesFor = (path: string, rng: () => number): Set<string> => {
  const probes = new Set(fixedProbes)
  for (const expanded of oracleExpandedPaths(path)) {
    // one probe with the same sample in every param, two with a sample of its own for each
    const shared = probeSamples[Math.floor(rng() * probeSamples.length)]!
    for (let variant = 0; variant < 3; variant++) {
      const parts: string[] = []
      for (const segment of oracleSegments(expanded)) {
        const sample = variant === 0 ? shared : probeSamples[Math.floor(rng() * probeSamples.length)]!
        if (segment === '*') {
          if (rng() < 0.5) parts.push(sample)
        } else {
          parts.push(segment.startsWith(':') ? sample : segment)
        }
      }
      const probe = '/' + parts.join('/')
      if (probe !== '/' && safeProbePath.test(probe)) probes.add(probe)
    }
  }
  return probes
}

const plainSegment = /^[A-Za-z0-9._~!,;=&'@-]+$/
const maxProbesPerForm = 8

/**
 * The probes an accepted route has to answer, decided from the written path alone, never from what Hono answers: a
 * probe that keeps every literal segment as written, where each param takes a sample its own regex matches as a whole
 * (`new RegExp("^(?:" + regex + ")$")`), in up to `maxProbesPerForm` combinations. The last param of a path ending with "?" may also be left out. Nothing is
 * claimed for a path with a wildcard, another optional param, an empty segment before the end, or a literal segment a
 * URL would rewrite, nor where one of the two conditions below holds. Those are only checked for unexpected matches.
 */
const mustMatchProbesFor = (path: string): Set<string> => {
  const probes = new Set<string>()
  const segments = oracleSegments(path)
  const last = segments.at(-1)!
  const optional = last.startsWith(':') && last.endsWith('?') && path.endsWith('?')
  if (optional) segments[segments.length - 1] = last.slice(0, -1)
  // Hono drops an empty segment when it expands an optional param, so "/api//:id?" is not served as written
  const emptySegmentDroppedByExpansion = optional && segments.includes('')
  if (emptySegmentDroppedByExpansion) return probes
  const forms = optional ? [segments, segments.slice(0, -1)] : [segments]
  for (const form of forms) {
    const plain = form.every((segment, index) => {
      if (segment.startsWith(':')) return !segment.endsWith('?')
      if (segment === '') return index === form.length - 1
      return segment !== '.' && segment !== '..' && plainSegment.test(segment)
    })
    if (!plain) continue
    // the samples each param's own regex matches as a whole, in segment order
    const choices = form.filter((segment) => segment.startsWith(':')).map((segment) => {
      const brace = segment.indexOf('{')
      if (brace === -1) return probeSamples
      const whole = new RegExp(`^(?:${segment.slice(brace + 1, -1)})$`)
      return probeSamples.filter((sample) => whole.test(sample))
    })
    const total = choices.reduce((count, samples) => Math.min(count * samples.length, maxProbesPerForm), 1)
    // probe "n" takes the digits of n as its sample indexes, the first param changing fastest
    const combinations = Array.from({ length: total }, (_, n) => {
      let rest = n
      return choices.map((samples) => {
        const sample = samples[rest % samples.length]!
        rest = Math.floor(rest / samples.length)
        return sample
      })
    })
    // and every sample all params accept, taken by each of them (`/x1/x1`), which the cap above can leave out
    const common = choices.length ? probeSamples.filter((sample) => choices.every((samples) => samples.includes(sample))) : []
    for (const values of [...combinations, ...common.map((sample) => choices.map(() => sample))]) {
      let param = 0
      const parts = form.map((segment) => (segment.startsWith(':') ? values[param++]! : segment))
      // A param's regex that can take "/" may swallow the segments after it, and TrieRouter does not give them back:
      // "/:a{[0*-y9]+}/:b" does not serve "/a/a" there ("*-y" is a range that holds "/")
      const earlierRegexTakesFollowingSegments = form.some((segment, index) => {
        const brace = segment.indexOf('{')
        if (!segment.startsWith(':') || brace === -1) return false
        const taken = new RegExp(`^(?:${segment.slice(brace + 1, -1)})(?=/|$)`).exec(parts.slice(index).join('/'))
        return taken !== null && taken[0].length > parts[index]!.length
      })
      if (!earlierRegexTakesFollowingSegments && parts.length > 0) probes.add('/' + parts.join('/'))
    }
  }
  return probes
}

describe('seeded raw route path property (both routers)', () => {
  it.each([
    ['SmartRouter', () => new Hono()],
    ['TrieRouter', () => new Hono({ router: new TrieRouter() })],
  ] as const)('requires an answer on a path whose params accept no common sample (%s)', async (_, makeApp) => {
    const path = '/api/:a{[0-9]+}/:b{[a-z]+}'
    const probes = [...mustMatchProbesFor(path)]
    expect(probes.length).toBeGreaterThan(0)
    const app = makeApp()
    Route.api(pingTree, (r) => [r.contract(ping, PingController as never), r.get(path, () => ({ route: 'candidate' }))]).mount(app)
    for (const probe of probes) {
      const res = await app.request(probe)
      expect(res.status, probe).toBe(200)
      expect(await res.json(), probe).toEqual({ route: 'candidate' })
    }
  })

  // its own tree, away from "/api": a candidate under "/api" is not refused for overlapping these routes
  const otherTree = defineApi({ ping: { contract: ping, path: '/zz/ping', scopes: [] } })
  for (const [routerName, makeApp] of [
    ['SmartRouter', () => new Hono()],
    ['TrieRouter', () => new Hono({ router: new TrieRouter() })],
  ] as const) {
    it(`accepted paths serve their own URLs and no other (${routerName}, ${propertyCases} cases)`, async () => {
      const rng = random(propertySeed ^ 0x5a17)
      let booted = 0
      let skipped = 0
      let regExp = 0
      let required = 0
      for (let testCase = 0; testCase < propertyCases; testCase++) {
        const path = generateRawRoutePath(rng)
        const app = makeApp()
        let routes
        try {
          routes = Route.api(otherTree, (r) => [
            r.contract(ping, PingController as never),
            r.get('/zz/sibling/:n{[0-9]+}/:m', (_req, params) => ({ route: 'sibling', params })),
            r.get(path, (_req, params) => ({ route: 'candidate', params })),
            r.delete(path, (_req, params) => ({ route: 'candidate', params })),
          ])
        } catch (error) {
          if (error instanceof Error && error.message.startsWith('[@laratype/http]')) {
            skipped++
            continue
          }
          throw error
        }
        routes.mount(app)
        const sibling = await app.request('/zz/sibling/1/two')
        expect(sibling.status, `${routerName} ${path}`).toBe(200)
        expect(await sibling.json(), `${routerName} ${path}`).toEqual({ route: 'sibling', params: { n: '1', m: 'two' } })
        if (app.router.name.includes('RegExpRouter')) regExp++
        const matchers = oracleMatchersFor(path)
        for (const probe of mustMatchProbesFor(path)) {
          for (const method of ['GET', 'DELETE'] as const) {
            const res = await app.request(probe, { method })
            const label = `${routerName} ${method} ${probe} ${path}`
            expect(res.status, label).toBe(200)
            expect(await res.json(), label).toMatchObject({ route: 'candidate' })
            required++
          }
        }
        for (const probe of concreteProbesFor(path, rng)) {
          for (const method of ['GET', 'DELETE'] as const) {
            const res = await app.request(probe, { method })
            const label = `${routerName} ${method} ${probe} ${path}`
            expect(res.status, label).not.toBe(500)
            if (res.status !== 200) continue
            const json = (await res.json()) as { route: string; params: Record<string, string> }
            if (json.route !== 'candidate') continue
            expect(matchers.some((matcher) => matcher.test(probe)), `${label}: reached the candidate`).toBe(true)
            for (const value of Object.values(json.params)) {
              expect(probe, `${label}: param value ${value}`).toContain(value)
            }
          }
        }
        booted++
      }
      expect(booted, `${routerName} booted apps`).toBeGreaterThan(0)
      expect(booted + skipped, `${routerName} cases`).toBe(propertyCases)
      expect(required, `${routerName} required matches`).toBeGreaterThan(0)
      // the default router must really run on RegExpRouter, which builds one regex from every route
      if (routerName === 'SmartRouter') expect(regExp, 'booted on RegExpRouter').toBeGreaterThan(booted / 2)
    })
  }
})
