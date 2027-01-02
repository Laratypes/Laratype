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

  it('refuses $ anywhere in a param regex', () => {
    for (const [path, name] of [
      [String.raw`/api/p/:a{[\.$'*$]}`, 'a'],
      [String.raw`/api/r/:c{z\.$'*$}`, 'c'],
      [String.raw`/x/:p{a$}`, 'p'],
      [String.raw`/x/:p{a.*$}`, 'p'],
      [String.raw`/x/:p{[\.*$]}`, 'p'],
      [String.raw`/x/:p{z\.*$}`, 'p'],
      [String.raw`/x/:p{a\$b}`, 'p'],
    ] as const) {
      const pattern = path.slice(path.indexOf('{') + 1, -1)
      endpointRefuses(
        path,
        `param ${JSON.stringify(name)}: the regex ${JSON.stringify(pattern)} contains "$"; a param regex always matches the whole segment, so "$" is not needed, and neither is "^"; write "\\x24" for a literal dollar`,
      )
    }
  })

  it('refuses # or @ followed by a digit anywhere in a param regex', () => {
    const cases: Array<[path: string, token: string, char: string]> = [
      [String.raw`/x/:p{a#0}`, '#0', '#'],
      [String.raw`/x/:p{a@1}`, '@1', '@'],
      [String.raw`/x/:p{a#0@1}`, '#0', '#'],
      [String.raw`/x/:p{\#0}`, '#0', '#'],
    ]
    for (const [path, token, char] of cases) {
      const pattern = path.slice(path.indexOf('{') + 1, -1)
      endpointRefuses(
        path,
        `param "p": the regex ${JSON.stringify(pattern)} contains ${JSON.stringify(token)}; a param regex must not contain "#" or "@" followed by a digit, or by a backslash and a digit; write "[${char}]" for a literal "${char}", or write it last in a character class, "[a-z0-9${char}]"`,
      )
    }
  })

  const NAME_RULE = 'a param name is one or more ASCII letters, digits, "_" or "-"'
  const OPTIONAL_RULE = 'a param is optional only when its segment ends with "?" and the path ends with "?"'
  const SUFFIX_HINT = 'put the text after the name in its own segment, or write a regex for the whole segment (":name{regex}")'
  const nameIssue = (name: string, hint?: string) =>
    `param ${JSON.stringify(name)}: ${NAME_RULE}${hint === undefined ? '' : `; ${hint}`}`

  it('accepts a param name of ASCII letters, digits, "_" and "-"', () => {
    for (const path of [
      '/api/:id',
      '/api/:user_id/:post-id/:A1',
      '/api/:1',
      '/api/:__proto',
      '/api/:Constructor{[a-z]+}',
      '/api/:prototypes',
      '/api/:a?',
      '/api/:a?/:b?',
      '/api/:a{[0-9]+}?',
      `/api/:${'a'.repeat(10_000)}`,
    ]) {
      expect(() => get(path), path).not.toThrow()
    }
  })

  const reservedIssue = (name: string) =>
    `param ${JSON.stringify(name)}: a param must not be named "__proto__", "constructor" or "prototype"`

  it('refuses a param named __proto__, constructor or prototype', () => {
    for (const name of ['__proto__', 'constructor', 'prototype']) {
      for (const path of [`/api/:${name}`, `/api/:${name}{[0-9]+}`, `/api/:${name}?`, `/api/:id/:${name}/x`, `/api/:${name}(a)`]) {
        endpointRefuses(path, reservedIssue(name))
      }
    }
  })

  it('refuses any other character in a param name', () => {
    for (const name of ['a b', 'a+b', 'a*', 'a|b', 'a$', 'a^', 'a)', 'a\\', 'a#x', 'a%20', 'a,b', 'a;b', 'a=b', 'a&b', "a'b", 'a~', 'a!', 'caf\u00e9', 'a\uD800', '.a', '@a']) {
      expect(() => get(`/api/:${name}/x`), name).toThrow(`param ${JSON.stringify(name)}: ${NAME_RULE}`)
    }
  })

  it('refuses a param written with its regex in parentheses and shows the braced form', () => {
    for (const [path, name, hint] of [
      [String.raw`/:id(\d+)`, 'id', String.raw`:id{\d+}`],
      [String.raw`/:id(\d{2})/x`, 'id', String.raw`:id{\d{2}}`],
      [String.raw`/:id(a|b)`, 'id', ':id{a|b}'],
      // the "?" stays when the path ends with it
      [String.raw`/:id(\d+)?`, 'id', String.raw`:id{\d+}?`],
      [String.raw`/:id(\d+)/:a?`, 'id', String.raw`:id{\d+}`],
      // a regex the check refuses is not shown
      [String.raw`/:id(a$)`, 'id', ':name{regex}'],
      [String.raw`/:id(\d+)(x)`, 'id', ':name{regex}'],
      [String.raw`/:id()`, 'id', ':name{regex}'],
      [String.raw`/:id(\d+).json`, String.raw`id(\d+).json`, ':name{regex}'],
      [String.raw`/:id(`, 'id(', ':name{regex}'],
    ] as const) {
      endpointRefuses(path, nameIssue(name, `write "${hint}"`))
    }
    // a "/" inside the parentheses splits the segment
    expect(() => get('/:id([^/]+)')).toThrow(nameIssue('id([^', 'write ":name{regex}"'))
    // a "?" before the end of the path comes first
    endpointRefuses(String.raw`/p/:id(\d+)?/z`, nameIssue('id', OPTIONAL_RULE))
  })

  it('refuses a "?" in the middle of a path', () => {
    for (const [path, name] of [
      ['/x/:id?/y', 'id?'],
      ['/x/:first?/:id', 'first?'],
      ['/x/:a??', 'a?'],
      ['/x/:a?b', 'a?b'],
    ] as const) {
      endpointRefuses(path, nameIssue(name, OPTIONAL_RULE))
    }
  })

  it('refuses text after a param name with one hint', () => {
    for (const [path, name] of [
      ['/:file.json', 'file.json'],
      ['/:id:publish', 'id:publish'],
      ['/:id.:format', 'id.:format'],
      ['/:from-:to', 'from-:to'],
      ['/f/:file.json?', 'file.json'],
      ['/f/:id.', 'id.'],
      ['/:id@2', 'id@2'],
      ['/:id.json{[0-9]+}', 'id.json'],
    ] as const) {
      endpointRefuses(path, nameIssue(name, SUFFIX_HINT))
    }
    // with no name before the text, the rule alone
    endpointRefuses('/:.json', nameIssue('.json'))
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
        `param "p": the regex ${JSON.stringify(pattern)} has a backreference ${JSON.stringify(token)}; a param regex must not use backreferences ("\\1" to "\\9", "\\k"); write the repeated part out again`,
      )
    }
    for (const pattern of [String.raw`\k<n>`, String.raw`a\kb`]) {
      const token = pattern.includes('\\k<') ? '\\k<n>' : '\\k'
      endpointRefuses(
        `/x/:p{${pattern}}`,
        `param "p": the regex ${JSON.stringify(pattern)} has a backreference ${JSON.stringify(token)}; a param regex must not use backreferences ("\\1" to "\\9", "\\k"); write "k" for a literal "k"`,
      )
    }
  })

  it('refuses a leading "(?" group other than "(?:" whose closing ")" ends the pattern, and accepts the lookarounds the rule allows', () => {
    for (const pattern of [
      '(?=a)',
      '(?!a)',
      '(?<=a)',
      '(?<!a)',
      '(?=(a))',
      '(?!(a|b))',
      '(?<=(?:a)(b))',
      String.raw`(?=\))`,
      '(?=[)])',
      String.raw`(?=[\]()])`,
      '(?=((a)))',
    ]) {
      endpointRefuses(
        `/x/:p{${pattern}}`,
        `param "p": the regex ${JSON.stringify(pattern)} starts with a "(?" group other than "(?:" whose closing ")" ends the pattern; write it as "(?:...)" or put the rest of the pattern after the group`,
      )
    }
    for (const pattern of [
      '(?!admin).+',
      '(?!(a|b)).+',
      '(?=(a))b',
      String.raw`(?=a)\)`,
      '(?=a)[)]',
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

  it('checks the joined path of a mounted route in apiPaths and apiRoutes with one message', () => {
    for (const [prefix, suffix, detail] of [
      ['/api/:base', '/posts:publish', 'the segment "posts:publish" contains ":"'],
      ['/api/:base{[0-9]+}', '/a|b', 'the segment "a|b" contains "|"'],
      ['/api/a|b', '/:id', 'the segment "a|b" contains "|"'],
      ['/api/:p{a/b}', '/x/:q?', 'param "p": the regex "a/b" contains "/"'],
    ] as const) {
      const contract = defineContract()({ show: endpoint.get(suffix) })
      let tree: ReturnType<typeof defineApi>
      try {
        tree = defineApi({ users: { contract, path: prefix, scopes: [] } } as never)
      } catch {
        // the prefix alone is refused at definition
        expect(prefix).toBe('/api/a|b')
        continue
      }
      const message = `[@laratype/contract] users.show (GET ${prefix}${suffix}): ${detail}`
      expect(() => apiPaths(tree)).toThrow(message)
      expect(() => apiRoutes(tree)).toThrow(message)
    }
  })

  it('refuses # or @ followed by a backslash and a digit in a param regex, at definition and in defineApi', () => {
    const contract = defineContract()({ index: endpoint.get('/') })
    const rule = 'a param regex must not contain "#" or "@" followed by a digit, or by a backslash and a digit'
    for (const [path, detail] of [
      [String.raw`/:a{[0-9]+}/:b{y@\0}`, String.raw`param "b": the regex "y@\\0" contains "@\\0"; ${rule}; write "[@]" for a literal "@", or write it last in a character class, "[a-z0-9@]"`],
      [String.raw`/x/:p{a#\1}`, String.raw`param "p": the regex "a#\\1" contains "#\\1"; ${rule}; write "[#]" for a literal "#", or write it last in a character class, "[a-z0-9#]"`],
    ] as const) {
      endpointRefuses(path, detail)
      expect(() => defineApi({ users: { contract, path, scopes: [] } } as never), path).toThrow(
        `[@laratype/contract] defineApi: "users": route ${JSON.stringify(path)}: ${detail}`,
      )
    }
    for (const path of [String.raw`/x/:p{[a-z]+@\d+}`, String.raw`/x/:p{@\w+}`]) {
      expect(() => get(path), path).not.toThrow()
    }
  })

  it('refuses an unescaped "^" outside a character class', () => {
    for (const pattern of ['^a', 'a|^b', '(?:^a)', '(?!^)a', String.raw`\\^a`, String.raw`[a]^`]) {
      endpointRefuses(
        `/x/:p{${pattern}}`,
        `param "p": the regex ${JSON.stringify(pattern)} contains "^"; a param regex always matches the whole segment, so "^" is not needed; write "\\^" for a literal "^"`,
      )
    }
    for (const pattern of ['[^/]+', String.raw`\^`, String.raw`a\^b`, '[a^]+', String.raw`[\]^]+`, '[^]^'.slice(0, 3)]) {
      expect(() => get(`/x/:p{${pattern}}`), pattern).not.toThrow()
    }
  })

  it('accepts an escaped backslash before a digit and group text inside a class', () => {
    for (const pattern of [String.raw`a\\1`, String.raw`a\\k`, '[(?<>]+', String.raw`[\1]`, String.raw`\[(?:a)`, '(?<=a)b']) {
      expect(() => get(`/x/:p{${pattern}}`), pattern).not.toThrow()
    }
  })

  it('says how to write a literal "#" or "@"', () => {
    const rule = 'a param regex must not contain "#" or "@" followed by a digit, or by a backslash and a digit'
    for (const [pattern, token, char] of [
      ['[a-z@0-9]+', '@0', '@'],
      ['y#1', '#1', '#'],
    ] as const) {
      endpointRefuses(
        `/x/:p{${pattern}}`,
        `param "p": the regex ${JSON.stringify(pattern)} contains ${JSON.stringify(token)}; ${rule}; write "[${char}]" for a literal "${char}", or write it last in a character class, "[a-z0-9${char}]"`,
      )
    }
  })

  it('shows only hints that are accepted when written literally', () => {
    // each case: a refused path, the hint its message ends with, and that hint used in a path
    for (const [path, hint, used] of [
      [String.raw`/x/:p{a$}`, String.raw`write "\x24" for a literal dollar`, String.raw`/x/:p{\x24}`],
      ['/x/:p{^a}', String.raw`write "\^" for a literal "^"`, String.raw`/x/:p{\^}`],
      ['/x/:p{y@0}', 'write "[@]" for a literal "@"', '/x/:p{[@]}'],
      ['/x/:p{y@0}', 'write it last in a character class, "[a-z0-9@]"', '/x/:p{[a-z0-9@]}'],
      [String.raw`/x/:p{y\#0}`, 'write "[#]" for a literal "#"', '/x/:p{[#]}'],
      [String.raw`/x/:p{y\#0}`, 'write it last in a character class, "[a-z0-9#]"', '/x/:p{[a-z0-9#]}'],
      [String.raw`/:id(\d+)`, String.raw`write ":id{\d+}"`, String.raw`/:id{\d+}`],
      ['/:file.json', 'write a regex for the whole segment (":name{regex}")', '/:name{regex}'],
      [String.raw`/x/:p{\{2\}}`, String.raw`write "\x7b" for a literal brace`, String.raw`/x/:p{\x7b}`],
      ['/x/:p{[}{]}', String.raw`write "\x7d" for a literal brace`, String.raw`/x/:p{\x7d}`],
      [String.raw`/x/:p{\p{L}}`, 'list the characters in a class, such as "[a-z]"', '/x/:p{[a-z]}'],
      [String.raw`/x/:p{\u{41}}`, String.raw`write a code point as "\uXXXX"`, String.raw`/x/:p{\u0041}`],
      ['/x/:p{a{2}/x}', String.raw`write "\x2f" for that "/"`, String.raw`/x/:p{a{2}\x2fx}`],
      ['/x/:p{(?<n>a)}', 'use a non-capturing group "(?:...)" instead', '/x/:p{(?:a)}'],
      [String.raw`/x/:p{a\kb}`, 'write "k" for a literal "k"', '/x/:p{akb}'],
      ['/x/:p{a/b}?', 'drop the "?" at the end of the path, or write a regex without "/"', '/x/:p{a/b}'],
      ['/x/:p{(?=a)}', 'write it as "(?:...)" or put the rest of the pattern after the group', '/x/:p{(?:a)}'],
      ['/a:b/:id', 'write "a/b" instead', '/a/b/:id'],
    ] as const) {
      expect(() => get(path), path).toThrow(hint)
      expect(() => get(used), used).not.toThrow()
    }
    // a "/" form that is itself refused is not shown
    expect(() => get('/a:b|c/:id')).toThrow(/a wildcard$/)
  })

  it('builds hints for prototype names, unicode and very long text', () => {
    endpointRefuses('/:__proto__(a)', reservedIssue('__proto__'))
    endpointRefuses('/:id(\u00e9\uD800)', nameIssue('id', 'write ":id{\u00e9\uD800}"'))
    const long = [`/:${'a.'.repeat(100_000)}`, `/:id(${'('.repeat(200_000)}`, `/:id${':'.repeat(200_000)}`, `/:${'?'.repeat(200_000)}x`]
    for (const path of long) {
      const started = performance.now()
      expect(() => get(path)).toThrow(/a param name is one or more ASCII letters/)
      expect(performance.now() - started, path.slice(0, 20)).toBeLessThan(1000)
    }
  })

  it('checks a 200,000 character regex in under a second', () => {
    const long = [
      `[${'(?<'.repeat(70_000)}]+`,
      `(?<n>a)${'(?<'.repeat(70_000)}`,
      `${'a'.repeat(200_000)}`,
      `[${'a@0'.repeat(70_000)}]`,
      'a@0'.repeat(70_000),
      `${'[@0]'.repeat(50_000)}`,
      `${String.raw`\\`.repeat(100_000)}`,
    ]
    for (const pattern of long) {
      const started = performance.now()
      try {
        get(`/x/:p{${pattern}}`)
      } catch {
        // refused or not, only the time counts
      }
      expect(performance.now() - started, pattern.slice(0, 20)).toBeLessThan(1000)
    }
  })

  it('refuses a brace that is not a quantifier and a "/" after a quantifier brace', () => {
    for (const pattern of [
      String.raw`a{b}`,
      String.raw`[{}]`,
      String.raw`\{2\}`,
      String.raw`\p{L}`,
      String.raw`\u{41}`,
      String.raw`a{{2}}`,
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
        `param "p": the regex ${JSON.stringify(pattern)} has a "/" after the quantifier ${JSON.stringify(token)}; write "\\x2f" for that "/"`,
      )
    }
    for (const pattern of [String.raw`a{2}`, String.raw`a{2,}`, String.raw`a{2,4}`, String.raw`[0-9]{2,4}`, String.raw`a/b{2}`, String.raw`a{2}?`, String.raw`\d{2,3}`]) {
      expect(() => get(`/x/:p{${pattern}}`), pattern).not.toThrow()
    }
  })

  it('checks paths with /:, *, or a colon and a trailing ?, and leaves other paths alone', () => {
    for (const path of ['/api/a:b', '/api/a#0b', '/a|b', '/a{b}', '/a}b', '/a?b', '/a@1b']) {
      expect(() => get(path), path).not.toThrow()
    }
    const literal =
      'a literal segment of a checked route path must not contain "\\", "^", "$", "+", "(", ")", "[", "]", "{", "}", "|", "?", "*", or "#" or "@" followed by a digit, or ":" when the path has a param or a wildcard'
    // ":" stays in a path without a param or wildcard, so this one is refused for its "?"
    endpointRefuses('/api/a:b?', `the segment "a:b?" contains "?"; ${literal}`)
    endpointRefuses('/api/a:b/:id', `the segment "a:b" contains ":"; ${literal}; write "a/b" instead`)
    endpointRefuses('/files/a:b/*', `the segment "a:b" contains ":"; ${literal}; write "a/b" instead`)
    endpointRefuses('/api/a*', `the segment "a*" contains "*"; ${literal}`)
  })

  it('refuses refused text in a literal segment in every position of a checked path', () => {
    const literal =
      'a literal segment of a checked route path must not contain "\\", "^", "$", "+", "(", ")", "[", "]", "{", "}", "|", "?", "*", or "#" or "@" followed by a digit, or ":" when the path has a param or a wildcard'
    for (const [segment, token] of [
      ['a|b', '|'],
      ['a?b', '?'],
      ['a#0b', '#0'],
      ['a@1b', '@1'],
      ['a:b', ':'],
      ['a**', '*'],
      ['a*b', '*'],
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
        endpointRefuses(
          path,
          `the segment ${JSON.stringify(segment)} contains ${JSON.stringify(token)}; ${literal}${token === ':' ? '; write "a/b" instead' : ''}`,
        )
      }
    }
    endpointRefuses('/api/:id/posts:publish', `the segment "posts:publish" contains ":"; ${literal}; write "posts/publish" instead`)
    endpointRefuses('/api/:id/a}b/c{', 'the path has an unbalanced "}"')
    // A wildcard is exactly "*"; empty segments and a trailing slash are allowed
    for (const path of ['/api/:id//a', '/api/:id/', '/files/*', '/files/*/a', '/api/:id/*']) {
      expect(() => get(path), path).not.toThrow()
    }
    // Ordinary literal characters stay accepted
    for (const path of [
      '/api/:id/a.b',
      '/api/:id/a-b_c~',
      '/api/:id/a%20b',
      '/api/:id/@me',
      '/api/:id/a!b,c;d=e&f',
      "/api/:id/a'b",
      '/api/:id/café',
      '/api/:id/v1.0',
    ]) {
      expect(() => get(path), path).not.toThrow()
    }
  })

  it('checks optional param forms without refusing the ? of a param', () => {
    for (const path of [
      '/x/:id?',
      '/x/:first?/fixed/:last?',
      '/x/:id{[0-9]+}?',
      '/mixed/:first?/:post/:last?',
    ]) {
      expect(() => get(path), path).not.toThrow()
    }
    endpointRefuses(
      '/api/c/:p{a|admin}?/y',
      'the segment ":p{a|admin}?" is not a complete param; write ":name" or ":name{regex}" (a trailing "?" is optional only when the path ends with "?")',
    )
    endpointRefuses(
      '/api/c/:p{[0-9]+}?/y',
      'the segment ":p{[0-9]+}?" is not a complete param; write ":name" or ":name{regex}" (a trailing "?" is optional only when the path ends with "?")',
    )
    endpointRefuses(
      '/x/:p{[^/]+}?',
      'param "p": the regex "[^/]+" contains "/", which a param regex must not contain when the path ends with "?"; drop the "?" at the end of the path, or write a regex without "/"',
    )
    endpointRefuses(
      '/x/:p{a/b}?',
      'param "p": the regex "a/b" contains "/", which a param regex must not contain when the path ends with "?"; drop the "?" at the end of the path, or write a regex without "/"',
    )
    // A path not ending in "?" keeps a plain :name? name and accepts a regex with "/"
    expect(() => get('/x/:p{a/b}')).not.toThrow()
  })

  it('refuses a segment that starts with ":" and is not a complete param in a dynamic path', () => {
    for (const path of [
      '/api/c/:ext{x}|admin',
      '/api/c/:{x}|admin',
      '/api/c/:x{a}(?:)|.',
      '/api/c/:{(}.',
      '/api/c/:',
      '/x/:p{a}?/y',
    ]) {
      expect(() => get(path), path).toThrow(/the segment ":[^"]*" is not a complete param/)
    }
    for (const path of ['/api/:id', '/api/:id{[0-9]+}', '/api/:id?', '/api/:id/a']) {
      expect(() => get(path), path).not.toThrow()
    }
  })

  it('refuses an unbalanced brace anywhere in a path with a param or wildcard', () => {
    for (const [path, token] of [
      ['/api/c/:p{)/{}', '{'],
      ['/api/:id/a}b', '}'],
      ['/api/:id/a{b', '{'],
      ['/api/:id/{', '{'],
      ['/x/:p{a}b}', '}'],
      ['/x/:p{a{2}', '{'],
      ['/x/:p{a}}', '}'],
      ['/:a}b', '}'],
      ['/files/{/*', '{'],
    ] as const) {
      endpointRefuses(path, `the path has an unbalanced ${JSON.stringify(token)}`)
    }
    // Balanced inner braces are then checked by the regex rule, not as unbalanced
    for (const path of ['/x/:p{a{b}}', '/x/:p{[{}]}']) {
      expect(() => get(path), path).toThrow(/has a brace .* that is not a quantifier/)
    }
    for (const path of ['/x/:p{[0-9]{2,4}}', '/x/:p{a{2}}', '/x/:p{a/b{2}}']) {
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
      `[@laratype/contract] defineApi: "users": route ${JSON.stringify(base)}: param "base": the regex ${JSON.stringify(basePattern)} contains "$"; a param regex always matches the whole segment, so "$" is not needed, and neither is "^"; write "\\x24" for a literal dollar`,
    )
    const literal =
      'a literal segment of a checked route path must not contain "\\", "^", "$", "+", "(", ")", "[", "]", "{", "}", "|", "?", "*", or "#" or "@" followed by a digit, or ":" when the path has a param or a wildcard'
    for (const [path, segment, token] of [
      ['/api/a|b/:id', 'a|b', '|'],
      ['/api/:id/posts:publish', 'posts:publish', ':'],
      ['/u/:id{[0-9]+}//(draft/:z?', '(draft', '('],
      ['/:id{[0-9]+}/a**', 'a**', '*'],
    ] as const) {
      expect(entry(path)).toThrow(
        `[@laratype/contract] defineApi: "users": route ${JSON.stringify(path)}: the segment ${JSON.stringify(segment)} contains ${JSON.stringify(token)}; ${literal}${token === ':' ? '; write "posts/publish" instead' : ''}`,
      )
    }
    // A path without a param, wildcard or colon-ending "?" is not checked
    expect(entry('/api/a|b')).not.toThrow()
    expect(entry('/api/a}b')).not.toThrow()
    expect(entry('/api/a:b')).not.toThrow()
    expect(entry('/api/a:b?')).toThrow(`[@laratype/contract] defineApi: "users": route "/api/a:b?": the segment "a:b?" contains "?"; ${literal}`)
    expect(entry('/x/:a}b')).toThrow('[@laratype/contract] defineApi: "users": route "/x/:a}b": the path has an unbalanced "}"')
  })

  it('re-checks a forged endpoint path on the walk', () => {
    const bad = String.raw`/api/p/:a{[\.$'*$]}`
    const pattern = String.raw`[\.$'*$]`
    const forged = new Endpoint({ method: 'get', path: bad, status: 204, throws: [] })
    const contract = defineContract()({ show: forged as never })
    const detail = `route ${JSON.stringify(bad)}: param "a": the regex ${JSON.stringify(pattern)} contains "$"; a param regex always matches the whole segment, so "$" is not needed, and neither is "^"; write "\\x24" for a literal dollar`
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

  it('finds the end of a leading lookaround group in one pass over deep nesting', () => {
    const depth = 3_000
    const pattern = `(?=${'('.repeat(depth)}a${')'.repeat(depth)})`
    const started = performance.now()
    expect(() => get(`/x/:p{${pattern}}`)).toThrow('whose closing ")" ends the pattern')
    expect(performance.now() - started).toBeLessThan(1000)
  })

  it('scans a long path once and still checks its param', () => {
    const long = `/${'a'.repeat(20_000)}/:id{[0-9]+}`
    expect(() => get(long)).not.toThrow()
    const bad = `/${'a|'.repeat(5_000)}/:id`
    expect(() => get(bad)).toThrow(/the segment .* contains "\|"/)
  })

  it('handles unicode, a lone surrogate, prototype-like names and long regex text', () => {
    for (const path of ['/x/:p{[\u00e9]+}', `/x/:p{${'\uD800'}}`, '/x/:toString{[0-9]+}', '/x/:valueOf{[a-z]+}']) {
      expect(() => get(path), path).not.toThrow()
    }
    const longRegex = `[a-z]{1,2}|${'a|'.repeat(5_000)}b`
    expect(() => get(`/x/:p{${longRegex}}`)).not.toThrow()
  })
})
