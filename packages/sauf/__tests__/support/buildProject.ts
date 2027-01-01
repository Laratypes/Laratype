import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { vi } from 'vitest';
import { Console } from '@laratype/console';
import LaratypeBuildCommand from '../../src/commands/build';

/**
 * A throwaway app compiled and built the way an app's `build` script does it (`tsc -b`, then `sauf build`). The folder
 * is inside the repo, so `@laratype/core` and sauf's resources resolve from it, and its name has a space.
 */
export const here = fileURLToPath(new URL('.', import.meta.url));
const tscBin = join(dirname(createRequire(import.meta.url).resolve('typescript/package.json')), 'bin/tsc');

export const makeRoot = (name: string, parent = here) => mkdtempSync(join(parent, `.${name} `));

export const write = (dir: string, file: string, content: string) => {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), content);
};

export const writeProject = (dir: string, files: Record<string, string>, compilerOptions: Record<string, unknown> = {}) => {
  const all: Record<string, string> = {
    'package.json': '{ "name": "di-build-fixture", "version": "0.0.0", "type": "module" }',
    'app/config/providers.ts': 'export default [];\n',
    'tsconfig.build.json': JSON.stringify({
      compilerOptions: {
        target: 'ES2022', module: 'ES2022', moduleResolution: 'node', skipLibCheck: true, types: [], rootDir: '.',
        outDir: './dist', strict: false, strictNullChecks: true, experimentalDecorators: true,
        emitDecoratorMetadata: true, incremental: true, ...compilerOptions,
      },
      include: ['app/**/*', 'lib/**/*'],
    }),
    ...files,
  };
  for (const [file, content] of Object.entries(all)) write(dir, file, content);
};

export const runTsc = (dir: string) => {
  const result = spawnSync(process.execPath, [tscBin, '-b', 'tsconfig.build.json'], { cwd: dir, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`tsc failed:\n${result.stdout}${result.stderr}`);
};

export const runSaufBuild = async (dir: string) => {
  const cwd = process.cwd();
  const spies = (['start', 'info', 'success', 'warn'] as const).map((m) => vi.spyOn(Console, m).mockImplementation(() => {}));
  try {
    process.chdir(dir);
    const command = new LaratypeBuildCommand();
    command.opts = () => ({ platform: 'node' });
    return await command.handle();
  } finally {
    process.chdir(cwd);
    for (const spy of spies) spy.mockRestore();
  }
};

/** Every file under `dist` (the tsc build info aside), by its path with forward slashes. */
export const readDist = (dir: string) => {
  const out: Record<string, string> = {};
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (!entry.name.endsWith('.tsbuildinfo')) out[relative(dir, path).replace(/\\/g, '/')] = readFileSync(path, 'utf8');
    }
  };
  walk(join(dir, 'dist'));
  return out;
};

export const remove = (dir: string) => rmSync(dir, { recursive: true, force: true });
