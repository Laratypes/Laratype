import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { laratypePlugins } from '../../src/plugins';
import { makeRoot, remove, runSaufBuild, runTsc, writeProject } from '../support/buildProject';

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
  'app/probe.ts':
    'import { getDeps, isAbstract } from "@laratype/core";\n' +
    'import Base from "./services/Base";\nimport Child from "./services/Child";\nimport Longer from "./services/Longer";\n' +
    'import Repo from "./services/Repo";\nimport Uses from "./services/Uses";\nimport Entity from "./models/Entity";\n' +
    'import Mts from "./services/Mts.mjs";\nimport { Outside } from "../lib/Outside";\n' +
    'const one = (cls: any) => {\n' +
    '  const found = getDeps(cls);\n' +
    '  const entry = found?.entry;\n' +
    '  return {\n' +
    '    abstract: isAbstract(cls),\n' +
    '    owner: found ? found.owner.name : null,\n' +
    '    slots: entry ? entry.slots.map((s: any) => (typeof s === "function" ? s().name : s)) : null,\n' +
    '    meta: entry ? entry.meta : null,\n' +
    '  };\n' +
    '};\n' +
    'export const snapshot = () =>\n' +
    '  Object.fromEntries([Base, Child, Longer, Repo, Uses, Entity, Mts, Outside].map((c: any) => [c.name, one(c)]));\n',
};

let dir: string;
let server: ViteDevServer;

beforeAll(async () => {
  dir = makeRoot('di-parity');
  writeProject(dir, files);
  server = await createServer({
    root: dir,
    configFile: false,
    logLevel: 'silent',
    appType: 'custom',
    esbuild: false,
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null },
    plugins: laratypePlugins({ projectDir: dir }),
  });
}, 60_000);

afterAll(async () => {
  await server?.close();
  remove(dir);
});

describe('DI metadata in dev and in the build', () => {
  it('is the same, and records what each constructor takes', async () => {
    const dev = (await server.ssrLoadModule(join(dir, 'app/probe.ts'))).snapshot();

    runTsc(dir);
    await runSaufBuild(dir);
    const probe = pathToFileURL(join(dir, 'dist/app/probe.js')).href;
    const run = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', `const m = await import(${JSON.stringify(probe)}); console.log(JSON.stringify(m.snapshot()));`],
      { encoding: 'utf8' },
    );
    expect(run.stderr).toBe('');
    const built = JSON.parse(run.stdout);

    // JSON drops the `undefined` keys on both sides alike
    expect(built).toEqual(JSON.parse(JSON.stringify(dev)));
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
});
