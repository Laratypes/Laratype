import { describe, expect, it } from 'vitest';
import { routePathIssue } from '@laratype/contract';
import { ScanError, emitApiIndex, emitTypesFile, isTreeFile, scanFiles, scopeWarnings } from '../../src/typegen';

// Scan rules of the contract folder tree (docs/v1/contract.md › Contract folder tree): names and paths only.

const names = (files: string[], base = '/api') => scanFiles(files, base).contracts.map((c) => [c.name, c.path, c.file]);

describe('scanFiles', () => {
  it('maps files to tree names and full paths', () => {
    expect(names(['users.ts', 'users/[user]/posts.ts', 'v1/health/index.ts'])).toEqual([
      ['users', '/api/users', 'users.ts'],
      ['users.posts', '/api/users/:user/posts', 'users/[user]/posts.ts'],
      ['v1.health', '/api/v1/health', 'v1/health/index.ts'],
    ]);
  });

  it('treats users.ts and users/index.ts as the same contract', () => {
    expect(names(['users/index.ts'])).toEqual([['users', '/api/users', 'users/index.ts']]);
    expect(() => scanFiles(['users.ts', 'users/index.ts'], '/api')).toThrow(
      '"users.ts" and "users/index.ts" are the same contract ("/api/users"): keep one',
    );
  });

  it('drops [x] folders from names but keeps them in paths', () => {
    expect(names(['teams/[team]/members/[member]/roles.ts'])).toEqual([
      ['teams.members.roles', '/api/teams/:team/members/:member/roles', 'teams/[team]/members/[member]/roles.ts'],
    ]);
    expect(names(['users/[user]/index.ts'])).toEqual([['users', '/api/users/:user', 'users/[user]/index.ts']]);
  });

  it('rejects two contracts with the same name', () => {
    expect(() => scanFiles(['users/posts.ts', 'users/[user]/posts.ts'], '/api')).toThrow(ScanError);
    expect(() => scanFiles(['users/posts.ts', 'users/[user]/posts.ts'], '/api')).toThrow(
      '"users/[user]/posts.ts" and "users/posts.ts" have the same name "users.posts" ([x] folders are dropped from names)',
    );
    expect(() => scanFiles(['users.ts', 'users/[user]/index.ts'], '/api')).toThrow(/have the same name "users"/);
  });

  it('collects _scope.ts chains, outer to inner, for contracts and folders', () => {
    const tree = scanFiles(['_scope.ts', 'users.ts', 'users/[user]/_scope.ts', 'users/[user]/posts.ts', 'users/[user]/likes/index.ts'], '/api');
    expect(tree.contracts.map((c) => [c.name, c.scopes])).toEqual([
      ['users', ['_scope.ts']],
      ['users.likes', ['_scope.ts', 'users/[user]/_scope.ts']],
      ['users.posts', ['_scope.ts', 'users/[user]/_scope.ts']],
    ]);
    expect(tree.folders).toEqual([
      { dir: '', path: '/api', scope: '_scope.ts', outerScopes: [] },
      { dir: 'users/[user]', path: '/api/users/:user', scope: 'users/[user]/_scope.ts', outerScopes: ['_scope.ts'] },
      { dir: 'users/[user]/likes', path: '/api/users/:user/likes', scope: undefined, outerScopes: ['_scope.ts', 'users/[user]/_scope.ts'] },
    ]);
  });

  it('keeps a folder that holds only a scope', () => {
    const tree = scanFiles(['admin/_scope.ts', 'admin/reports/index.ts'], '/api');
    expect(tree.folders.map((f) => f.dir)).toEqual(['admin', 'admin/reports']);
    expect(tree.contracts[0]!.scopes).toEqual(['admin/_scope.ts']);
  });

  it('reads _scope.ts as a scope but skips other _ and $ names, declarations and tests', () => {
    expect(isTreeFile('_scope.ts')).toBe(true);
    expect(isTreeFile('users/[user]/_scope.ts')).toBe(true);
    for (const file of ['_errors.ts', '$types.d.ts', 'users.d.ts', 'users.test.ts', 'users.spec.ts', '_shared/users.ts', '$x/users.ts', 'README.md', 'users.js']) {
      expect(isTreeFile(file), file).toBe(false);
    }
    const tree = scanFiles(['_scope.ts', '_errors.ts', '$types.d.ts', 'users.ts', 'users.test.ts', '_shared/helpers.ts'], '/api');
    expect(tree.contracts.map((c) => c.file)).toEqual(['users.ts']);
    expect(tree.folders[0]!.scope).toBe('_scope.ts');
  });

  it('rejects the root index.ts, which has no name', () => {
    expect(() => scanFiles(['index.ts'], '/api')).toThrow('"index.ts": a contract needs a name; put it in a named folder (the root index.ts has none)');
    expect(() => scanFiles(['[id]/index.ts'], '/api')).toThrow(/a contract needs a name/);
  });

  it.each([['[[user]]'], ['[user?]']])('rejects the optional param folder %s, naming the trailing :user? fix', (folder) => {
    expect(() => scanFiles([`users/${folder}/posts.ts`], '/api')).toThrow(
      `"users/${folder}": "${folder}" is not a valid param folder: an optional param folder is not supported, because a folder applies to every route under it, and any segment after the param puts it mid-path, where Hono does not expand an optional param. ` +
        'Fix: use [user] for a required param, or put a trailing :user? in the endpoint path',
    );
  });

  it('rejects the rest param folder [...rest]', () => {
    expect(() => scanFiles(['users/[...rest]/posts.ts'], '/api')).toThrow(
      '"users/[...rest]": "[...rest]" is not a valid param folder: a rest param folder is not supported. ' +
        'Fix: use [rest] for a required param, or a * wildcard in the endpoint path (a wildcard adds no param)',
    );
  });

  it.each([['[]'], ['[1x]'], ['[[1x]]'], ['[[]]']])('rejects the malformed param folder %s with the generic message', (folder) => {
    expect(() => scanFiles([`users/${folder}/posts.ts`], '/api')).toThrow(
      `"users/${folder}": "${folder}" is not a valid param folder: use [name]`,
    );
  });

  it('rejects names that would break tree names or URLs', () => {
    expect(() => scanFiles(['users.admin.ts'], '/api')).toThrow(/file name "users.admin" may only use letters, digits/);
    expect(() => scanFiles(['my users/list.ts'], '/api')).toThrow(/folder name "my users" may only use letters, digits/);
  });

  it('quotes every name it echoes, so a quote, a control character or a lone surrogate never reaches the terminal raw', () => {
    const messageOf = (files: string[], base = '/api') => {
      try {
        scanFiles(files, base);
        return '';
      } catch (error) {
        return (error as Error).message;
      }
    };

    const control = messageOf(['bad\u0001name.ts']);
    expect(control).toContain('"bad\\u0001name.ts": file name "bad\\u0001name"');
    expect(control).not.toContain('\u0001');

    const ansi = messageOf(['\u001b[31musers\u001b[0m/list.ts']);
    expect(ansi).toContain('folder name "\\u001b[31musers\\u001b[0m"');
    expect(ansi).not.toContain('\u001b');

    const quote = messageOf(['users/[a"b]/posts.ts']);
    expect(quote).toContain('"users/[a\\"b]": "[a\\"b]" is not a valid param folder: use [name]');
    expect(quote).not.toContain('\n');

    const folderControl = messageOf(['users/[a\u0001b]/posts.ts']);
    expect(folderControl).toContain('"[a\\u0001b]"');
    expect(folderControl).not.toContain('\u0001');

    // DEL, the C1 controls and the bidi controls are escaped like the C0 controls
    const hidden = ['\u007f', '\u0080', '\u0085', '\u009f', '\u061c', '\u200e', '\u200f', '\u202a', '\u202e', '\u2066', '\u2069'];
    for (const char of hidden) {
      const code = char.charCodeAt(0).toString(16).padStart(4, '0');
      const paramFolder = messageOf([`users/[a${char}b]/posts.ts`]);
      expect(paramFolder, code).toContain(`"users/[a\\u${code}b]": "[a\\u${code}b]" is not a valid param folder`);
      expect(paramFolder, code).not.toContain(char);
      const namedFolder = messageOf([`a${char}b/posts.ts`]);
      expect(namedFolder, code).toContain(`"a\\u${code}b": folder name "a\\u${code}b"`);
      expect(namedFolder, code).not.toContain(char);
    }

    // JSON.stringify escapes a lone surrogate as \ud800, so it never reaches the terminal raw
    const loneSurrogate = messageOf(['users/[a\uD800b]/posts.ts']);
    expect(loneSurrogate).toContain('"[a\\ud800b]"');
    expect(loneSurrogate).not.toContain('\uD800');

    const base = messageOf(['users.ts'], 'api\u001b[31m');
    expect(base).toContain('base "api\\u001b[31m"');
    expect(base).not.toContain('\u001b');
  });

  it('accepts an empty base and normalizes Windows separators', () => {
    expect(names(['users\\[user]\\posts.ts'], '')).toEqual([['users.posts', '/users/:user/posts', 'users/[user]/posts.ts']]);
    expect(() => scanFiles(['users.ts'], 'api')).toThrow(/base "api" must be/);
    expect(() => scanFiles(['users.ts'], '/api/')).toThrow(/base "\/api\/" must be/);
  });

  it('reports a base of any wrong type as a ScanError, never a TypeError from quoting it', () => {
    const nonEnumerable = Object.defineProperty({}, 'hidden', { enumerable: false, value: 1 });
    const values: unknown[] = [
      undefined, null, 0, 1, NaN, Infinity, -Infinity, {}, [], { length: 1e9 },
      JSON.parse('{"__proto__": 1}'), nonEnumerable, Object.assign(Object.create(null), { length: 1 }), Symbol('x'),
      () => {}, 'x'.repeat(10_000),
    ];
    for (const [index, base] of values.entries()) {
      let error: unknown;
      try {
        scanFiles(['users.ts'], base as never);
      } catch (caught) {
        error = caught;
      }
      expect(error, `value #${index}`).toBeInstanceOf(ScanError);
      expect((error as Error).message).toMatch(/^base .* must be/);
    }
  });

  it('sorts the output, whatever the input order', () => {
    expect(names(['z.ts', 'a/b.ts', 'a.ts']).map(([n]) => n)).toEqual(['a', 'a.b', 'z']);
  });
});

describe('emit', () => {
  const tree = scanFiles(['_scope.ts', 'users.ts', 'users/[user]/_scope.ts', 'users/[user]/posts.ts'], '/api');
  const options = { root: 'app/api', outDir: '.laratype' };

  it('writes Prefix and ScopePrefix per folder, with overlay-relative scope imports', () => {
    const file = emitTypesFile(tree.folders[1]!, options);
    expect(file.path).toBe('.laratype/types/app/api/users/[user]/$types.d.ts');
    expect(file.content).toContain(
      "export type Prefix = ContractPrefix<'/api/users/:user', [typeof import('../../_scope').default, typeof import('./_scope').default]>",
    );
    expect(file.content).toContain("export type ScopePrefix = ContractPrefix<'/api/users/:user', [typeof import('../../_scope').default]>");
  });

  it('writes index.gen.ts with one defineApi entry per contract', () => {
    const file = emitApiIndex(tree, options);
    expect(file.path).toBe('.laratype/api/index.gen.ts');
    expect(file.content).toContain("import s1 from '../../app/api/users/[user]/_scope'");
    expect(file.content).toContain("  'users.posts': { contract: c1, path: '/api/users/:user/posts', scopes: [{ scope: s0, dir: '' }, { scope: s1, dir: 'users/[user]' }] },");
    expect(file.content).toContain('export type AppApi = typeof appApi');
    expect(emitApiIndex(scanFiles([], '/api'), options).content).toContain('export const appApi = defineApi({})');
  });
});

describe('scopeWarnings', () => {
  const warning = (file: string) => `"${file}": this scope file has no contract below it and is not part of the generated tree`;

  it('names every scope file without a contract in its folder or below it', () => {
    const files = ['_scope.ts', 'admin/_scope.ts', 'users/[user]/_scope.ts', 'users/[user]/likes/_scope.ts', 'users/index.ts'];
    expect(scopeWarnings(scanFiles(files, '/api'))).toEqual([
      warning('admin/_scope.ts'),
      warning('users/[user]/_scope.ts'),
      warning('users/[user]/likes/_scope.ts'),
    ]);
    expect(scopeWarnings(scanFiles(['_scope.ts'], '/api'))).toEqual([warning('_scope.ts')]);
  });

  it('is silent when every scope has a contract below it, however deep', () => {
    expect(scopeWarnings(scanFiles(['_scope.ts', 'admin/_scope.ts', 'admin/a/b.ts'], '/api'))).toEqual([]);
    expect(scopeWarnings(scanFiles([], '/api'))).toEqual([]);
  });
});

describe('reserved param folders', () => {
  const RULE = 'a param must not be named "__proto__", "constructor" or "prototype"';

  it('refuses a reserved name in every param folder form', () => {
    for (const name of ['__proto__', 'constructor', 'prototype']) {
      for (const folder of [`[${name}]`, `[[${name}]]`, `[${name}?]`, `[...${name}]`]) {
        expect(() => scanFiles([`users/${folder}/posts.ts`], '/api'), folder).toThrow(
          new ScanError(`"users/${folder}": "${folder}" is not a valid param folder: ${RULE}`),
        );
      }
    }
    // a folder that is not a param may have such a name
    expect(() => scanFiles(['constructor/prototype.ts'], '/api')).not.toThrow();
  });

  it('refuses the same names as the route path check of @laratype/contract', () => {
    for (const name of ['id', 'Constructor', 'toString', 'valueOf', 'hasOwnProperty', 'prototypes', ...Object.getOwnPropertyNames(Object.prototype), '__proto__', 'constructor', 'prototype']) {
      const refusedByContract = routePathIssue(`/:${name}`)?.includes(RULE) ?? false;
      let refusedByScan = false;
      try {
        scanFiles([`[${name}]/x.ts`], '/api');
      } catch {
        refusedByScan = true;
      }
      expect(refusedByScan, name).toBe(refusedByContract);
    }
  });
});
