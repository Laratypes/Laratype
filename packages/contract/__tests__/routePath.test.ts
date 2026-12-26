import { describe, expect, it } from 'vitest'
import { Endpoint, apiPaths, apiRoutes, defineApi, defineContract, endpoint, isEndpointPath } from '@laratype/contract'

const get = (path: string) => endpoint.get(path as `/${string}`)

const endpointRefuses = (path: string, detail: string) =>
  expect(() => get(path)).toThrow(new TypeError(`[@laratype/contract] endpoint.get(): route ${JSON.stringify(path)}: ${detail}`))

describe('route path check', () => {
  it('leaves isEndpointPath as the one leading-slash and control rule', () => {
    for (const path of [String.raw`/x/:p{[\.*$]}`, '/x/:p{a)|(?:b}', '/x/a|b/:id']) {
      expect(isEndpointPath(path)).toBe(true)
    }
  })

  it('refuses # or @ followed by a digit and .*$ anywhere in a param regex', () => {
    const cases: Array<[string, string]> = [
      [String.raw`/x/:p{a#0}`, '#0'],
      [String.raw`/x/:p{a@1}`, '@1'],
      [String.raw`/x/:p{a#0@1}`, '#0'],
      [String.raw`/x/:p{a.*$}`, '.*$'],
      [String.raw`/x/:p{[\.*$]}`, '.*$'],
      [String.raw`/x/:p{z\.*$}`, '.*$'],
      [String.raw`/x/:p{\#0}`, '#0'],
    ]
    for (const [path, token] of cases) {
      const pattern = path.slice(path.indexOf('{') + 1, -1)
      endpointRefuses(
        path,
        `param "p": the regex ${JSON.stringify(pattern)} contains ${JSON.stringify(token)}; a param regex must not contain "#" or "@" followed by a digit, or ".*$"`,
      )
    }
  })

  it('refuses a param regex that is empty or is not a valid regular expression alone', () => {
    endpointRefuses('/x/:p{}', 'param "p": the regex is empty; write a regex between the braces')
    for (const pattern of ['a)|(?:b', '[', '(', '*', 'a{2,1}']) {
      const path = `/x/:p{${pattern}}`
      endpointRefuses(path, `param "p": the regex ${JSON.stringify(pattern)} is not a valid regular expression by itself`)
    }
  })

  it('refuses a named group and a numbered or named backreference anywhere', () => {
    for (const pattern of [String.raw`(?<n>a)`, String.raw`x(?<n>a)`, String.raw`(?<n>a|b)`]) {
      const token = /\(\?<[^>]*>/.exec(pattern)![0]
      endpointRefuses(
        `/x/:p{${pattern}}`,
        `param "p": the regex ${JSON.stringify(pattern)} has a named group ${JSON.stringify(token)}; use a non-capturing group "(?:...)" instead`,
      )
    }
    for (const pattern of [String.raw`\1`, String.raw`a\1b`, String.raw`a\9`]) {
      const token = pattern.slice(pattern.indexOf('\\'), pattern.indexOf('\\') + 2)
      endpointRefuses(
        `/x/:p{${pattern}}`,
        `param "p": the regex ${JSON.stringify(pattern)} has a backreference ${JSON.stringify(token)}; a param regex must not use backreferences ("\\1" to "\\9", "\\k")`,
      )
    }
    for (const pattern of [String.raw`\k<n>`, String.raw`a\kb`]) {
      const token = pattern.includes('\\k<') ? '\\k<n>' : '\\k'
      endpointRefuses(
        `/x/:p{${pattern}}`,
        `param "p": the regex ${JSON.stringify(pattern)} has a backreference ${JSON.stringify(token)}; a param regex must not use backreferences ("\\1" to "\\9", "\\k")`,
      )
    }
  })

  it('refuses a leading "(?" group other than "(?:" whose closing ")" ends the pattern, and accepts the lookarounds that work today', () => {
    for (const pattern of ['(?=a)', '(?!a)', '(?<=a)', '(?<!a)']) {
      endpointRefuses(
        `/x/:p{${pattern}}`,
        `param "p": the regex ${JSON.stringify(pattern)} starts with a "(?" group other than "(?:" whose closing ")" ends the pattern; write it as "(?:...)" or put the rest of the pattern after the group`,
      )
    }
    for (const pattern of [
      '(?!admin).+',
      '(?=a)a',
      '(?=a)b',
      '(?<=a)b',
      '(?<!a)b',
      '(?:a)',
      '(?:acme|zzz)',
      '(a)',
      '(a|b)',
      '((a))',
      'x(a)',
      '(a)x',
    ]) {
      expect(() => get(`/x/:p{${pattern}}`), pattern).not.toThrow()
    }
  })

  it('refuses a brace that is not a quantifier and a "/" after a quantifier brace', () => {
    for (const pattern of [
      String.raw`a}b`,
      String.raw`a{b}`,
      String.raw`[{]`,
      String.raw`\{`,
      String.raw`\}`,
      String.raw`\{2\}`,
      String.raw`\p{L}`,
      String.raw`\u{41}`,
      String.raw`a{{2}}`,
      String.raw`a{2`,
      String.raw`a}`,
    ]) {
      expect(() => get(`/x/:p{${pattern}}`), pattern).toThrow(/param "p": the regex .* has a brace .* that is not a quantifier/)
    }
    for (const [pattern, token] of [
      ['a{2}/x', '{2}'],
      ['a{2}b/c', '{2}'],
      ['[0-9]{2,4}/x', '{2,4}'],
      ['a{2,}/x', '{2,}'],
    ] as const) {
      endpointRefuses(
        `/x/:p{${pattern}}`,
        `param "p": the regex ${JSON.stringify(pattern)} has a "/" after the quantifier ${JSON.stringify(token)}`,
      )
    }
    for (const pattern of [String.raw`a{2}`, String.raw`a{2,}`, String.raw`a{2,4}`, String.raw`[0-9]{2,4}`, String.raw`a/b{2}`, String.raw`a{2}?`, String.raw`\d{2,3}`]) {
      expect(() => get(`/x/:p{${pattern}}`), pattern).not.toThrow()
    }
  })

  it('refuses a plain segment with |, {, }, ?, or # / @ before a digit when the path has a param or wildcard', () => {
    for (const [path, segment, token] of [
      ['/api/:id/a|b', 'a|b', '|'],
      ['/api/:id/a{b}', 'a{b}', '{'],
      ['/api/:id/a}b', 'a}b', '}'],
      ['/api/:id/a?b', 'a?b', '?'],
      ['/api/:id/a#0b', 'a#0b', '#0'],
      ['/api/:id/a@1b', 'a@1b', '@1'],
      ['/api/a|b/*', 'a|b', '|'],
    ] as const) {
      endpointRefuses(
        path,
        `the segment ${JSON.stringify(segment)} contains ${JSON.stringify(token)}; a literal segment of a route path with a param or wildcard must not contain "|", "{", "}", "?", or "#" or "@" followed by a digit`,
      )
    }
    // ":" inside a plain segment is left alone; empty segments and a trailing slash are allowed
    for (const path of ['/api/a:b/:id', '/api/:id/a:b', '/api/:id//a', '/api/:id/', '/files/*']) {
      expect(() => get(path), path).not.toThrow()
    }
    // A path with no param and no wildcard is not checked
    for (const path of ['/a|b', '/a{b}', '/a}b', '/a?b', '/a#0b', '/a@1b', '/:a}b']) {
      expect(() => get(path), path).not.toThrow()
    }
  })

  it('checks optional param forms without refusing the ? of a param', () => {
    for (const path of ['/x/:id?', '/x/:first?/:id', '/x/:first?/fixed/:last?', '/x/:id{[0-9]+}?', '/x/:id?/details']) {
      expect(() => get(path), path).not.toThrow()
    }
  })

  it('checks entry paths in defineApi, including an api.base prefix param', () => {
    const contract = defineContract()({ index: endpoint.get('/') })
    const entry = (path: string, name = 'users') => () =>
      defineApi({ [name]: { contract, path, scopes: [] } } as never)
    const base = String.raw`/api/:base{[\.*$]}/users`
    const basePattern = String.raw`[\.*$]`
    expect(entry(base)).toThrow(
      `[@laratype/contract] defineApi: "users": route ${JSON.stringify(base)}: param "base": the regex ${JSON.stringify(basePattern)} contains ".*$"; a param regex must not contain "#" or "@" followed by a digit, or ".*$"`,
    )
    expect(entry('/api/a|b/:id')).toThrow(
      `[@laratype/contract] defineApi: "users": route "/api/a|b/:id": the segment "a|b" contains "|"; a literal segment of a route path with a param or wildcard must not contain "|", "{", "}", "?", or "#" or "@" followed by a digit`,
    )
    // A path without a param or wildcard is not checked
    expect(entry('/api/a|b')).not.toThrow()
    expect(entry('/x/:a}b')).not.toThrow()
  })

  it('re-checks a forged endpoint path on the walk', () => {
    const bad = String.raw`/x/:p{[\.*$]}`
    const pattern = String.raw`[\.*$]`
    const forged = new Endpoint({ method: 'get', path: bad, status: 204, throws: [] })
    const contract = defineContract()({ show: forged as never })
    const detail = `route ${JSON.stringify(bad)}: param "p": the regex ${JSON.stringify(pattern)} contains ".*$"; a param regex must not contain "#" or "@" followed by a digit, or ".*$"`
    expect(() => apiPaths(contract)).toThrow(`[@laratype/contract] apiPaths: "show": ${detail}`)
    expect(() => apiRoutes(contract)).toThrow(`[@laratype/contract] apiRoutes: "show": ${detail}`)
  })

  it('accepts every ordinary regex from docs/v1, examples and tests', () => {
    const ordinary = [
      '[0-9]+',
      '[a-z0-9]+',
      '[a-z0-9_-]+',
      '[a-zA-Z0-9_-]+',
      '[a-z]+',
      '[a-z-]+',
      '[a-z-0]+',
      '[-a]+',
      '[\\d-]+',
      '[A-Za-z_]\\w*',
      '\\d+',
      '\\d{4}',
      'v\\d+',
      '\\d{2,3}',
      '[a-z]{2,3}',
      '[0-9]{2,4}',
      '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}',
      '[0-9a-f]{2,4}',
      '([\\w ]+)',
      '[\\w ]+',
      '.+',
      '.*',
      '.+/.+',
      '.+/.+(?=/raw)',
      'a/b{2}',
      'a|.+/.+',
      'a/b|a/b/c',
      '(a)|.+/.+',
      '(.+)/(.+)',
      '[a-z/]+',
      '[a-z]+/[0-9]+',
      '[^/]+',
      '[^.]+',
      '[^]+',
      '.+?/.+?',
      'a.*',
      '(?:json|xml)',
      '(?:acme|zzz)',
      'acme|zzz',
      'x|members',
      '(a)|b',
      'acme[,-0]members',
      'users[,-0]me',
      'a[^x]b',
      'a|[,-0]',
      'a[.-/]b',
      'a[\\x2c-\\x30]b',
      'a[!-~]b',
      'a[--0]b',
      '(?!admin).+',
      '(?<=a)b',
      '(?<!a)b',
      '(?=a)a',
      '(a|b)',
      '((a))',
      '(?:a)',
      'a{2}',
      'a{2,}',
      'a{2,4}?',
      '\\x31',
      '[\\x30-\\x39]+',
      '\\u0041',
      'a\\x2fraw',
      'zzz\\u002fa',
      'a*',
      'public|draft',
    ]
    for (const pattern of ordinary) {
      expect(() => get(`/x/:p{${pattern}}`), pattern).not.toThrow()
    }
  })

  it('scans a long path once and still checks its param', () => {
    const long = `/${'a'.repeat(20_000)}/:id{[0-9]+}`
    expect(() => get(long)).not.toThrow()
    const bad = `/${'a|'.repeat(5_000)}/:id`
    expect(() => get(bad)).toThrow(/the segment .* contains "\|"/)
  })

  it('handles unicode, a lone surrogate, prototype-like names and long regex text', () => {
    for (const path of ['/x/:p{[\u00e9]+}', `/x/:p{${'\uD800'}}`, '/x/:__proto__{[0-9]+}', '/x/:constructor{[a-z]+}']) {
      expect(() => get(path), path).not.toThrow()
    }
    const longRegex = `[a-z]{1,2}|${'a|'.repeat(5_000)}b`
    expect(() => get(`/x/:p{${longRegex}}`)).not.toThrow()
  })
})
