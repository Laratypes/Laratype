import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { appManifest, type AppManifest } from '@laratype/support';
import { laratypeManifest, primeManifest } from '../../src/manifest/plugin';
import { MANIFEST_ID, useAppManifest } from '../../src/manifest/load';
import * as scanModule from '../../src/manifest/scan';
import type { ManifestScanError } from '../../src/manifest/scan';
import LaratypeDevCommand from '../../src/commands/dev';
import { CommandManager } from '../../src/bin/warmup';

/**
 * B20 #265: `sauf dev` scans the app manifest once per start. The plain scan in warmup registers the commands and is
 * reused by the manifest plugin of the dev start; an add or delete of a manifest file clears that result, so the next
 * `--hmr` restart rescans.
 */

let tmp: string;

const write = (dir: string, file: string, content = 'export default {};\n') => {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), content);
};

const project = (name: string) => {
  const dir = join(tmp, name);
  write(dir, 'app/config/config.ts', 'export default { name: "demo" };\n');
  write(dir, 'app/models/User.ts', 'export default class User {}\n');
  return dir;
};

const devServer = (dir: string, plugin: ReturnType<typeof laratypeManifest>): Promise<ViteDevServer> =>
  createServer({
    root: dir,
    configFile: false,
    logLevel: 'silent',
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    plugins: [plugin],
  });

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'laratype-single-scan-'));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('laratype:manifest primed scan', () => {
  it('uses the primed scan for the first load, then scans again for a later load', async () => {
    const dir = project('reuse');
    const plugin = laratypeManifest({ projectDir: dir });
    const scan = vi.spyOn(scanModule, 'scanManifest');
    const servers: ViteDevServer[] = [];
    try {
      primeManifest(plugin, scanModule.scanManifest(dir));
      expect(scan).toHaveBeenCalledTimes(1);

      const firstServer = await devServer(dir, plugin);
      servers.push(firstServer);
      const first = await useAppManifest((id) => firstServer.ssrLoadModule(id));
      expect(first.models.map((e) => e.name)).toEqual(['User']);
      expect(scan).toHaveBeenCalledTimes(1);

      // The dev server is a second Vite server with the same plugin instance, as dev.boot creates it
      const dev = await devServer(dir, plugin);
      servers.push(dev);
      const devManifest = await useAppManifest((id) => dev.ssrLoadModule(id));
      expect(devManifest.models.map((e) => e.name)).toEqual(['User']);
      expect(scan).toHaveBeenCalledTimes(2);
    } finally {
      scan.mockRestore();
      await Promise.all(servers.map((server) => server.close()));
    }
  });

  it('rescans after add and unlink, so an --hmr restart never reuses the first result after a change', async () => {
    const dir = project('hmr');
    const plugin = laratypeManifest({ projectDir: dir });
    const scan = vi.spyOn(scanModule, 'scanManifest');
    const server = await devServer(dir, plugin);
    try {
      primeManifest(plugin, scanModule.scanManifest(dir));
      const first = (await server.ssrLoadModule(MANIFEST_ID)).default as AppManifest;
      expect(first.models.map((e) => e.name)).toEqual(['User']);
      expect(scan).toHaveBeenCalledTimes(1);

      write(dir, 'app/models/Zebra.ts', 'export default class Zebra {}\n');
      server.watcher.emit('add', join(dir, 'app/models/Zebra.ts'));
      const added = (await server.ssrLoadModule(MANIFEST_ID)).default as AppManifest;
      expect(added).not.toBe(first);
      expect(added.models.map((e) => e.name)).toEqual(['User', 'Zebra']);
      expect(scan).toHaveBeenCalledTimes(2);

      unlinkSync(join(dir, 'app/models/Zebra.ts'));
      server.watcher.emit('unlink', join(dir, 'app/models/Zebra.ts'));
      const removed = (await server.ssrLoadModule(MANIFEST_ID)).default as AppManifest;
      expect(removed.models.map((e) => e.name)).toEqual(['User']);
      expect(scan).toHaveBeenCalledTimes(3);
    } finally {
      scan.mockRestore();
      await server.close();
    }
  });

  it('does not reuse the primed result when a file changes between the scan and appStart', async () => {
    const dir = project('between');
    const plugin = laratypeManifest({ projectDir: dir });
    const scan = vi.spyOn(scanModule, 'scanManifest');
    const server = await devServer(dir, plugin);
    try {
      primeManifest(plugin, scanModule.scanManifest(dir)); // the warmup scan sees User only
      write(dir, 'app/models/Zebra.ts', 'export default class Zebra {}\n');

      const manifest = await server.ssrLoadModule(MANIFEST_ID).then((m) => m.default as AppManifest);
      expect(manifest.models.map((e) => e.name)).toEqual(['User', 'Zebra']);
      expect(scan).toHaveBeenCalledTimes(2);
    } finally {
      scan.mockRestore();
      await server.close();
    }
  });

  it('serves a primed scan error and rescans once the duplicate is fixed', async () => {
    const dir = project('error');
    write(dir, 'app/src/models/User.ts', 'export default class LegacyUser {}\n');
    const plugin = laratypeManifest({ projectDir: dir });
    const scan = vi.spyOn(scanModule, 'scanManifest');
    const server = await devServer(dir, plugin);
    try {
      let error: unknown;
      try {
        scanModule.scanManifest(dir);
      } catch (caught) {
        error = caught;
      }
      primeManifest(plugin, error as ManifestScanError);
      const message =
        '[laratype:manifest] models/User is in both app/src/models/User.ts and app/models/User.ts: ' +
        'rename or remove one';
      const broken = (await server.ssrLoadModule(MANIFEST_ID)).default as AppManifest;
      expect(broken.error).toBe(message);
      expect(scan).toHaveBeenCalledTimes(1);

      unlinkSync(join(dir, 'app/src/models/User.ts'));
      server.watcher.emit('unlink', join(dir, 'app/src/models/User.ts'));
      const fixed = (await server.ssrLoadModule(MANIFEST_ID)).default as AppManifest;
      expect(fixed.error).toBeUndefined();
      expect(fixed.models.map((e) => e.name)).toEqual(['User']);
      expect(scan).toHaveBeenCalledTimes(2);
    } finally {
      scan.mockRestore();
      await server.close();
    }
  });
});

describe('sauf dev start path', () => {
  it('registers commands from one plain scan and reuses it in appStart', async () => {
    const saufBin = fileURLToPath(new URL('../../dist/index.esm.js', import.meta.url));
    if (!existsSync(saufBin)) throw new Error(`${saufBin} not found: run \`bun run build\` before this test.`);

    const dir = join(tmp, 'dev-start');
    write(dir, 'package.json', JSON.stringify({ name: 'single-scan-fixture', version: '0.0.0', type: 'module' }));
    write(dir, 'app/config/config.ts', 'export default {};\n');
    write(dir, 'app/config/providers.ts', 'export default [];\n');
    write(dir, 'app/config/auth.ts', 'export default { guards: {} };\n');
    write(
      dir,
      'app/console/commands/Demo.ts',
      'import { Command } from "@laratype/console";\n' +
        'export default class Demo extends Command { static signature = "demo"; }\n',
    );
    // Lets the app resolve the workspace packages, as a real project resolves its node_modules
    const repoNodeModules = fileURLToPath(new URL('../../../../node_modules', import.meta.url));
    symlinkSync(resolve(repoNodeModules), join(dir, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');

    const previousArgv = process.argv;
    const previousCwd = process.cwd();
    const previousManifest = (globalThis as { __laratype_manifest?: AppManifest }).__laratype_manifest;
    const scan = vi.spyOn(scanModule, 'scanManifest');
    let release!: () => void;
    let entered!: () => void;
    const handleEntered = new Promise<void>((resolveEntered) => { entered = resolveEntered; });
    const handle = vi.spyOn(LaratypeDevCommand.prototype, 'handle').mockImplementation(async () => {
      entered();
      await new Promise<void>((done) => { release = done; });
    });
    const { default: Transpile } = await import('../../src/utils/transplie');
    const originalClose = Transpile.prototype.close;
    let cleanupDone!: () => void;
    const closed = new Promise<void>((resolveClosed) => { cleanupDone = resolveClosed; });
    const close = vi.spyOn(Transpile.prototype, 'close').mockImplementation(async function (this: InstanceType<typeof Transpile>) {
      await originalClose.call(this);
      cleanupDone();
    });

    try {
      process.argv = [process.execPath, 'sauf', 'dev'];
      process.chdir(dir);
      await new CommandManager().boot();
      await handleEntered;

      expect(scan).toHaveBeenCalledTimes(1);
      expect(appManifest().commands.map((e) => e.name)).toEqual(['Demo']);

      release();
      await closed;
    } finally {
      release?.();
      await Promise.race([closed, new Promise<void>((done) => setTimeout(done, 2_000))]);
      handle.mockRestore();
      close.mockRestore();
      scan.mockRestore();
      process.argv = previousArgv;
      process.chdir(previousCwd);
      const store = globalThis as { __laratype_manifest?: AppManifest };
      if (previousManifest) store.__laratype_manifest = previousManifest;
      else delete store.__laratype_manifest;
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
