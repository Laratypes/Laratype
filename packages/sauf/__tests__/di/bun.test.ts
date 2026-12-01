import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { DI_PLUGIN_NAME, DI_RUNTIME_ID, laratypeDiBun, type DiBunPlugin, type DiBunPluginBuilder } from '../../src/di';
import { assertDiPlugin } from '../../../../scripts/di-build.js';

/**
 * T4 #116: `laratype:di` as a Bun plugin, enabled in `bun.build.js`, so framework classes resolved by the
 * container work from `dist/`.
 */
const appDir = fileURLToPath(new URL('./plugin-app', import.meta.url));
const mainFile = join(appDir, 'main.ts');
const greetingFile = join(appDir, 'greeting.ts');
const httpDir = fileURLToPath(new URL('../../../http', import.meta.url));

type OnLoad = Parameters<DiBunPluginBuilder['onLoad']>[1];

const setup = (plugin: DiBunPlugin) => {
  let filter: RegExp | undefined;
  let onLoad: OnLoad | undefined;
  plugin.setup({
    onLoad(options, callback) {
      filter = options.filter;
      onLoad = callback;
    },
  });
  return { filter: filter!, onLoad: onLoad! };
};

describe('laratype:di Bun plugin hooks', () => {
  const { filter, onLoad } = setup(laratypeDiBun());

  it('has the plugin name', () => {
    expect(laratypeDiBun().name).toBe(DI_PLUGIN_NAME);
  });

  it.each(['main.ts', 'main.tsx', 'main.mts', 'main.cts'])('loads %s', (file) => {
    expect(filter.test(join(appDir, file))).toBe(true);
  });

  it.each(['main.js', 'main.json'])('does not load %s', (file) => {
    expect(filter.test(join(appDir, file))).toBe(false);
  });

  it('transforms the file, with the helper imported from @laratype/core', async () => {
    const result = await onLoad({ path: mainFile });
    expect(result?.loader).toBe('ts');
    expect(result?.contents).toContain(`import { __laratype_deps } from ${JSON.stringify(DI_RUNTIME_ID)};`);
    expect(result?.contents).toContain('__laratype_deps(GreetingController, [() => GreetingService], { params: ["greeting"] });');
  });

  it('returns the source unchanged when there is nothing to emit', async () => {
    expect(await onLoad({ path: greetingFile })).toEqual({ contents: readFileSync(greetingFile, 'utf8'), loader: 'ts' });
  });

  it('passes the transform options through', async () => {
    const { onLoad } = setup(laratypeDiBun({ helperId: 'virtual:custom' }));
    expect((await onLoad({ path: mainFile }))?.contents).toContain('from "virtual:custom";');
  });

  it('keeps the @laratype/core default for an undefined helperId', async () => {
    const { onLoad } = setup(laratypeDiBun({ helperId: undefined }));
    expect((await onLoad({ path: mainFile }))?.contents).toContain(`from ${JSON.stringify(DI_RUNTIME_ID)};`);
  });

  it.each([
    ['node_modules', join(appDir, 'node_modules/pkg/index.ts')],
    ['declaration files', join(appDir, 'main.d.ts')],
  ])('skips %s', async (_, path) => {
    expect(await onLoad({ path })).toBeUndefined();
  });

  it('skips files `include` rejects, with the path normalized to forward slashes', async () => {
    const seen: string[] = [];
    const { onLoad } = setup(laratypeDiBun({ include: (file) => (seen.push(file), false) }));
    expect(await onLoad({ path: mainFile })).toBeUndefined();
    expect(seen).toEqual([mainFile.replace(/\\/g, '/')]);
  });
});

/** Runs `code` in a plain Node process from `packages/http`, which resolves `@laratype/*` to the built `dist/`. */
const runNode = (args: string[], code: string) =>
  execFileSync('node', [...args, '-e', code], { cwd: httpDir, encoding: 'utf8' }).trim();

// `bun run build` first (CI does). `Request` (@laratype/http) takes `HonoRequest` in its constructor: without the
// metadata the Bun plugin emits, `make(Request)` throws `Cannot autowire Request`.
const resolveRequest = (load: string) => `
  ${load}
  const container = new Container({ deps: depsRegistry });
  container.instance(HonoRequest, new HonoRequest(new globalThis.Request("http://laratype.test/users?page=2")));
  const request = container.make(Request);
  console.log(JSON.stringify({
    instance: request instanceof Request,
    page: request.query("page"),
    ownDeps: hasOwnDeps(Request),
    params: getDeps(Request).entry.meta.params,
    from: SOURCE,
  }));
`;

// A cold `node` start takes seconds on Windows, and these two spawn one each: more than the 5s default.
describe('framework classes resolved by the container from dist/', () => {
  it.each([
    ['ESM', ['--input-type=module'], `
      import { Container, depsRegistry, getDeps, hasOwnDeps } from "@laratype/core";
      import { Request } from "@laratype/http";
      import { HonoRequest } from "hono/request";
      const SOURCE = import.meta.resolve("@laratype/http");
    `],
    ['CJS', [], `
      const { Container, depsRegistry, getDeps, hasOwnDeps } = require("@laratype/core");
      const { Request } = require("@laratype/http");
      const { HonoRequest } = require("hono/request");
      const SOURCE = require.resolve("@laratype/http");
    `],
  ])('%s: autowires @laratype/http Request with its HonoRequest dep', (_, args, load) => {
    const result = JSON.parse(runNode(args, resolveRequest(load)));
    expect(result).toMatchObject({ instance: true, page: '2', ownDeps: true, params: ['requestCtx'] });
    expect(result.from.replace(/\\/g, '/')).toMatch(/\/packages\/http\/dist\/index\.(esm\.js|cjs)$/);
  }, 30_000);
});

// A framework base class carries its own entry in `dist/` too: `@laratype/http`'s `Controller` is registered with `[]`.
// An app subclass with its own constructor and no metadata (`sauf build` runs no transform yet, B2 #126) must fail
// closed rather than be built with the base class's arguments. The result also pins the base entry, so the test cannot
// pass just because a missing entry throws the same error.
const refuseUnregisteredSubclass = (load: string) => `
  ${load}
  class UserController extends Controller {
    constructor(users) {
      super();
      this.users = users;
    }
  }
  const container = new Container({ deps: depsRegistry });
  try {
    container.make(UserController);
    console.log(JSON.stringify({ threw: false }));
  } catch (error) {
    console.log(JSON.stringify({
      threw: true,
      name: error.name,
      message: error.message.split(" Fix:")[0],
      baseOwnDeps: hasOwnDeps(Controller),
      baseSlots: getDeps(Controller).entry.slots.length,
    }));
  }
`;

describe('an untransformed subclass fails closed from dist/', () => {
  it.each([
    ['ESM', ['--input-type=module'], `
      import { Container, depsRegistry, getDeps, hasOwnDeps } from "@laratype/core";
      import { Controller } from "@laratype/http";
    `],
    ['CJS', [], `
      const { Container, depsRegistry, getDeps, hasOwnDeps } = require("@laratype/core");
      const { Controller } = require("@laratype/http");
    `],
  ])('%s: refuses to autowire a subclass of @laratype/http Controller with no metadata', (_, args, load) => {
    const result = JSON.parse(runNode(args, refuseUnregisteredSubclass(load)));
    expect(result).toEqual({
      threw: true,
      name: 'DiError',
      message: 'Cannot autowire UserController: its constructor takes 1 param(s) but no dependency metadata was found.',
      baseOwnDeps: true,
      baseSlots: 0,
    });
  }, 30_000);
});

// `bun.build.js` enables the plugin for every package that lists `@laratype/core` in `dependencies`, on its own
// `src/` only: `http`, `support`, `auth`, `log` and `laratype`. The minified dists keep the helper name: an import
// in ESM, a member call on the `require` in CJS. `laratype` is enabled too, but its sources have no own
// constructor yet, so its dist carries no call to assert.
const packagesDir = fileURLToPath(new URL('../../../', import.meta.url));
const dist = (pkg: string, file: string) => readFileSync(join(packagesDir, pkg, 'dist', file), 'utf8');
const esmHelperImport = /import\s*\{\s*__laratype_deps\b/;
const cjsHelperCall = /\.__laratype_deps\(/;

const distCases: Array<[pkg: string, file: string, metadata: RegExp]> = [
  ['http', 'esm.js', esmHelperImport],
  ['http', 'cjs', cjsHelperCall],
  ['support', 'esm.js', esmHelperImport],
  ['support', 'cjs', cjsHelperCall],
  ['auth', 'esm.js', esmHelperImport],
  ['auth', 'cjs', cjsHelperCall],
  ['log', 'esm.js', esmHelperImport],
  ['log', 'cjs', cjsHelperCall],
];

describe('bun.build.js enables the plugin per package', () => {
  it.each(distCases)('%s dist/index.%s carries the emitted metadata', (pkg, file, metadata) => {
    expect(dist(pkg, `index.${file}`)).toMatch(metadata);
  });

  it('skips @laratype/core, which defines the helper', () => {
    expect(dist('core', 'index.esm.js')).not.toMatch(esmHelperImport);
    expect(dist('core', 'index.cjs')).not.toMatch(cjsHelperCall);
  });
});

/**
 * #328: fixture packages built in Bun with the real plugin and the same `bun.build.js` wiring (`scripts/di-build.js`),
 * by `build-fixtures/run-build.mjs`. Not under `fixtures/`: that directory is the transform runner's, which transforms
 * and snapshots every case in it.
 */
const buildFixtures = fileURLToPath(new URL('./build-fixtures', import.meta.url));
const rootDir = fileURLToPath(new URL('../../../../', import.meta.url));
const outdirs: string[] = [];

const runBuild = (fixture: string, mode?: 'plain') => {
  const outdir = mkdtempSync(join(tmpdir(), `laratype-di-${fixture}-`));
  outdirs.push(outdir);
  const args = [join(buildFixtures, 'run-build.mjs'), join(buildFixtures, fixture), outdir];
  if (mode) args.push(mode);
  const stdout = execFileSync('bun', args, { cwd: rootDir, encoding: 'utf8' });
  return { outdir, ...JSON.parse(stdout.trim().split('\n').at(-1)!) };
};

afterAll(() => {
  for (const outdir of outdirs) rmSync(outdir, { recursive: true, force: true });
});

describe('an optional peer stays out of the dist (#328)', () => {
  // The fixture's `Strategy` is a value import used only as a type, from a peer its consumer may not install.
  it('does not import the peer: the slot is unresolved instead of `() => Strategy`', () => {
    const { dist } = runBuild('optional-peer');
    expect(dist['index.esm.js']).toMatch(esmHelperImport);
    expect(dist['index.esm.js']).toMatch(/unresolved:\s*"Strategy"/);
    expect(dist['index.esm.js']).not.toContain('@fixture/strategy');
  }, 30_000);

  // Control: without the optional-peer list the same source imports it, the failure mode #328 fixes.
  it('imports the peer when the plugin gets no optional-peer list (pre-#328)', () => {
    const { dist } = runBuild('optional-peer', 'plain');
    expect(dist['index.esm.js']).toContain('@fixture/strategy');
  }, 30_000);
});

describe('a package that imports @laratype/core without the plugin fails the build (#328)', () => {
  it('names the package and the source file, from the Bun metafile', () => {
    const { metafile, outdir } = runBuild('core-import');
    expect(() => assertDiPlugin('@fixture/core-import', metafile, outdir))
      .toThrow(/@fixture\/core-import imports @laratype\/core in .*build-fixtures\/core-import\/src\/index\.ts, but the laratype:di plugin is not enabled for it\./);
  }, 30_000);

  it('accepts a type-only import: TypeScript erases it before the metafile is written', () => {
    const { metafile, outdir } = runBuild('core-type-only');
    expect(() => assertDiPlugin('@fixture/core-type-only', metafile, outdir)).not.toThrow();
  }, 30_000);
});
