import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readBuildConfig } from '../../src/commands/build';
import { makeRoot, readDist, remove, runSaufBuild, runTsc, write, writeProject } from '../support/buildProject';

/** B34 #517: the module formats `sauf build` refuses, and `dist/app.manifest.js` written last. */
const fail = vi.hoisted(() => ({
  step: '' as '' | 'paths' | 'manifest',
  /** Whether the manifest existed when each step before it ran. */
  seen: [] as boolean[],
  manifest: '',
}));

vi.mock('tsc-alias', async (original) => {
  const actual = await original<typeof import('tsc-alias')>();
  return {
    ...actual,
    replaceTscAliasPaths: async (...args: Parameters<typeof actual.replaceTscAliasPaths>) => {
      if (fail.manifest) fail.seen.push(existsSync(fail.manifest));
      if (fail.step === 'paths') throw new Error('paths step failed');
      return actual.replaceTscAliasPaths(...args);
    },
  };
});

vi.mock('fs', async (original) => {
  const actual = await original<typeof import('fs')>();
  const cpSync: typeof actual.cpSync = (from, to, options) => {
    if (fail.manifest) fail.seen.push(actual.existsSync(fail.manifest));
    actual.cpSync(from, to, options);
  };
  // A write that stops halfway, as on a full disk
  const writeFileSync: typeof actual.writeFileSync = (file, data, options) => {
    if (fail.step !== 'manifest' || !String(file).endsWith('app.manifest.js')) return actual.writeFileSync(file, data, options);
    actual.writeFileSync(file, String(data).slice(0, 10));
    throw new Error('manifest write failed');
  };
  return { ...actual, default: { ...actual, cpSync, writeFileSync }, cpSync, writeFileSync };
});

const app = {
  'app/services/Svc.ts': 'export default class Svc {}\n',
  'app/services/Controller.ts':
    'import Svc from "./Svc";\nexport default class Controller {\n  constructor(readonly svc: Svc) {}\n}\n',
};

const build = async (dir: string) => {
  runTsc(dir);
  await runSaufBuild(dir);
  return readDist(dir);
};

const roots: string[] = [];
const project = (files: Record<string, string> = app, options: Record<string, unknown> = {}) => {
  const dir = makeRoot('di-safety');
  roots.push(dir);
  writeProject(dir, files, options);
  return dir;
};

afterEach(() => {
  Object.assign(fail, { step: '', seen: [], manifest: '' });
  for (const dir of roots.splice(0)) remove(dir);
});

describe('sauf build: module formats', () => {
  it.each([['AMD', 'AMD'], ['aMd', 'AMD'], ['umd', 'UMD'], ['System', 'System'], ['SYSTEM', 'System']])('refuses "module": "%s" before writing anything', async (module, name) => {
    const dir = project(app, { module });
    write(dir, 'dist/app.manifest.js', '// an old manifest\n');
    await expect(runSaufBuild(dir)).rejects.toThrow(
      `sauf build: tsconfig.build.json: sauf build cannot record dependency metadata for "module": "${name}". Fix: set "module" to one of CommonJS, ES2015, ES2020, ES2022, ESNext, Node16, Node18, Node20, NodeNext, Preserve`,
    );
    // The old manifest is removed first; nothing else is written
    expect(readDist(dir)).toEqual({});
  });

  it('refuses a format the tsconfig gets from "extends"', () => {
    const dir = project();
    write(dir, 'tsconfig.base.json', JSON.stringify({ compilerOptions: { module: 'umd' } }));
    write(dir, 'tsconfig.build.json', JSON.stringify({ extends: './tsconfig.base.json', compilerOptions: { outDir: './dist' }, include: ['app/**/*'] }));
    expect(() => readBuildConfig(ts, dir)).toThrow('"module": "UMD"');
  });

  it.each([
    'CommonJS', 'commonjs', 'None', 'ES6', 'ES2015', 'ES2020', 'ES2022', 'ESNext', 'Node16', 'Node18', 'Node20', 'NodeNext',
    'Preserve', 'a-format-of-a-newer-tsc', undefined,
  ])('accepts "module": %s', (module) => {
    const dir = project(app, { module });
    expect(() => readBuildConfig(ts, dir)).not.toThrow();
  });
});

describe('sauf build: the manifest is written last', () => {
  const built = () => {
    const dir = project();
    runTsc(dir);
    // The manifest of an earlier build
    write(dir, 'dist/app.manifest.js', '// an old manifest\n');
    fail.manifest = join(dir, 'dist/app.manifest.js');
    return dir;
  };

  it('is absent while the paths step and the entry copies run', async () => {
    const dir = built();
    await runSaufBuild(dir);
    expect(fail.seen).toEqual([false, false, false]);
    expect(existsSync(fail.manifest)).toBe(true);
  });

  it.each([
    ['the DI step', (dir: string) => write(dir, 'app/services/Controller.ts', 'namespace O { export class Dep {} }\nnamespace N { import Dep = O.Dep; export class C { constructor(d: Dep) {} } }\nexport default N.C;\n'), 'import alias inside a namespace'],
    ['a source tsc did not emit', (dir: string) => write(dir, 'app/models/Late.ts', 'export default class Late {}\n'), 'tsc emitted no file'],
    ['the paths step', () => { fail.step = 'paths'; }, 'paths step failed'],
    // The node entry cannot be copied over a folder
    ['the entry copy', (dir: string) => write(dir, 'dist/index.js/keep', ''), 'Cannot overwrite directory'],
    ['the write of the manifest itself', () => { fail.step = 'manifest'; }, 'manifest write failed'],
  ])('leaves no manifest and no other file of it when %s fails', async (_, breakStep, message) => {
    const dir = built();
    breakStep(dir);
    await expect(runSaufBuild(dir)).rejects.toThrow(message);
    expect(readdirSync(join(dir, 'dist')).filter((name) => name.includes('manifest'))).toEqual([]);
  });
});

describe('sauf build: an import alias inside a namespace', () => {
  const outer =
    'namespace Outer {\n  export class Dep { static TOKEN = Symbol() }\n  export interface Shape { a: string }\n  export type Id = string;\n' +
    '  export enum Color { Red }\n  export const LOGGER = Symbol();\n  export const tokens = { db: Symbol() };\n' +
    '  export const Anon = class {};\n  export interface Both { a: string }\n  export const Both = Symbol();\n}\nclass Other {}\n';
  const source = (alias: string, classes: string) =>
    `${outer}function Inject(_: unknown): any { return () => {}; }\nnamespace Inner {\n  ${alias}\n${classes}\n}\nexport default Inner;\n`;

  it.each([
    ['its name', 'import Dep = Outer.Dep;', 'readonly dep: Dep', 'Dep'],
    ['a member of it', 'import ns = Outer;', 'readonly dep: ns.Dep', 'ns'],
    ['an alias made through another alias', 'import ns = Outer;\n  import Dep = ns.Dep;', 'readonly dep: Dep', 'Dep'],
    ['a token in @Inject', 'import A = Outer.Dep;', '@Inject(A) readonly dep: unknown', 'A'],
    ['a symbol token', 'import T = Outer.LOGGER;', '@Inject(T) readonly dep: unknown', 'T'],
    ['a member of a token object', 'import T = Outer.tokens;', '@Inject(T.db) readonly dep: unknown', 'T'],
    ['a static member of a class', 'import A = Outer.Dep;', '@Inject(A.TOKEN) readonly dep: unknown', 'A'],
    ['an enum as a token', 'import C = Outer.Color;', '@Inject(C) readonly dep: unknown', 'C'],
    ['an enum member as a token', 'import C = Outer.Color;', '@Inject(C.Red) readonly dep: unknown', 'C'],
    ['a class expression', 'import A = Outer.Anon;', '@Inject(A) readonly dep: unknown', 'A'],
    ['an interface merged with a const', 'import B = Outer.Both;', 'readonly dep: B', 'B'],
    ['a namespace as a token', 'import ns = Outer;', '@Inject(ns) readonly dep: unknown', 'ns'],
  ])('fails the build when a constructor parameter refers to a runtime value by %s', async (_, alias, param, name) => {
    const dir = project({ 'app/services/Spaced.ts': source(alias, `  export class Spaced { constructor(${param}) {} }`) });
    runTsc(dir);
    await expect(runSaufBuild(dir)).rejects.toThrow(
      new RegExp(
        `Spaced\\.ts: a constructor parameter refers to a class or another runtime value \\(a token, for example\\) by \`${name}\`, ` +
        'an import alias inside a namespace\\. ' +
        'Fix: name the class or value itself, not the alias, as the type or in @Inject',
      ),
    );
    expect(existsSync(join(dir, 'dist/app.manifest.js'))).toBe(false);
  });

  it('fails the build for a class that an "export *" brings to a namespace alias', async () => {
    const dir = project({
      'app/services/Dep.ts': 'export class Dep {}\n',
      'app/services/barrel.ts': 'export * from "./Dep";\n',
      'app/services/Spaced.ts':
        'import * as Mod from "./barrel";\nnamespace Inner {\n  import ns = Mod;\n' +
        '  export class Spaced { constructor(readonly dep: ns.Dep) {} }\n}\nexport default Inner;\n',
    });
    runTsc(dir);
    await expect(runSaufBuild(dir)).rejects.toThrow('by `ns`, an import alias inside a namespace');
  });

  it.each([
    ['an interface', 'import Id = Outer.Shape;', 'Id', 'void 0'],
    ['a type alias', 'import Id = Outer.Id;', 'Id', 'void 0'],
    ['an enum', 'import Id = Outer.Color;', 'Id', 'void 0'],
    ['an interface, through a namespace alias', 'import ns = Outer;', 'ns.Shape', '(void 0).Shape'],
  ])('builds a class whose parameter is typed by %s', async (_, alias, type, slot) => {
    const dir = project({
      'app/services/Spaced.ts': source(alias, [
        `  export class Alone { constructor(readonly id: ${type}) {} }`,
        `  export class Mixed { constructor(readonly other: Other, readonly id: ${type}) {} }`,
        `  export class Err extends Error { constructor(id: ${type}) { super(String(id)); } }`,
      ].join('\n')),
    });
    const dist = await build(dir);
    const out = dist['dist/app/services/Spaced.js']!;
    expect(out).toContain(`__laratype_deps(Alone, [() => ${slot}]`);
    expect(out).toContain(`__laratype_deps(Mixed, [() => Other, () => ${slot}]`);
    expect(out).toContain(`__laratype_deps(Err, [() => ${slot}]`);
    expect(dist['dist/app.manifest.js']).toBeDefined();
  });
});
