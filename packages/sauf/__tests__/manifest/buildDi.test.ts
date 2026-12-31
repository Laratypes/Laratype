import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TraceMap, originalPositionFor } from '@jridgewell/trace-mapping';
import { afterEach, describe, expect, it } from 'vitest';
import { isAppFile } from '../../src/di/files';
import { makeRoot, readDist, remove, runSaufBuild, runTsc, write, writeProject } from '../support/buildProject';

/** B2 #126: `sauf build` re-emits, with TypeScript, the files the DI transform changes, over `tsc`'s output. */
const svc = 'export default class Svc {}\n';
const controller =
  'import Svc from "./Svc";\nexport default class Controller {\n  constructor(readonly svc: Svc) {}\n  run() { return this.svc; }\n}\n';
const app = { 'app/services/Svc.ts': svc, 'app/services/Controller.ts': controller };

const roots: string[] = [];
const project = (files: Record<string, string> = app, options: Record<string, unknown> = {}, parent?: string) => {
  const dir = parent ? mkdtempSync(join(parent, 'di build ')) : makeRoot('di-build');
  roots.push(dir);
  writeProject(dir, files, options);
  return dir;
};
const build = async (dir: string) => {
  runTsc(dir);
  await runSaufBuild(dir);
  return readDist(dir);
};

/** A project outside the repo: it has sauf (for the entry files), but no `@laratype/core` anywhere above it. */
const withoutCore = (files: Record<string, string>) => {
  const dir = project(files, {}, mkdtempSync(join(tmpdir(), 'laratype-nocore-')));
  mkdirSync(join(dir, 'node_modules'));
  symlinkSync(fileURLToPath(new URL('../..', import.meta.url)), join(dir, 'node_modules/sauf'), 'junction');
  return dir;
};

afterEach(() => {
  for (const dir of roots.splice(0)) remove(dir);
});

describe('sauf build: DI metadata', () => {
  it('adds the metadata to the classes that take constructor params, and leaves the other files as tsc wrote them', async () => {
    const dir = project();
    runTsc(dir);
    const tsc = readDist(dir);
    await runSaufBuild(dir);
    const dist = readDist(dir);
    expect(dist['dist/app/services/Controller.js']).toContain('__laratype_deps(Controller, [() => Svc]');
    expect(dist['dist/app/services/Controller.js']).toContain('from "@laratype/core"');
    expect(dist['dist/app/services/Controller.js']).toContain('from "./Svc.js"');
    expect(dist['dist/app/services/Svc.js']).toBe(tsc['dist/app/services/Svc.js']);
  });

  it('keeps tsc\'s design:type for columns typed by an enum or a type alias', async () => {
    const dir = project({
      'app/models/types.ts': 'export enum Status { A = "a" }\nexport type Role = "a" | "b";\n',
      'app/models/Entity.ts':
        'import { Status, type Role } from "./types";\nimport { Column } from "./decorator";\n' +
        'export default class Entity {\n  @Column() status: Status;\n  @Column() role: Role;\n  constructor() {}\n}\n',
      'app/models/decorator.ts': 'export function Column(): any { return () => {}; }\n',
    });
    runTsc(dir);
    const tsc = readDist(dir)['dist/app/models/Entity.js']!;
    await runSaufBuild(dir);
    const built = readDist(dir)['dist/app/models/Entity.js']!;
    const types = (code: string) => code.match(/__metadata\("design:type", \w+\)/g);
    expect(built).toContain('__laratype_deps(Entity');
    expect(types(built)).toEqual(['__metadata("design:type", String)', '__metadata("design:type", String)']);
    expect(types(built)).toEqual(types(tsc));
  });

  it('emits .mts to .mjs', async () => {
    const dir = project({ ...app, 'app/services/Mts.mts': controller.replaceAll('"./Svc"', '"./Svc.js"') });
    const dist = await build(dir);
    expect(dist['dist/app/services/Mts.mjs']).toContain('__laratype_deps(Controller');
  });

  it('keeps the lines of the source maps and writes no declaration files of its own', async () => {
    const dir = project(app, { sourceMap: true, declaration: true });
    runTsc(dir);
    const declaration = readDist(dir)['dist/app/services/Controller.d.ts'];
    await runSaufBuild(dir);
    const dist = readDist(dir);
    // tsc-alias completes the specifier in tsc's declaration, as it did before
    expect(dist['dist/app/services/Controller.d.ts']).toBe(declaration!.replace('"./Svc"', '"./Svc.js"'));
    const code = dist['dist/app/services/Controller.js']!;
    const map = new TraceMap(JSON.parse(dist['dist/app/services/Controller.js.map']!));
    const line = code.split('\n').findIndex((l) => l.includes('return this.svc'));
    const column = code.split('\n')[line]!.indexOf('return this.svc');
    const original = originalPositionFor(map, { line: line + 1, column });
    expect(original.line).toBe(controller.split('\n').findIndex((l) => l.includes('return this.svc')) + 1);
  });

  it.each([
    ['twice in a row', () => {}],
    ['after a source changed', (dir: string) => write(dir, 'app/services/Controller.ts', controller.replace('return this.svc', 'return [this.svc]'))],
    ['after a class lost its constructor', (dir: string) => write(dir, 'app/services/Controller.ts', 'export default class Controller { run() {} }\n')],
  ])('built %s, dist equals a clean build', async (_, change) => {
    const dir = project(app, { sourceMap: true, declaration: true });
    await build(dir);
    change(dir);
    const again = await build(dir);
    remove(join(dir, 'dist'));
    rmSync(join(dir, 'tsconfig.build.tsbuildinfo'), { force: true });
    expect(again).toEqual(await build(dir));
  }, 60_000);

  it('fails, naming the package and the command, when @laratype/core is not installed for the app; dist stays as tsc wrote it', async () => {
    // Outside the repo, where no node_modules above the app has the package
    const dir = withoutCore(app);
    runTsc(dir);
    const tsc = readDist(dir);
    write(dir, 'dist/app.manifest.js', '// an old manifest\n');
    await expect(runSaufBuild(dir)).rejects.toThrow(
      /app\/services\/Controller\.ts.*@laratype\/core.*npm install @laratype\/core/s,
    );
    expect(existsSync(join(dir, 'dist/app.manifest.js'))).toBe(false);
    expect(readDist(dir)).toEqual(tsc);
  });

  it('needs no @laratype/core when no class takes constructor params', async () => {
    const dir = withoutCore({ 'app/services/Svc.ts': svc });
    const dist = await build(dir);
    expect(dist['dist/app/services/Svc.js']).not.toContain('@laratype/core');
    expect(dist['dist/app.manifest.js']).toBeDefined();
  });

  it('does not fail on a class whose params cannot be resolved', async () => {
    const dir = project({ ...app, 'app/services/Odd.ts': 'export default class Odd { constructor(a: string, b: { x: 1 }) {} }\n' });
    const dist = await build(dir);
    expect(dist['dist/app/services/Odd.js']).toContain('unresolved');
  });

  it('a failure after the manifest is written removes it, so the app does not start on a half-done dist', async () => {
    const dir = project();
    runTsc(dir);
    // The node entry cannot be copied over a folder
    write(dir, 'dist/index.js/keep', '');
    await expect(runSaufBuild(dir)).rejects.toThrow();
    expect(existsSync(join(dir, 'dist/app.manifest.js'))).toBe(false);
  });
});

describe('sauf build: a decorated class in the first statement', () => {
  it('keeps its decorator', async () => {
    const dir = project({
      'app/models/decorator.ts': 'export function Mark(): any { return () => {}; }\n',
      'app/models/Marked.ts': '@Mark()\nexport default class Marked { constructor() {} }\n',
    });
    // The import of the decorator follows the class only in the output: the file starts with the decorator
    write(dir, 'app/models/Marked.ts', 'import { Mark } from "./decorator";\n@Mark()\nexport default class Marked { constructor() {} }\n');
    write(dir, 'app/models/First.ts', '@globalThis.mark\nexport default class First { constructor() {} }\n');
    write(dir, 'app/types/mark.d.ts', 'declare var mark: any;\n');
    const dist = await build(dir);
    expect(dist['dist/app/models/Marked.js']).toContain('__decorate');
    expect(dist['dist/app/models/First.js']).toContain('__decorate');
  });
});

describe('isAppFile', () => {
  it.each([
    ['C:/my app', 'C:\\my app\\app\\services\\A.ts', true],
    ['C:/my app', 'C:/my app/database/A.mts', true],
    ['C:/my app', 'C:/my apps/app/A.ts', false],
    ['C:/my app', 'C:/my app/node_modules/x/A.ts', false],
  ])('%s, %s', (root, file, expected) => {
    expect(isAppFile(root, file)).toBe(expected);
  });

  it('ignores case only where the file system does', () => {
    expect(isAppFile('c:/My App', 'C:/my app/app/A.ts', true)).toBe(true);
    expect(isAppFile('c:/My App', 'C:/my app/app/A.ts')).toBe(false);
  });
});
