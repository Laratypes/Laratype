import { ENV_CONFIG_NAME, token } from "@laratype/core";
import type { Container, EnvDefinition } from "@laratype/core";
import { loadDefault, manifestEntry, peekAppManifest } from "../manifest/AppManifest";
import { ServiceProvider } from "../ServiceProvider";
import { validateEnv } from "./validateEnv";
import dotenv from "dotenv";
import { readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";

/**
 * The `.env.*` names that are never loaded: the templates hold placeholders for the app's keys, `.env.vault` holds
 * ciphertext, `.env.keys` decryption keys, `.env.me` an access token and `.env.project` the old form of the vault
 * file, none of them env values. A file is left out
 * by its name alone, its content is not read, and a symbolic link is judged by its own name and followed. The list is
 * fixed on purpose, and compared lowercased, so `.env.EXAMPLE` is a template and `.env.VAULT` is a vault too (K4 #314).
 */
const IGNORED_ENV_FILES: readonly string[] = [
  '.env.example',
  '.env.sample',
  '.env.template',
  '.env.dist',
  '.env.vault',
  '.env.keys',
  '.env.me',
  '.env.project',
];

/** A backup of an env file (`.env.previous`, `.env.production.previous`), never loaded either. */
const BACKUP_SUFFIX = '.previous';

/** `NODE_ENV` names `.env.<NODE_ENV>` only when it is one plain file-name segment, never a path. */
const NODE_ENV_NAME = /^[A-Za-z0-9_-]+$/;

/** Whether `name` is one of the names that are never loaded, or a backup, in any case. */
const isIgnoredEnvFile = (name: string): boolean => {
  const lowered = name.toLowerCase();
  return IGNORED_ENV_FILES.includes(lowered) || lowered.endsWith(BACKUP_SUFFIX);
};

/** A regular file at `file`, symbolic links followed: a directory or a broken link named like one is not an env file. */
const isEnvFile = (file: string): boolean => {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
};

/** The `.env.*` files of `dir`, sorted by name, the ignored names left out (a directory name with glob metacharacters is just a name). */
function envFilesIn(dir: string): string[] {
  let entries: string[];

  try {
    entries = readdirSync(dir);
  } catch {
    // A missing project directory, or one that is not a directory: no env file there
    return [];
  }

  return entries
    .filter((name) => {
      if (!name.startsWith('.env.') || isIgnoredEnvFile(name)) return false;

      try {
        return statSync(resolve(dir, name)).isFile();
      } catch {
        // A broken symlink: not a file to read
        return false;
      }
    })
    .sort()
    .map((name) => resolve(dir, name));
}

/**
 * Loads the project's env file into `process.env`, in this order: `.env`, `.env.local`, `.env.<NODE_ENV>` when `NODE_ENV`
 * is one plain name and the file exists, then the first other `.env.*` in name order. The template names
 * `.env.example`, `.env.sample`, `.env.template` and `.env.dist`, the tool files `.env.vault`, `.env.keys`,
 * `.env.me` and `.env.project`, and the backups ending in `.previous` are never loaded, in any case. They are left
 * out by file name alone, and symbolic links are followed.
 * Values already set are kept. Called by `loadEnvOnce()` (both providers, once per app boot) and by the `sauf`
 * contract-tree scan, which reads the config before the providers boot. Returns the file it loaded, or `undefined`
 * when nothing loads (no env file, or only ignored names): that is not an error. A file that exists but cannot be
 * read throws, and is not recorded as loaded.
 * With `projectDir` and no env file there, nothing is loaded: dotenv's own fallback would read `.env` from the current
 * directory, another project's.
 */
export function loadEnv(projectDir?: string): string | undefined {
  // `projectDir` when given, else the current directory (the project's own); `process.cwd()` is the one source, so a
  // caller that changes it (a CLI helper, a test) reads the files there
  const at = (file: string) => resolve(projectDir ?? process.cwd(), file);
  const nodeEnv = process.env.NODE_ENV;
  // Never join NODE_ENV into a path unless it is one plain segment: `.env.../x` or `.env.\0` is a path never built
  const mode = nodeEnv !== undefined && NODE_ENV_NAME.test(nodeEnv) && !isIgnoredEnvFile(`.env.${nodeEnv}`)
    ? `.env.${nodeEnv}`
    : undefined;
  const priorities = ['.env', '.env.local'].map((file) => at(file)).filter((file) => isEnvFile(file));
  if (mode !== undefined) {
    // A directory named `.env.<NODE_ENV>` is not an env file (the name-ordered fallback below skips it too)
    const modePath = at(mode);
    if (isEnvFile(modePath)) priorities.push(modePath);
  }

  const envFiles = envFilesIn(projectDir ?? process.cwd());

  envFiles.forEach((file) => {
    if(!priorities.includes(file)) {
      priorities.push(file);
    };
  });

  const path = priorities[0];
  // Nothing to load (no env file, or only ignored names) is not an error, and dotenv's own fallback (the current
  // directory's `.env`, another project's with a projectDir) never runs
  if (path === undefined) return undefined;

  // `configDotenv()`, never `config()`: on 16, `config()` reads `DOTENV_KEY`, decrypts a `.env.vault`, and warns on
  // stdout even with `quiet: true`; `configDotenv()` only reads `path`. Every option is explicit so the `DOTENV_*` /
  // `DOTENV_CONFIG_*` variables that 18 reads cannot change it: `path` is the file selected above (never dotenv's own
  // fallback to the current directory's `.env`), `quiet: true` with `debug: false` keeps stdout and stderr silent,
  // `override: false` keeps the values already set, `encoding: 'utf8'` overrides a `DOTENV_CONFIG_ENCODING`, and
  // `fast: false` pins the classic parser over 18's opt-in scanner (`DOTENV_FAST`).
  const { error } = dotenv.configDotenv({
    path,
    quiet: true,
    override: false,
    debug: false,
    encoding: 'utf8',
    fast: false,
  });

  if (error) {
    // dotenv reports a file that vanished between the check and the read as ENOENT too: that is still "nothing loads".
    // Any other read error is surfaced, and the file is not recorded as loaded, so neither the reported path nor
    // loadEnvOnce()'s marker hides it.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }

  globalThis.__laratype_env_file = path;

  return path;
}

/** The app container's marker for the one env-file load of a boot: `loadEnvOnce()` binds it (A7 #338). */
const ENV_LOADED = token<true>("env.loaded");

/**
 * Loads the env file once per app boot (A7 #338). `EnvLoadServiceProvider.register()` is first in the kernel's provider
 * list, so this is normally its call; a provider list that puts `PassportServiceProvider` first (it imports
 * `app/config/auth.ts`, which may read `Env.get()`) calls this too, and the marker on the app container makes the second
 * call a no-op. A new app container (a dev restart) loads the file again, so a changed `.env` is re-read. `.env` needs no
 * manifest: a script or a test can boot `EnvLoadServiceProvider` without `sauf`.
 */
export function loadEnvOnce(app: Container): void {
  if (app.has(ENV_LOADED)) return;
  loadEnv();
  app.instance(ENV_LOADED, true);
}

export default class EnvLoadServiceProvider extends ServiceProvider {

  /**
   * Loads the env file, once, before every other provider's `register()` (A7 #338): the kernel's provider list puts this
   * provider first (`bootstrap.register()`), and `bootProviders()` awaits each `register()` in list order (D4), so no
   * `register()` or `boot()` reads an env file it has not loaded. A caller that boots its own list puts this provider
   * first too, or boots `PassportServiceProvider` first: its `register()` calls the same idempotent `loadEnvOnce()`.
   * `.env` needs no manifest: a script or a test can boot this provider without `sauf`.
   */
  public register() {
    loadEnvOnce(this.app);
  }

  /** Validates `process.env` with `app/config/env.ts` (`defineEnv`) when the app has one. */
  public async boot() {
    // Only the env file entry, and so the validation, comes from the manifest; a manifest with a scan error still fails
    // the boot (manifestEntry).
    if (peekAppManifest() === undefined) return;
    const entry = manifestEntry('configs', ENV_CONFIG_NAME);
    if (entry) await validateEnv(await loadDefault<EnvDefinition>(entry), process.env);
  }

}
