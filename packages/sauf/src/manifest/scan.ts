import { existsSync, readdirSync, realpathSync, statSync, type Dirent } from "node:fs";
import { Console } from "@laratype/console";
import { basename, dirname, isAbsolute, join, posix, relative, resolve } from "node:path";
import type { ManifestKind } from "@laratype/support";
import { lines, quote } from "../typegen/emit";
import { isModuleFile } from "../typegen/scan";
import { inside } from "../typegen/sync";

/**
 * The app manifest's discovery (docs/v1/build.md › Plugin chain): which folders hold which kind of module. Both
 * layouts are read, the 0.5 one (`app/src/...`, `app/database/...`) first, then the v1 one of docs/v1/overview.md ›
 * Project structure. A folder that does not exist is skipped; a kind found in both is loaded from both, but one name
 * in both is a scan error.
 */
export const MANIFEST_DIRS: Readonly<Record<ManifestKind, readonly string[]>> = {
  configs: ["app/config"],
  routes: ["app/routes"],
  commands: ["app/src/console/commands", "app/console/commands"],
  models: ["app/src/models", "app/models"],
  migrations: ["app/database/migrations", "database/migrations"],
  seeders: ["app/database/seeders", "database/seeders"],
  factories: ["app/database/factories", "database/factories"],
  modules: ["app/modules"],
  lang: ["lang"],
};

/** The kinds read with their sub-folders, named by their path in the folder (`Admin/UserSeeder`, as `db:seed --class` takes it). */
const NESTED: ReadonlySet<ManifestKind> = new Set(["seeders"]);

/** The kind whose one folder level is the locale: `lang/<locale>/<file>.ts`, named `<locale>/<file>` (I1 #167). */
const LOCALE_KIND: ManifestKind = "lang";

/** Every module extension: the provider list, module indexes and models. A declaration, test or spec file is never read. */
export const MODULE_EXTENSIONS = [".ts", ".mts", ".js", ".mjs"] as const;

/**
 * The extensions each kind reads: what the runtime discovery before the manifest loaded. Models came from a
 * `src/models/*` glob (any file); the others from `*.ts` files, plus `.mts`. A stray `helper.js` among the commands is
 * not loaded.
 */
export const KIND_EXTENSIONS: Readonly<Record<ManifestKind, readonly string[]>> = {
  configs: [".ts", ".mts"],
  routes: [".ts", ".mts"],
  commands: [".ts", ".mts"],
  models: MODULE_EXTENSIONS,
  migrations: [".ts", ".mts"],
  seeders: [".ts", ".mts"],
  factories: [".ts", ".mts"],
  modules: MODULE_EXTENSIONS,
  lang: [".ts", ".mts"],
};

/** The config named `providers` (`app/config/providers.ts`, or `.mts`, `.js`, `.mjs`): the provider list, kept apart from the configs. */
export const PROVIDERS_NAME = "providers";

/** A discovered file: its name and its path relative to the project, with `/` separators. */
export interface ScannedEntry {
  readonly name: string;
  readonly path: string;
}

export interface ScannedManifest {
  readonly providers?: ScannedEntry;
  readonly kinds: Readonly<Record<ManifestKind, readonly ScannedEntry[]>>;
}

/** Two files of one kind with the same name, one per layout. */
export class ManifestScanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ManifestScanError";
  }
}

const isDir = (path: string) => existsSync(path) && statSync(path).isDirectory();
const byName = (a: { name: string }, b: { name: string }) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const stripExtension = (name: string) => name.replace(/\.[cm]?[jt]s$/, "");
/** Whether a file of `app/config` is read: the provider list with any module extension, a config as `.ts` / `.mts`. */
const isConfigFile = (name: string) =>
  stripExtension(name) === PROVIDERS_NAME ? isModuleFile(name, MODULE_EXTENSIONS) : isModuleFile(name, KIND_EXTENSIONS.configs);
/** Whether a file name is read for a kind (`modules`: a folder's index). */
const isKindFile = (kind: ManifestKind, name: string) => (kind === "configs" ? isConfigFile(name) : isModuleFile(name, KIND_EXTENSIONS[kind]));
/** A module's entry: `index.ts` (or `.mts`, `.js`, `.mjs`). */
const isModuleIndex = (name: string) => isModuleFile(name, MODULE_EXTENSIONS) && stripExtension(name) === "index";
/** The source a `.js` / `.mjs` file would be emitted from (`User.js` → `User.ts`), or the name itself. */
const emittedFrom = (name: string) => name.replace(/\.js$/, ".ts").replace(/\.mjs$/, ".mts");

/**
 * Whether a file is the output of a source next to it: `User.js` next to `User.ts` (`.mjs` next to `.mts`), what tsc
 * writes when it emits next to the sources (without `outDir`, or with one equal to the root it mirrors).
 */
const isEmittedNextTo = (name: string, siblings: ReadonlySet<string>) => {
  const source = emittedFrom(name);
  return source !== name && siblings.has(source);
};

/** What `scanManifest()` tracks: the project's real path, the symlinks it did not follow, and the possible stale output it skipped. */
interface ScanContext {
  readonly root: string;
  readonly skipped: string[];
  /**
   * Whether tsc emits next to the sources (a build without `outDir`, `sauf dev`, or an `outDir` equal to the root tsc
   * mirrors, such as `"outDir": "."` with `"rootDir": "."`): an `X.js` next to `X.ts` is its output, not a hand-written
   * module, and is skipped. With an `outDir` elsewhere, such a `.js` may be output of an earlier in-place build, skipped
   * with one warning (`stale`) to check it before deleting.
   */
  readonly emittedNextTo: boolean;
  /** The `.js` / `.mjs` files skipped as possible output of an earlier in-place build, for the one warning that names them. */
  readonly stale: string[];
  /** The entries of every folder the scan read (or `null` when it did not exist), for `isManifestScanUnchanged()`. */
  readonly snapshot: Map<string, string | null>;
  /** The symlinks the scan followed: a listing does not show that their target moved. */
  readonly links: Set<string>;
}

/** Every folder name and entry type of a directory listing: a change of any name or type changes the signature. */
const dirSignature = (dirents: readonly Dirent[]) =>
  dirents
    .map((entry) => `${entry.name}\0${entry.isDirectory() ? "d" : entry.isFile() ? "f" : entry.isSymbolicLink() ? "l" : "o"}`)
    .sort()
    .join("\0");

/** The signature of `dir` now, or `null` when it is not a directory (missing or a file), as in the scan. */
const currentDirSignature = (dir: string): string | null => {
  try {
    if (!statSync(dir).isDirectory()) return null;
    return dirSignature(readdirSync(dir, { withFileTypes: true }));
  } catch {
    return null;
  }
};

/** What each scan result or error read, for `isManifestScanUnchanged()`. */
const scans = new WeakMap<object, ScanContext>();

/**
 * Internal (not part of the package API): whether the folders read by a `scanManifest()` result or `ManifestScanError`
 * still list the same entries, and every one of them and every symlink it followed still resolves inside the project, so a cached manifest
 * module is not reused after a file was added, removed or renamed, or a link was pointed outside.
 * A folder the scan skipped as a symlink outside the project or a loop is not checked.
 */
export function isManifestScanUnchanged(scan: ScannedManifest | ManifestScanError): boolean {
  const ctx = scans.get(scan);
  if (!ctx) return false;
  for (const [dir, expected] of ctx.snapshot) {
    if (currentDirSignature(dir) !== expected) return false;
    // A parent folder may have become a link to the same names
    if (expected !== null && !resolvesInProject(ctx, dir)) return false;
  }
  for (const link of ctx.links) {
    if (!resolvesInProject(ctx, link)) return false;
  }
  return true;
}

/**
 * Whether a file is tsc's output of the source next to it, with what the scan does with it: emitted next to the sources
 * it is skipped silently; with the build's `outDir` elsewhere it may be stale output (`tsc -w` of `sauf dev`, an older
 * build) and is reported once to check before deleting, instead of clashing with its source.
 */
const skipEmitted = (ctx: ScanContext, name: string, siblings: ReadonlySet<string>, path: string) => {
  if (!isEmittedNextTo(name, siblings)) return false;
  if (!ctx.emittedNextTo) ctx.stale.push(path);
  return true;
};

/** Whether a real path is the project or inside it. */
const inProject = (ctx: ScanContext, real: string) => real === ctx.root || inside(ctx.root, real);

/** Whether `path` exists and its real path is the project or inside it. */
const resolvesInProject = (ctx: ScanContext, path: string) => {
  try {
    return inProject(ctx, realpathSync(path));
  } catch {
    return false;
  }
};

/**
 * Whether an entry is a file or a folder. A symlink is followed (the glob of the runtime discovery followed them),
 * unless it leads outside the project: that one is skipped and reported. A dangling link is ignored.
 */
const kindOfEntry = (ctx: ScanContext, dir: string, entry: Dirent, rel: string): "file" | "dir" | undefined => {
  if (entry.isFile()) return "file";
  if (entry.isDirectory()) return "dir";
  if (!entry.isSymbolicLink()) return undefined;
  let real: string;
  try {
    real = realpathSync(join(dir, entry.name));
  } catch {
    return undefined;
  }
  if (!inProject(ctx, real)) {
    ctx.skipped.push(`${rel} (links outside the project)`);
    return undefined;
  }
  ctx.links.add(join(dir, entry.name));
  const stat = statSync(real);
  return stat.isFile() ? "file" : stat.isDirectory() ? "dir" : undefined;
};

/**
 * The module files of a folder (`modules`: each sub-folder's `index.*`), sorted by name. `ancestors` holds the real
 * paths of the folders being read, so a symlink back to one of them (a loop) is skipped and reported.
 */
function scanDir(ctx: ScanContext, projectDir: string, dir: string, kind: ManifestKind, prefix = "", ancestors: ReadonlySet<string> = new Set()): ScannedEntry[] {
  const abs = join(projectDir, dir, prefix);
  const rel = posix.join(dir, prefix);
  if (!isDir(abs)) {
    ctx.snapshot.set(abs, null);
    return [];
  }
  const real = realpathSync(abs);
  if (!inProject(ctx, real)) {
    ctx.skipped.push(`${rel} (links outside the project)`);
    return [];
  }
  if (ancestors.has(real)) {
    ctx.skipped.push(`${rel} (a symlink loop)`);
    return [];
  }
  const within = new Set([...ancestors, real]);
  const entries: ScannedEntry[] = [];
  const dirents = readdirSync(abs, { withFileTypes: true });
  ctx.snapshot.set(abs, dirSignature(dirents));
  dirents.sort(byName);
  const siblings = new Set(dirents.map((entry) => entry.name));
  for (const entry of dirents) {
    const type = kindOfEntry(ctx, abs, entry, posix.join(rel, entry.name));
    if (kind === "modules") {
      if (type !== "dir") continue;
      const filesDirents = readdirSync(join(abs, entry.name), { withFileTypes: true });
      ctx.snapshot.set(join(abs, entry.name), dirSignature(filesDirents));
      const files = filesDirents.map((file) => file.name).sort();
      const names = new Set(files);
      // An index linked from outside the project is skipped, like a linked file of the other kinds
      const isFile = (name: string) => kindOfEntry(ctx, join(abs, entry.name), filesDirents.find((file) => file.name === name)!,
        posix.join(rel, entry.name, name)) === "file";
      for (const file of files.filter((name) => isModuleIndex(name) && !skipEmitted(ctx, name, names, posix.join(dir, entry.name, name)) && isFile(name))) {
        entries.push({ name: entry.name, path: posix.join(dir, entry.name, file) });
      }
    } else if (type === "dir" && (NESTED.has(kind) || (kind === LOCALE_KIND && prefix === "")) && entry.name !== "node_modules") {
      entries.push(...scanDir(ctx, projectDir, dir, kind, posix.join(prefix, entry.name), within));
    } else if (type === "file" && isKindFile(kind, entry.name) && !skipEmitted(ctx, entry.name, siblings, posix.join(dir, prefix, entry.name))) {
      // `lang` reads one level only: `lang/<locale>/<file>.ts`, never a file directly in `lang/`
      if (kind === LOCALE_KIND && prefix === "") continue;
      entries.push({ name: posix.join(prefix, stripExtension(entry.name)), path: posix.join(dir, prefix, entry.name) });
    }
  }
  return entries;
}

/** Each list of skipped symlinks once per process: `sauf dev` scans again on every load of the manifest. */
const warned = new Set<string>();

/** Prints the symlinks a scan did not follow, once per list (the dev manifest and the type scan share the wording). */
const warnSkipped = (ctx: ScanContext) => {
  if (ctx.skipped.length) {
    const message = `[laratype:manifest] symlinks not followed: ${ctx.skipped.join(", ")}`;
    if (!warned.has(message)) {
      warned.add(message);
      Console.warn(message);
    }
  }
};

/** Prints the `.js` files skipped as possible output of an earlier in-place build: the user checks them before deleting. */
const warnStale = (ctx: ScanContext) => {
  if (ctx.stale.length) {
    const one = ctx.stale.length === 1;
    Console.warn(`[laratype:manifest] ${ctx.stale.join(", ")} may be a stale build output${one ? "" : "s"}: check ${one ? "it" : "them"} before deleting ${one ? "it" : "them"}`);
  }
};

/**
 * The `models` kind of the manifest only (docs/v1/http.md › Model binding, H14 #163): the same folders, extensions,
 * skips and duplicate rule as `scanManifest`, for `sauf types:generate`'s `models.d.ts`. Names only.
 */
export function scanModels(projectDir: string): ScannedEntry[] {
  const ctx: ScanContext = { root: realpathSync(projectDir), skipped: [], emittedNextTo: true, stale: [], snapshot: new Map(), links: new Set() };
  const entries = scanKind(ctx, projectDir, "models");
  warnSkipped(ctx);
  warnStale(ctx);
  return entries;
}

/** The entries of one kind across its folders, with the duplicate-name refusal (a kind found in both layouts). */
function scanKind(ctx: ScanContext, projectDir: string, kind: ManifestKind): ScannedEntry[] {
  const entries: ScannedEntry[] = [];
  for (const dir of MANIFEST_DIRS[kind]) {
    for (const entry of scanDir(ctx, projectDir, dir, kind)) {
      // Lookups by name would pick one silently
      const other = entries.find((e) => e.name === entry.name);
      if (other) throw new ManifestScanError(`${kind}/${entry.name} is in both ${other.path} and ${entry.path}: rename or remove one`);
      entries.push(entry);
    }
  }
  return entries;
}

/** How `scanManifest()` reads the folders: where the build's tsc writes the compiled files. */
export interface ScanManifestOptions {
  /**
   * Whether tsc emits next to the sources: `sauf dev`, a build without `outDir` (the default, `true`), or a build whose
   * `outDir` is the root tsc mirrors (`"outDir": "."` with `"rootDir": "."`). Then an `X.js` next to `X.ts` is its
   * output and is skipped. Otherwise (`sauf build` with an `outDir` elsewhere) that `.js` may be output of an earlier
   * in-place build: it is skipped too, with one warning naming it to check before deleting (`false`).
   */
  readonly emittedNextTo?: boolean;
}

/**
 * Reads the folders of `MANIFEST_DIRS` (file names only, never contents). Throws a `ManifestScanError` on a name found
 * twice in a kind: in both layouts, or `User.ts` next to `User.mjs`. A `User.js` next to `User.ts` is tsc's output
 * (an in-place emit, `options.emittedNextTo`) and is skipped; with an `outDir` elsewhere it may be output of an earlier
 * in-place build, skipped with one warning instead of clashing with its source. Symlinks that lead outside the project,
 * or back to a folder being read, are not followed: one warning lists them.
 */
export function scanManifest(projectDir: string, options: ScanManifestOptions = {}): ScannedManifest {
  const ctx: ScanContext = { root: realpathSync(projectDir), skipped: [], emittedNextTo: options.emittedNextTo ?? true, stale: [], snapshot: new Map(), links: new Set() };
  try {
    const kinds = {} as Record<ManifestKind, ScannedEntry[]>;
    for (const kind of Object.keys(MANIFEST_DIRS) as ManifestKind[]) {
      kinds[kind] = scanKind(ctx, projectDir, kind);
    }
    warnSkipped(ctx);
    warnStale(ctx);
    const providers = kinds.configs.find((e) => e.name === PROVIDERS_NAME);
    kinds.configs = kinds.configs.filter((e) => e !== providers);
    const manifest: ScannedManifest = { providers, kinds };
    scans.set(manifest, ctx);
    return manifest;
  } catch (error) {
    if (error instanceof ManifestScanError) scans.set(error, ctx);
    throw error;
  }
}

/**
 * Whether a project-relative file is a model module the manifest and the type scan read: a top-level module file of a
 * `models` folder (not a helper in a sub-folder, a declaration, a test or spec). A new or deleted one changes
 * `.laratype/types/models.d.ts` (H14 #163).
 */
export function inModelsDir(relativePath: string): boolean {
  const path = relativePath.replace(/\\/g, "/");
  const base = path.split("/").pop() ?? "";
  return MANIFEST_DIRS.models.some(
    (dir) =>
      path.startsWith(`${dir}/`) &&
      path.slice(dir.length + 1).split("/").length === 1 &&
      isModuleFile(base, KIND_EXTENSIONS.models),
  );
}

/** Whether `file` (absolute) is a model module the type scan reads, with the same project-relative guard as `isManifestFile`. */
export function isModelFile(projectDir: string, file: string): boolean {
  const rel = relative(projectDir, resolve(file));
  return !rel.startsWith("..") && !isAbsolute(rel) && inModelsDir(rel.replace(/\\/g, "/"));
}

/** Whether a project-relative file is one the scan reads: a module file where `MANIFEST_DIRS` look, at the depth they look. */
export function inManifestDirs(relativePath: string): boolean {
  const path = relativePath.replace(/\\/g, "/");
  const base = path.split("/").pop()!;
  return (Object.keys(MANIFEST_DIRS) as ManifestKind[]).some((kind) =>
    MANIFEST_DIRS[kind].some((dir) => {
      if (!path.startsWith(`${dir}/`)) return false;
      const depth = path.slice(dir.length + 1).split("/").length;
      if (kind === "modules") return depth === 2 && isModuleIndex(base);
      if (kind === LOCALE_KIND) return depth === 2 && isKindFile(kind, base);
      return (NESTED.has(kind) || depth === 1) && isKindFile(kind, base);
    }),
  );
}

/**
 * Whether adding or deleting `file` (absolute) changes the manifest (`inManifestDirs`). `sauf dev --hmr` restarts on
 * it, and `laratype:manifest` invalidates its module. Editor temp files and helpers in sub-folders don't count, and
 * neither does an `X.js` next to its `X.ts`: dev has no build `outDir` (it never loads `typescript`), so that `.js` is
 * `tsc -w`'s output, which the scan skips.
 */
export function isManifestFile(projectDir: string, file: string): boolean {
  const rel = relative(projectDir, resolve(file));
  if (rel.startsWith("..") || isAbsolute(rel)) return false;
  if (!inManifestDirs(rel)) return false;
  const name = basename(rel);
  return !(emittedFrom(name) !== name && existsSync(join(dirname(resolve(file)), emittedFrom(name))));
}

/**
 * The manifest module: one lazy loader per entry, each a literal `import()` so a bundler still sees every module.
 * `specifier` maps a project-relative source path to what the module imports (an absolute file in dev, `./app/x.js`
 * in `dist`). `appDir` (production) is where the build put `app/`, relative to the manifest. Each line is its own
 * string: see `lines()` in typegen/emit.ts.
 */
export function emitManifest(scan: ScannedManifest, specifier: (path: string) => string, appDir?: string): string {
  const entry = (e: ScannedEntry) => `{ name: ${quote(e.name)}, path: ${quote(e.path)}, load: () => import(${quote(specifier(e.path))}) }`;
  const list = (entries: readonly ScannedEntry[]) => (entries.length ? `[\n${entries.map((e) => `    ${entry(e)},`).join("\n")}\n  ]` : "[]");
  const parts = [
    "// Generated by sauf (laratype:manifest, docs/v1/build.md › Plugin chain). Do not edit.",
    "export default {",
    `  providers: ${scan.providers ? entry(scan.providers) : "undefined"},`,
    ...(Object.keys(scan.kinds) as ManifestKind[]).map((kind) => `  ${kind}: ${list(scan.kinds[kind])},`),
    ...(appDir === undefined ? [] : [`  appDir: ${quote(appDir)},`]),
    "};",
  ];
  return lines(parts);
}

/** The empty manifest with the scan error (`AppManifest.error`): `appManifest()` throws it where the app is needed. */
export function emitManifestError(message: string): string {
  const kinds = (Object.keys(MANIFEST_DIRS) as ManifestKind[]).map((kind) => `  ${kind}: [],`);
  return lines([
    "// Generated by sauf (laratype:manifest): the scan failed. Do not edit.",
    "export default {",
    "  providers: undefined,",
    ...kinds,
    `  error: ${quote(message)},`,
    "};",
  ]);
}
