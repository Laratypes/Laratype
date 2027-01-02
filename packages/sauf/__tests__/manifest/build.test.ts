import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Console } from '@laratype/console';
import { getAppPath, setAppManifest, type AppManifest } from '@laratype/support';
import LaratypeBuildCommand, { loadBuildTypeScript, warnOmitted, writeDistManifest } from '../../src/commands/build';
import { MANIFEST_FILE, useAppManifest } from '../../src/manifest';

/**
 * `sauf build`'s `dist/app.manifest.js` (B1 #125): each source points at the file TypeScript says tsc emitted for it
 * (`getOutputFileNames`), whatever the layout, and `appDir` records where `app/` went for the deprecated `getAppPath()`.
 */

let tmp: string;
const write = (dir: string, file: string, content = 'export default {};\n') => {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), content);
};

/** A project with `tsconfig.build.json` = `compilerOptions` + `extra`, compiled with tsc (the build's first step). */
const project = (name: string, compilerOptions: Record<string, unknown>, extra: Record<string, unknown> = {}, root = tmp, files: Record<string, string> = {}) => {
  const dir = join(root, name);
  write(dir, 'app/config/config.ts', 'export default { name: "demo" };\n');
  write(dir, 'app/config/providers.ts', 'export default [];\n');
  write(dir, 'app/src/models/User.ts', 'export default class User {};\n');
  write(dir, 'app/database/factories/UserFactory.ts', 'export default class UserFactory {};\n');
  write(dir, 'database/seeders/DatabaseSeeder.ts', 'export default class DatabaseSeeder { layout = "v1" };\n');
  for (const [file, content] of Object.entries(files)) write(dir, file, content);
  write(dir, 'tsconfig.build.json', JSON.stringify({
    compilerOptions: { target: 'ES2022', module: 'ES2022', moduleResolution: 'node', skipLibCheck: true, types: [], outDir: './dist', ...compilerOptions },
    include: ['app/**/*'],
    ...extra,
  }));
  const parsed = ts.getParsedCommandLineOfConfigFile(join(dir, 'tsconfig.build.json'), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} })!;
  const result = ts.createProgram(parsed.fileNames, parsed.options).emit();
  expect(result.emitSkipped).toBe(false);
  return dir;
};

const load = async (file: string) => (await import(/* @vite-ignore */ pathToFileURL(file).href)).default as AppManifest;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'laratype-build-'));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('writeDistManifest', () => {
  it('the 0.5 build on TypeScript 5 (include app/**, no rootDir: tsc roots at app/): dist/x.js, appDir ""', async () => {
    expect(Number(ts.versionMajorMinor.split('.')[0])).toBe(5);
    const dir = project('legacy', {});
    expect(existsSync(join(dir, 'dist/config/config.js'))).toBe(true);
    const { file, omitted } = writeDistManifest(ts, dir);
    const code = readFileSync(file, 'utf8');
    expect(code).toContain("path: 'app/config/config.ts', load: () => import('./config/config.js')");
    expect(code).toContain("  appDir: '',");
    expect(omitted).toEqual(['database/seeders/DatabaseSeeder.ts']);        // not in include
    const manifest = await load(file);
    expect((await manifest.configs[0]!.load()).default).toEqual({ name: 'demo' });
    expect(manifest.appDir).toBe('');
  });

  it('TypeScript 6 without rootDir roots at the config folder, not at app/: dist/app/x.js, appDir "app"', async () => {
    // Emitted as TypeScript 6 does (rootDir defaults to the config folder), then rootDir removed from the config
    const dir = project('ts6', { rootDir: '.' });
    const config = JSON.parse(readFileSync(join(dir, 'tsconfig.build.json'), 'utf8'));
    delete config.compilerOptions.rootDir;
    write(dir, 'tsconfig.build.json', JSON.stringify(config));
    write(dir, 'dist/config/config.js', 'export default { name: "stale" };\n');   // the 5.x layout: never picked
    const { file, appDir } = writeDistManifest({ ...ts, versionMajorMinor: '6.0' } as unknown as typeof ts, dir);
    expect(appDir).toBe('app');
    expect(readFileSync(file, 'utf8')).toContain("path: 'app/config/config.ts', load: () => import('./app/config/config.js')");
    expect((await (await load(file)).configs[0]!.load()).default).toEqual({ name: 'demo' });
  });

  it('TypeScript 6 with an explicit rootDir keeps it: "rootDir": "app" is dist/x.js, appDir ""', async () => {
    const dir = project('ts6-rootdir', { rootDir: 'app' });
    const { file, appDir } = writeDistManifest({ ...ts, versionMajorMinor: '6.0' } as unknown as typeof ts, dir);
    expect(appDir).toBe('');
    expect(readFileSync(file, 'utf8')).toContain("load: () => import('./config/config.js')");
  });

  it('"rootDir": "." with database/** included: dist/app/x.js and dist/database/x.js, appDir "app"', async () => {
    const dir = project('tree', { rootDir: '.' }, { include: ['app/**/*', 'database/**/*'] });
    const { file, omitted } = writeDistManifest(ts, dir);
    const manifest = await load(file);
    expect(omitted).toEqual([]);
    expect(manifest.appDir).toBe('app');
    expect(readFileSync(file, 'utf8')).toContain("load: () => import('./database/seeders/DatabaseSeeder.js')");
    expect(new ((await manifest.seeders[0]!.load()).default)()).toMatchObject({ layout: 'v1' });
  });

  it('appDir comes from the config, not from the entries: "rootDir": "." with every app/** file excluded is still "app"', async () => {
    const dir = project('no-app', { rootDir: '.' }, { include: ['app/**/*', 'database/**/*'], exclude: ['app/**/*'] });
    const { file, omitted, appDir } = writeDistManifest(ts, dir);
    expect(appDir).toBe('app');
    expect(omitted).toContain('app/config/config.ts');
    expect((await load(file)).appDir).toBe('app');
  });

  it('an outDir other than dist: the manifest (next to the bundles in dist/) points into it', async () => {
    const dir = project('outdir', { rootDir: '.', outDir: './build' });
    mkdirSync(join(dir, 'dist'));
    const { file } = writeDistManifest(ts, dir);
    const manifest = await load(file);
    expect(readFileSync(file, 'utf8')).toContain("load: () => import('../build/app/config/config.js')");
    expect(manifest.appDir).toBe('../build/app');
    expect((await manifest.configs[0]!.load()).default).toEqual({ name: 'demo' });
  });

  it('a source excluded from the program is left out and reported, not an error', async () => {
    const dir = project('excluded', {}, { exclude: ['app/database/factories'] });
    const { file, omitted } = writeDistManifest(ts, dir);
    expect(omitted).toEqual(['database/seeders/DatabaseSeeder.ts', 'app/database/factories/UserFactory.ts']);
    expect((await load(file)).factories).toEqual([]);
  });

  it('a lang file inside the build program ships in the manifest', async () => {
    const dir = project('lang-inside', {}, { include: ['app/**/*', 'database/**/*', 'lang/**/*'] }, tmp, {
      'lang/en/messages.ts': 'export default { greeting: "Hello {name}" };\n',
    });
    const { file, omitted } = writeDistManifest(ts, dir);
    expect(omitted).toEqual([]);
    const manifest = await load(file);
    expect(manifest.lang.map((entry) => entry.name)).toEqual(['en/messages']);
    expect((await manifest.lang[0]!.load()).default).toEqual({ greeting: 'Hello {name}' });
  });

  it('a source in the program whose output is missing is an error', () => {
    const dir = project('missing', {});
    unlinkSync(join(dir, 'dist/src/models/User.js'));
    expect(() => writeDistManifest(ts, dir)).toThrow('sauf build: tsc emitted no file for app/src/models/User.ts (dist/src/models/User.js): run tsc -b tsconfig.build.json first (its "include": ["app/**/*"])');
  });

  it('an include that matches nothing (a typo) is an error, not an empty manifest', () => {
    const dir = join(tmp, 'typo');
    write(dir, 'app/config/config.ts');
    write(dir, 'tsconfig.build.json', JSON.stringify({ compilerOptions: { outDir: './dist' }, include: ['apps/**/*'] }));
    mkdirSync(join(dir, 'dist'));
    expect(() => writeDistManifest(ts, dir)).toThrow(/^sauf build: tsconfig\.build\.json: No inputs were found in config file .*"apps\/\*\*\/\*"/);
    expect(existsSync(join(dir, 'dist', MANIFEST_FILE))).toBe(false);
  });

  it('a program of declaration files only is an error, naming the include', () => {
    const dir = join(tmp, 'declarations-only');
    write(dir, 'types/env.d.ts', 'declare const env: string;\n');
    write(dir, 'app/config/config.ts');
    write(dir, 'tsconfig.build.json', JSON.stringify({ compilerOptions: { outDir: './dist' }, include: ['types/**/*'] }));
    mkdirSync(join(dir, 'dist'));
    expect(() => writeDistManifest(ts, dir)).toThrow('sauf build: tsconfig.build.json has no source file to build (its "include": ["types/**/*"])');
  });

  it('the root is the one tsc uses: a source importing a file outside include (.laratype/) moves it up, whatever dist holds', async () => {
    const dir = join(tmp, 'outside-include');
    // Stale outputs of an earlier build rooted at app/: never picked
    write(dir, 'dist/config/config.js', 'export default { name: "stale" };\n');
    write(dir, 'dist/src/models/User.js', 'export default class User {};\n');
    write(dir, '.laratype/api.ts', 'export const api = "api";\n');
    write(dir, 'app/config/config.ts', 'import { api } from "../../.laratype/api";\nexport default { name: api };\n');
    write(dir, 'app/src/models/User.ts', 'export default class User {};\n');
    write(dir, 'tsconfig.build.json', JSON.stringify({
      compilerOptions: { target: 'ES2022', module: 'ES2022', moduleResolution: 'node', skipLibCheck: true, types: [], outDir: './dist' },
      include: ['app/**/*'],
    }));
    const parsed = ts.getParsedCommandLineOfConfigFile(join(dir, 'tsconfig.build.json'), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} })!;
    expect(ts.createProgram(parsed.fileNames, parsed.options).emit().emitSkipped).toBe(false);
    // tsc rooted at the project, not at app/ (the common folder of include)
    expect(existsSync(join(dir, 'dist/app/config/config.js'))).toBe(true);
    const { file, appDir } = writeDistManifest(ts, dir);
    expect(appDir).toBe('app');
    expect(readFileSync(file, 'utf8')).toContain("load: () => import('./app/config/config.js')");
    expect((await (await load(file)).configs[0]!.load()).default).toEqual({ name: 'api' });
  });

  it('without outDir: outDir is required, and nothing is written', () => {
    const dir = project('no-outdir', { outDir: undefined });
    expect(existsSync(join(dir, 'app/src/models/User.js'))).toBe(true);     // project() emitted next to the sources
    expect(existsSync(join(dir, 'dist'))).toBe(false);
    expect(() => writeDistManifest(ts, dir)).toThrow('sauf build: tsconfig.build.json: outDir is required');
    expect(existsSync(join(dir, 'dist'))).toBe(false);
  });

  it('an in-place outDir ("." with rootDir "."): tsc emits next to the sources, so the .js is skipped, not a duplicate', async () => {
    // An explicit exclude keeps tsc from excluding the outDir itself (which, as ".", is the whole project)
    const dir = project('in-place', { rootDir: '.', outDir: '.' }, { exclude: ['node_modules'] });
    expect(existsSync(join(dir, 'app/src/models/User.js'))).toBe(true);     // tsc emitted it next to its source
    const { file, appDir } = writeDistManifest(ts, dir);
    expect(appDir).toBe('../app');
    expect(readFileSync(file, 'utf8')).toContain("load: () => import('../app/config/config.js')");
    expect((await (await load(file)).configs[0]!.load()).default).toEqual({ name: 'demo' });
  });

  it('with a separate outDir, a .js next to its .ts may be stale output: one warning, the build continues', () => {
    const dir = project('stray-js', {}, {}, tmp, { 'app/src/models/User.js': 'module.exports = {};\n' });
    const warn = vi.spyOn(Console, 'warn').mockImplementation(() => {});
    try {
      const { file } = writeDistManifest(ts, dir);
      expect(warn).toHaveBeenCalledWith('[laratype:manifest] app/src/models/User.js may be a stale build output: check it before deleting it');
      expect(readFileSync(file, 'utf8')).toContain("path: 'app/src/models/User.ts'");
    } finally {
      warn.mockRestore();
    }
  });

  it('an option the loaded typescript does not know is a warning: the build continues', () => {
    const dir = project('unknown-option', { futureFlag: true });
    const warn = vi.spyOn(Console, 'warn').mockImplementation(() => {});
    try {
      const { file } = writeDistManifest(ts, dir);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("sauf build: tsconfig.build.json: Unknown compiler option 'futureFlag'"));
      expect(existsSync(file)).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  it('an ignoreDeprecations value the loaded typescript does not know (TS5103) is a warning: the build continues', () => {
    // A config a newer tsc wrote: its ignoreDeprecations value is not the one this typescript knows. The diagnostic is a
    // program option diagnostic, not a config parse error, and the build must still write the manifest.
    const dir = project('ts5103', { ignoreDeprecations: '6.0', importsNotUsedAsValues: 'remove' });
    const warn = vi.spyOn(Console, 'warn').mockImplementation(() => {});
    try {
      const { file } = writeDistManifest(ts, dir);
      expect(warn).toHaveBeenCalledWith("sauf build: tsconfig.build.json: Invalid value for '--ignoreDeprecations'.");
      expect(existsSync(file)).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('warnOmitted', () => {
  const langFixture = (name: string) =>
    project(name, {}, {}, tmp, {
      'lang/en/messages.ts': 'export default { greeting: "Hello {name}" };\n',
    });

  it('warns that a lang file outside the build program is not shipped', async () => {
    const { omitted } = writeDistManifest(ts, langFixture('lang-outside'));
    expect(omitted).toContain('lang/en/messages.ts');
    const warn = vi.spyOn(Console, 'warn').mockImplementation(() => {});
    try {
      warnOmitted(omitted);
      expect(warn).toHaveBeenCalledWith(
        'Lang files are not in the program of tsconfig.build.json, so dist/app.manifest.js leaves them out and production has no translations for them: lang/en/messages.ts (add "lang/**/*" to the build tsconfig\'s "include")',
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('keeps the generic warning for the other kinds left out of the program', async () => {
    const { omitted } = writeDistManifest(ts, langFixture('lang-outside-generic'));
    const warn = vi.spyOn(Console, 'warn').mockImplementation(() => {});
    try {
      warnOmitted(omitted);
      expect(warn).toHaveBeenCalledWith(
        'Not in the program of tsconfig.build.json, so left out of dist/app.manifest.js: database/seeders/DatabaseSeeder.ts (add their folder to "include" to ship them)',
      );
    } finally {
      warn.mockRestore();
    }
  });
});

describe('getAppPath (deprecated) in production', () => {
  const previous = { prod: globalThis.__APP_PROD__, cwd: process.cwd(), manifest: (globalThis as { __laratype_manifest?: AppManifest }).__laratype_manifest };
  const base = { configs: [], routes: [], commands: [], models: [], migrations: [], seeders: [], factories: [], modules: [], lang: [] } satisfies AppManifest;
  let dir: string;

  beforeAll(() => {
    dir = join(tmp, 'app-path');
    mkdirSync(join(dir, 'dist/app/database/seeders'), { recursive: true });
    mkdirSync(join(dir, 'dist/database/seeders'), { recursive: true });
  });

  afterEach(() => {
    globalThis.__APP_PROD__ = previous.prod;
    process.chdir(previous.cwd);
    if (previous.manifest) setAppManifest(previous.manifest);
    else delete (globalThis as { __laratype_manifest?: AppManifest }).__laratype_manifest;
  });

  it('resolves against the appDir sauf build recorded, globs and folders included; dist/<path> without one', () => {
    globalThis.__APP_PROD__ = true;
    process.chdir(dir);
    setAppManifest({ ...base, appDir: 'app' });
    expect(getAppPath('src/models/*', false)).toBe(join(dir, 'dist', 'app', 'src', 'models', '*'));
    // database/seeders exists in both layouts' places: the recorded one wins, no probing
    expect(getAppPath('database/seeders', false)).toBe(join(dir, 'dist', 'app', 'database', 'seeders'));
    expect(getAppPath('/config/config.ts', false)).toBe(join(dir, 'dist', 'app', 'config', 'config.js'));
    setAppManifest({ ...base, appDir: '' });
    expect(getAppPath('src/models/*', false)).toBe(join(dir, 'dist', 'src', 'models', '*'));
    delete (globalThis as { __laratype_manifest?: AppManifest }).__laratype_manifest;
    expect(getAppPath('/config/config.ts', false)).toBe(join(dir, 'dist', 'config', 'config.js'));
  });
});

describe('sauf build', () => {
  it('needs typescript: a clear error when it is missing', async () => {
    await expect(loadBuildTypeScript(() => Promise.reject(new Error("Cannot find package 'typescript'")))).rejects.toThrow(
      'sauf build needs typescript (install it as a devDependency)',
    );
    expect(await loadBuildTypeScript(async () => ({ default: ts }))).toBe(ts);
  });

  it('a missing dist/app.manifest.js in production says to run sauf build', async () => {
    const prod = globalThis.__APP_PROD__;
    globalThis.__APP_PROD__ = true;
    try {
      const notFound = Object.assign(new Error(`Cannot find module '/app/dist/${MANIFEST_FILE}' imported from /app/dist/index.js`), { code: 'ERR_MODULE_NOT_FOUND' });
      await expect(useAppManifest(() => Promise.reject(notFound))).rejects.toThrow(`dist/${MANIFEST_FILE} not found: run \`sauf build\``);
      // Another missing module, imported by the manifest: its own error
      const other = Object.assign(new Error("Cannot find module '/app/dist/app/config/config.js'"), { code: 'ERR_MODULE_NOT_FOUND' });
      await expect(useAppManifest(() => Promise.reject(other))).rejects.toBe(other);
    } finally {
      globalThis.__APP_PROD__ = prod;
    }
  });

  it('a failed manifest step leaves no stale app.manifest.js and copies no bundles', async () => {
    const cwd = process.cwd();
    // Inside the repo: the platform adapter (sauf/resources) resolves from the project
    const root = mkdtempSync(join(fileURLToPath(new URL('.', import.meta.url)), '.cli-build-'));
    const info = vi.spyOn(Console, 'info').mockImplementation(() => {});
    const start = vi.spyOn(Console, 'start').mockImplementation(() => {});
    try {
      const dir = project('app', {}, {}, root);
      write(dir, 'package.json', '{ "name": "build-fixture", "version": "0.0.0" }');
      write(dir, `dist/${MANIFEST_FILE}`, '// an old manifest\n');
      unlinkSync(join(dir, 'dist/src/models/User.js'));
      process.chdir(dir);
      const command = new LaratypeBuildCommand();
      command.opts = () => ({ platform: 'node' });
      await expect(command.handle()).rejects.toThrow('sauf build: tsc emitted no file for app/src/models/User.ts');
      expect(existsSync(join(dir, 'dist', MANIFEST_FILE))).toBe(false);
      expect(existsSync(join(dir, 'dist', 'index.js'))).toBe(false);
      expect(existsSync(join(dir, 'dist', 'cli.js'))).toBe(false);
    } finally {
      process.chdir(cwd);
      info.mockRestore();
      start.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('without outDir fails before writing the manifest or any entry file', async () => {
    const cwd = process.cwd();
    // Inside the repo: the platform adapter (sauf/resources) resolves from the project
    const root = mkdtempSync(join(fileURLToPath(new URL('.', import.meta.url)), '.cli-no-outdir-'));
    const info = vi.spyOn(Console, 'info').mockImplementation(() => {});
    const start = vi.spyOn(Console, 'start').mockImplementation(() => {});
    try {
      const dir = project('app', { outDir: undefined }, {}, root);
      write(dir, 'package.json', '{ "name": "build-no-outdir-fixture", "version": "0.0.0" }');
      process.chdir(dir);
      const command = new LaratypeBuildCommand();
      command.opts = () => ({ platform: 'node' });
      await expect(command.handle()).rejects.toThrow('outDir is required');
      expect(existsSync(join(dir, 'dist', MANIFEST_FILE))).toBe(false);
      expect(existsSync(join(dir, 'dist', 'index.js'))).toBe(false);
      expect(existsSync(join(dir, 'dist', 'cli.js'))).toBe(false);
    } finally {
      process.chdir(cwd);
      info.mockRestore();
      start.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('warns without failing when a lang file is outside the build program', async () => {
    const cwd = process.cwd();
    const root = mkdtempSync(join(fileURLToPath(new URL('.', import.meta.url)), '.cli-lang-'));
    const start = vi.spyOn(Console, 'start').mockImplementation(() => {});
    const info = vi.spyOn(Console, 'info').mockImplementation(() => {});
    const success = vi.spyOn(Console, 'success').mockImplementation(() => {});
    const warn = vi.spyOn(Console, 'warn').mockImplementation(() => {});
    try {
      const dir = project('app', {}, {}, root, {
        'lang/en/messages.ts': 'export default { greeting: "Hello {name}" };\n',
      });
      write(dir, 'package.json', '{ "name": "build-lang-fixture", "version": "0.0.0" }');
      process.chdir(dir);
      const command = new LaratypeBuildCommand();
      command.opts = () => ({ platform: 'node' });
      await expect(command.handle()).resolves.toBe(0);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('production has no translations for them: lang/en/messages.ts'));
      expect(readFileSync(join(dir, 'dist', MANIFEST_FILE), 'utf8')).toContain('  lang: [],');
    } finally {
      process.chdir(cwd);
      start.mockRestore();
      info.mockRestore();
      success.mockRestore();
      warn.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
