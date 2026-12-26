/**
 * `laratype:manifest`: serves `virtual:laratype/app`, the app manifest (docs/v1/build.md › Plugin chain). Its loaders
 * import the app's source files, so Vite SSR transforms them like any other module. `sauf` primes the plugin with one
 * plain scan for the whole dev start (commands and app), and a file added to or deleted from one of the folders clears
 * the cached result and invalidates the module, so the next `sauf dev --hmr` restart rescans and sees it. Production
 * uses `dist/app.manifest.js` instead (`sauf build`). No runtime import of vite: this module is loaded on every `sauf`
 * start.
 */
import { resolve } from 'node:path';
import type { Plugin } from 'vite';
import { slash } from '../typegen/sync';
import { emitManifest, emitManifestError, isManifestFile, ManifestScanError, scanManifest } from './scan';
import { MANIFEST_ID } from './load';

export const MANIFEST_PLUGIN_NAME = 'laratype:manifest';
const RESOLVED_ID = `\0${MANIFEST_ID}`;

export interface ManifestPluginOptions {
  /** Project directory. Default `process.cwd()`. */
  readonly projectDir?: string;
}

interface ManifestPluginState {
  readonly projectDir: string;
  /** The manifest module code of the last scan; cleared when a manifest file is added or deleted. */
  cached: string | undefined;
}

const states = new WeakMap<Plugin, ManifestPluginState>();

/** Reads the manifest folders and emits the module, or the error manifest when the scan fails. */
const manifestCode = (projectDir: string): string => {
  try {
    return emitManifest(scanManifest(projectDir), (path) => slash(resolve(projectDir, path)));
  } catch (error) {
    // Thrown by appManifest() where the app is needed: `--help`, `types:generate` and `make:*` still run
    if (error instanceof ManifestScanError) return emitManifestError(`[${MANIFEST_PLUGIN_NAME}] ${error.message}`);
    throw error;
  }
};

/**
 * Internal (not part of the package API): scans the manifest once for `plugin` and caches that result for its loads.
 * `sauf` registers the commands from this plain scan and hands it to the dev server's plugin, so a start scans once.
 * The cached result is discarded when a manifest file is added or deleted, so it is never reused after a change.
 */
export function primeManifest(plugin: Plugin): void {
  const state = states.get(plugin);
  if (!state) throw new TypeError('primeManifest needs a plugin created by laratypeManifest()');
  state.cached = manifestCode(state.projectDir);
}

export function laratypeManifest(options: ManifestPluginOptions = {}): Plugin {
  const state: ManifestPluginState = {
    projectDir: resolve(options.projectDir ?? process.cwd()),
    cached: undefined,
  };
  const { projectDir } = state;

  const plugin: Plugin = {
    name: MANIFEST_PLUGIN_NAME,
    enforce: 'pre',
    resolveId(source) {
      return source === MANIFEST_ID ? RESOLVED_ID : null;
    },
    load(id) {
      if (id !== RESOLVED_ID) return null;
      return (state.cached ??= manifestCode(projectDir));
    },
    configureServer(server) {
      const invalidate = (file: string) => {
        if (!isManifestFile(projectDir, file)) return;
        // The next manifest load must scan again: the first result is never reused after a change
        state.cached = undefined;
        const mod = server.moduleGraph.getModuleById(RESOLVED_ID);
        if (mod) server.moduleGraph.invalidateModule(mod, new Set(), Date.now(), true);
      };
      server.watcher.on('add', invalidate);
      server.watcher.on('unlink', invalidate);
    },
  };
  states.set(plugin, state);
  return plugin;
}
