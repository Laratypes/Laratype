import { spawnSync } from 'node:child_process';
import { symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';
import { laratypePlugins } from '../../src/plugins';
import { makeRoot, remove, runSaufBuild, runTsc, write, writeProject } from '../support/buildProject';

/**
 * B2 #126: the DI metadata of an app is the same in `sauf dev` (the plugin chain) and in the output of `sauf build`
 * (`tsc`, then `sauf build`). `app/probe.ts` serializes what the registry holds, and runs on both sides.
 */
const files: Record<string, string> = {
  'app/services/Svc.ts': 'export default class Svc { name() { return "svc"; } }\n',
  'app/services/Repo.ts': 'export default abstract class Repo { abstract id(): number; }\n',
  'app/services/Base.ts':
    'import Repo from "./Repo";\nexport default class Base { constructor(readonly repo: Repo) {} }\n',
  'app/services/Child.ts': 'import Base from "./Base";\nexport default class Child extends Base {}\n',
  'app/services/Longer.ts':
    'import Base from "./Base";\nimport Repo from "./Repo";\nimport Svc from "./Svc";\n' +
    'export default class Longer extends Base { constructor(repo: Repo, readonly svc: Svc) { super(repo); } }\n',
  'app/services/Mailer.ts': 'export interface Mailer { send(): void; }\n',
  'app/services/Uses.ts':
    'import type { Mailer } from "./Mailer";\nimport Svc from "./Svc";\n' +
    'export default class Uses { constructor(readonly mailer: Mailer, readonly port: number, readonly host = "x", ' +
    'readonly svc: Svc = new Svc(), readonly nullable?: Svc | null) {} }\n',
  'app/models/decorator.ts': 'export function Column(): any { return () => {}; }\n',
  'app/models/Entity.ts':
    'import { Column } from "./decorator";\nimport Svc from "../services/Svc";\n' +
    'export default class Entity { @Column() id: number; constructor(readonly svc?: Svc) {} }\n',
  'app/services/Mts.mts':
    'import Svc from "./Svc";\nexport default class Mts { constructor(readonly svc: Svc) {} }\n',
  'lib/Outside.ts': 'import Svc from "../app/services/Svc";\nexport class Outside { constructor(readonly svc: Svc) {} }\n',
};

const roots: string[] = [];

/** `app/probe.ts`'s `snapshot()` of one project, through the dev chain and from `tsc` + `sauf build`. */
const snapshots = async (project: Record<string, string>, options: Record<string, unknown> = {}, prepare?: (dir: string) => void) => {
  const dir = makeRoot('di-parity');
  roots.push(dir);
  writeProject(dir, project, options);
  prepare?.(dir);
  const server = await createServer({
    root: dir,
    configFile: false,
    logLevel: 'silent',
    appType: 'custom',
    esbuild: false,
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null },
    plugins: laratypePlugins({ projectDir: dir }),
  });
  let dev: unknown;
  try {
    dev = (await server.ssrLoadModule(join(dir, 'app/probe.ts'))).snapshot();
  } finally {
    await server.close();
  }

  runTsc(dir);
  await runSaufBuild(dir);
  const probe = pathToFileURL(join(dir, 'dist/app/probe.js')).href;
  const run = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', `const m = await import(${JSON.stringify(probe)}); console.log(JSON.stringify(m.snapshot()));`],
    { encoding: 'utf8' },
  );
  expect(run.stderr).toBe('');
  // JSON drops the `undefined` keys on both sides alike
  return { dir, dev: JSON.parse(JSON.stringify(dev)), built: JSON.parse(run.stdout) };
};

afterAll(() => {
  for (const dir of roots) remove(dir);
});

/** `app/probe.ts`: what the registry holds for `classes`, imported by the lines in `imports`. */
const probeFor = (imports: string, classes: string) =>
  'import { getDeps, isAbstract } from "@laratype/core";\n' +
  imports +
  'const value = (slot: any) => {\n' +
  '  if (typeof slot !== "function") return slot;\n' +
  '  try { const key = slot(); return key === undefined ? "undefined" : key.name ?? "object"; }\n' +
  '  catch (error: any) { return `threw ${error.name}`; }\n' +
  '};\n' +
  'const one = (cls: any) => {\n' +
  '  const found = getDeps(cls);\n' +
  '  const entry = found?.entry;\n' +
  '  return { abstract: isAbstract(cls), owner: found ? found.owner.name : null, slots: entry ? entry.slots.map(value) : null, meta: entry ? entry.meta : null };\n' +
  '};\n' +
  `export const snapshot = () => Object.fromEntries([${classes}].map((c: any) => [c.name, one(c)]));\n`;

files['app/probe.ts'] = probeFor(
  'import Base from "./services/Base";\nimport Child from "./services/Child";\nimport Longer from "./services/Longer";\n' +
    'import Repo from "./services/Repo";\nimport Uses from "./services/Uses";\nimport Entity from "./models/Entity";\n' +
    'import Mts from "./services/Mts.mjs";\nimport { Outside } from "../lib/Outside";\n',
  'Base, Child, Longer, Repo, Uses, Entity, Mts, Outside',
);

describe('DI metadata in dev and in the build', () => {
  it('is the same, and records what each constructor takes', async () => {
    const { dev, built } = await snapshots(files);
    expect(built).toEqual(dev);
    expect(built.Base.slots).toEqual(['Repo']);
    expect(built.Child.owner).toBe('Base');
    expect(built.Longer.slots).toEqual(['Repo', 'Svc']);
    expect(built.Repo.abstract).toBe(true);
    expect(built.Uses.slots).toEqual([
      { unresolved: 'Mailer', index: 0 }, { unresolved: 'number', index: 1 }, { unresolved: expect.any(String), index: 2 }, 'Svc', 'Svc',
    ]);
    expect(built.Uses.meta.optional).toEqual([2, 3, 4]);
    expect(built.Entity.slots).toEqual(['Svc']);
    expect(built.Mts.slots).toEqual(['Svc']);
    expect(built.Outside.slots).toEqual(['Svc']);
  }, 60_000);

  // `verbatimModuleSyntax` off: a type imported without `type` is a thunk, and `tsc` drops its import
  it('gives a type imported without `type` what dev has: no value, not a ReferenceError or a global', async () => {
    const types: Record<string, string> = {
      'app/services/Svc.ts': 'export default class Svc {}\n',
      'app/types/mailer.ts': 'export interface Mailer { send(): void }\n',
      'app/types/alias.ts': 'export type Port = number;\n',
      'app/types/fallback.ts': 'export default interface Fallback { a: 1 }\n',
      'app/types/space.ts': 'export interface Member { a: 1 }\n',
      'app/types/http.ts': 'export interface Request { url: string }\n',
      'app/types/barrel.ts': 'export { Mailer } from "./mailer";\n',
      'app/types/typed.ts': 'import Svc from "../services/Svc";\nexport type { Svc };\n',
    };
    const uses = (name: string, imports: string, type: string) => ({
      [`app/uses/${name}.ts`]:
        `${imports}import Svc from "../services/Svc";\n` +
        `export class ${name} { constructor(readonly dep: ${type}, readonly svc: Svc) {} }\n` +
        `export class ${name}Default { constructor(readonly dep: ${type} = null as any, readonly svc: Svc) {} }\n`,
    });
    const cases = {
      ...uses('Interface', 'import { Mailer } from "../types/mailer";\n', 'Mailer'),
      ...uses('Alias', 'import { Port } from "../types/alias";\n', 'Port'),
      ...uses('TypeSpecifier', 'import { type Mailer } from "../types/mailer";\n', 'Mailer'),
      ...uses('DefaultImport', 'import Fallback from "../types/fallback";\n', 'Fallback'),
      ...uses('Namespace', 'import * as space from "../types/space";\n', 'space.Member'),
      ...uses('Reexported', 'import { Mailer } from "../types/barrel";\n', 'Mailer'),
      ...uses('TypeExported', 'import { Svc as Typed } from "../types/typed";\n', 'Typed'),
      ...uses('GlobalName', 'import { Request } from "../types/http";\n', 'Request'),
    };
    const names = Object.keys(cases).map((file) => file.slice('app/uses/'.length, -3));
    const classes = names.flatMap((name) => [name, `${name}Default`]).join(', ');
    const imports = names.map((name) => `import { ${name}, ${name}Default } from "./uses/${name}";\n`).join('');
    const { dev, built } = await snapshots({ ...types, ...cases, 'app/probe.ts': probeFor(imports, classes) });
    expect(built).toEqual(dev);
    for (const name of names) {
      expect(built[name].slots[1], name).toBe('Svc');
      const slot = built[name].slots[0];
      expect(typeof slot === 'object' ? 'unresolved' : slot, name).toMatch(/^(undefined|unresolved)$/);
      expect(built[`${name}Default`].meta.optional, name).toEqual([0]);
    }
  }, 60_000);

  // Where TypeScript's own rules for dropping an import decide what the built slot can name
  const uses = (name: string, imports: string, type: string) => ({
    [`app/uses/${name}.ts`]:
      `${imports}import Svc from "../services/Svc";\n` +
      `export class ${name} { constructor(readonly dep: ${type}, readonly svc: Svc) {} }\n` +
      `export class ${name}Default { constructor(readonly dep: ${type} = null as any, readonly svc: Svc) {} }\n`,
  });
  /** A top-level interface and, in a function, a local class of the same name used by a class there. */
  const shadow = (importKind: string) => ({
    'app/uses/Shadow.ts':
      `import ${importKind}{ Mailer } from "../types/mailer";\nimport Svc from "../services/Svc";\n` +
      'const make = () => {\n  class Mailer {}\n' +
      '  class Shadow { constructor(readonly dep: Mailer, readonly svc: Svc) {} }\n' +
      '  class ShadowDefault { constructor(readonly dep: Mailer = null as any, readonly svc: Svc) {} }\n' +
      '  return { Shadow, ShadowDefault };\n};\nexport const { Shadow, ShadowDefault } = make();\n' +
      'export class Outer { constructor(readonly dep: Mailer) {} }\n',
  });
  const types: Record<string, string> = {
    'app/services/Svc.ts': 'export default class Svc {}\n',
    'app/services/Mark.ts': 'export class Mark {}\n',
    'app/types/mailer.ts': 'export interface Mailer { send(): void }\n',
    'app/types/color.ts': 'export const enum Color { Red }\n',
    'node_modules/di-lib/package.json': '{ "name": "di-lib", "type": "module", "types": "index.d.ts", "exports": "./index.js" }',
    'node_modules/di-lib/index.js': 'export class Real {}\n',
    'node_modules/di-lib/index.d.ts': 'export declare class Real {}\n',
  };
  const constEnum = uses('ConstEnum', 'import { Color } from "../types/color";\n', 'Color');
  const library = uses('Library', 'import { Real } from "di-lib";\n', 'Real');
  const typeOnly: Record<string, string> = {
    'app/types/star.ts': 'export type * from "../services/Mark";\n',
    'app/types/starns.ts': 'export type * as tns from "../services/Mark";\n',
    'app/types/legacy.ts': 'export declare class Legacy {}\n',
    'app/types/ns.ts': 'export namespace NS { export interface Opts { a: 1 } }\n',
    ...uses('Star', 'import { Mark } from "../types/star";\n', 'Mark'),
    ...uses('StarNamespace', 'import { tns } from "../types/starns";\n', 'tns.Mark'),
    ...uses('Declared', 'import { Legacy } from "../types/legacy";\n', 'Legacy'),
    ...uses('TypeNamespace', 'import { NS } from "../types/ns";\n', 'NS.Opts'),
  };

  it.each([
    { name: 'by default', options: {}, constEnum: 'undefined', cases: { ...constEnum, ...library, ...shadow(''), ...typeOnly } },
    { name: 'with preserveConstEnums', options: { preserveConstEnums: true }, constEnum: 'undefined', cases: { ...constEnum, ...library, ...shadow(''), ...typeOnly } },
    { name: 'with isolatedModules', options: { isolatedModules: true }, constEnum: 'object', cases: { ...constEnum, ...library, ...shadow(''), ...typeOnly } },
    // Type-only names need `import type` here, and a `declare` class imported as a value fails to load with `tsc` alone
    { name: 'with verbatimModuleSyntax', options: { verbatimModuleSyntax: true }, constEnum: 'object', cases: { ...constEnum, ...library, ...shadow('type ') } },
  ])('names in a slot only what the emitted file binds, $name', async ({ options, constEnum: expected, cases }) => {
    const names = Object.keys(cases).filter((file) => file.startsWith('app/uses/')).map((file) => file.slice('app/uses/'.length, -3));
    const classes = names.flatMap((name) => [name, `${name}Default`]);
    const imports = names.map((name) => `import { ${name}, ${name}Default } from "./uses/${name}";\n`).join('') +
      'import { Outer } from "./uses/Shadow";\n';
    // The probe imports every emitted module in Node: a load error fails the run
    const { dev, built } = await snapshots(
      { ...types, ...cases, 'app/probe.ts': probeFor(imports, [...classes, 'Outer'].join(', ')) },
      options,
    );
    // TypeScript drops the import of a `const enum`, though `sauf dev` has an object for it
    for (const name of ['ConstEnum', 'ConstEnumDefault']) {
      expect(built[name].slots[0], name).toBe(expected);
      expect(dev[name].slots[0], name).toBe('object');
      dev[name].slots[0] = built[name].slots[0];
    }
    expect(built).toEqual(dev);
    expect(built.Library.slots[0]).toBe('Real');
    expect(built.Shadow.slots[0]).toBe('Mailer');
  }, 60_000);

  it('follows the rule of dev for a folder linked from outside the project: no metadata', async () => {
    const outside = makeRoot('di-outside', tmpdir());
    roots.push(outside);
    write(outside, 'Linked.ts', 'export default class Linked { constructor(readonly name: string) {} }\n');
    const { dev, built } = await snapshots(
      { 'app/probe.ts': probeFor('import Linked from "./linked/Linked";\n', 'Linked') },
      {},
      (dir) => symlinkSync(outside, join(dir, 'app/linked'), 'junction'),
    );
    expect(built).toEqual(dev);
    expect(built.Linked.slots).toBeNull();
  }, 60_000);
});
