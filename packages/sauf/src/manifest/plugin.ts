/**
 * `laratype:manifest`: serves `virtual:laratype/app`, the app manifest (docs/v1/build.md › Plugin chain). Its loaders
 * import the app's source files, so Vite SSR transforms them like any other module. `sauf` hands the plugin the one
 * plain scan of a dev start for its first load (appStart); the plugin uses it once, only while the scanned folders are
 * unchanged. A file added to or deleted from one of the folders clears it and invalidates the module, so the next
 * `sauf dev --hmr` restart rescans and sees it. Production uses `dist/app.manifest.js` instead (`sauf build`). No
 * runtime import of vite: this module is loaded on every `sauf` start.
 */
import { resolve } from 'node:path';
import type { Plugin } from 'vite';
import { slash } from '../typegen/sync';
import {
  emitManifest,
  emitManifestError,
  isManifestFile,
  isManifestScanUnchanged,
  ManifestScanError,
  scanManifest,
} from './scan';
import type { ScannedManifest } from './scan';
import { MANIFEST_ID } from './load';

export const MANIFEST_PLUGIN_NAME = 'laratype:manifest';
const RESOLVED_ID = `\0${MANIFEST_ID}`;

export interface ManifestPluginOptions {
  /** Project directory. Default `process.cwd()`. */
  readonly projectDir?: string;
}

/** A plain scan result or the scan error it ended in. Internal. */
type ManifestScan = ScannedManifest | ManifestScanError;

interface ManifestPluginState {
  readonly projectDir: string;
  /** The plain scan handed over for the first load (appStart); used once, only while its folders are unchanged. */
  primed: ManifestScan | undefined;
}

const states = new WeakMap<Plugin, ManifestPluginState>();

/** Emits the manifest module of a scan result, or the error manifest of a scan error. */
const emitScan = (projectDir: string, scan: ManifestScan): string =>
  scan instanceof ManifestScanError
    ? emitManifestError(`[${MANIFEST_PLUGIN_NAME}] ${scan.message}`)
    : emitManifest(scan, (path) => slash(resolve(projectDir, path)));

/** Scans the manifest folders now and emits the module, or the error manifest when the scan fails. */
const manifestCode = (projectDir: string): string => {
  try {
    return emitScan(projectDir, scanManifest(projectDir));
  } catch (error) {
    // Thrown by appManifest() where the app is needed: `--help`, `types:generate` and `make:*` still run
    if (error instanceof ManifestScanError) return emitScan(projectDir, error);
    throw error;
  }
};

/**
 * Internal (not part of the package API): hands `scan`, the plain scan `sauf` registered the commands from, to `plugin`
 * for its first manifest load (appStart). The load uses it without scanning only while the scanned folders still list
 * the same entries and every folder and followed symlink still resolves inside the project, and discards it after that
 * first load (or on a manifest file add/delete). The check compares names and entry types: a link pointed elsewhere
 * inside the project, at the same names, is not noticed.
 */
export function primeManifest(plugin: Plugin, scan: ManifestScan): void {
  const state = states.get(plugin);
  if (!state) throw new TypeError('primeManifest needs a plugin created by laratypeManifest()');
  state.primed = scan;
}

export function laratypeManifest(options: ManifestPluginOptions = {}): Plugin {
  const state: ManifestPluginState = {
    projectDir: resolve(options.projectDir ?? process.cwd()),
    primed: undefined,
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
      const primed = state.primed;
      state.primed = undefined;
      if (primed !== undefined && isManifestScanUnchanged(primed)) return emitScan(projectDir, primed);
      return manifestCode(projectDir);
    },
    configureServer(server) {
      const invalidate = (file: string) => {
        if (!isManifestFile(projectDir, file)) return;
        // The next manifest load must scan again: the primed result is never reused after a change
        state.primed = undefined;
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
