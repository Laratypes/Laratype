// @ts-check
// The DI wiring of the package builds (`bun.build.js`), kept out of it so the tests can import it (#328):
// which packages run the `laratype:di` transform, the optional peers the transform must not import, and the check
// that a package importing `@laratype/core` enables the plugin.
import { existsSync } from "node:fs";
import path from "node:path";
import { DI_RUNTIME_ID } from "../packages/sauf/src/di/index";

/**
 * Package names in `peerDependencies` that a consumer may install, or not.
 * @param {{ peerDependencies?: Record<string, string>, peerDependenciesMeta?: Record<string, { optional?: boolean }> }} pkg
 * @returns {string[]}
 */
export const optionalPeers = (pkg) =>
  Object.keys(pkg.peerDependencies ?? {}).filter((name) => pkg.peerDependenciesMeta?.[name]?.optional === true);

/**
 * Package names in `peerDependencies` that a consumer must install: `optional` unset or false.
 * @param {{ peerDependencies?: Record<string, string>, peerDependenciesMeta?: Record<string, { optional?: boolean }> }} pkg
 * @returns {string[]}
 */
export const requiredPeers = (pkg) =>
  Object.keys(pkg.peerDependencies ?? {}).filter((name) => pkg.peerDependenciesMeta?.[name]?.optional !== true);

/**
 * The packages that run the transform: those that declare `@laratype/core` in `dependencies`, or in
 * `peerDependencies` as a required peer (a consumer that installs the package gets it too). `@laratype/core` itself is
 * skipped: it would import itself.
 * @param {{ name?: string, dependencies?: Record<string, string>, devDependencies?: Record<string, string>, peerDependencies?: Record<string, string>, peerDependenciesMeta?: Record<string, { optional?: boolean }> }} pkg
 */
export const usesDi = (pkg) =>
  pkg.name !== DI_RUNTIME_ID
  && (DI_RUNTIME_ID in (pkg.dependencies ?? {}) || requiredPeers(pkg).includes(DI_RUNTIME_ID));

/**
 * Bun `external` entries for one package: every workspace package, then its own `dependencies` / `peerDependencies`.
 * Bun's `external` takes strings and wildcards only (a RegExp is silently ignored).
 * @param {{ dependencies?: Record<string, string>, peerDependencies?: Record<string, string> }} pkg
 * @param {string[]} workspace
 * @returns {string[]}
 */
export const packageExternals = (pkg, workspace) => [
  ...workspace,
  ...Object.keys(pkg.dependencies ?? {}),
  ...Object.keys(pkg.peerDependencies ?? {}),
];

/**
 * The absolute path of a metafile input. Bun writes it relative to the outdir for an absolute entrypoint, and as
 * given (often relative to the cwd) for a relative one, so try the outdir first and fall back to the cwd.
 * @param {string} file
 * @param {string} outdir
 */
const metafilePath = (file, outdir) => {
  if (path.isAbsolute(file)) return file;
  const fromOutdir = path.resolve(outdir, file);
  return existsSync(fromOutdir) ? fromOutdir : path.resolve(process.cwd(), file);
};

/**
 * Source files of a Bun metafile that import `@laratype/core` at runtime. A type-only import is erased before the
 * metafile is written, so it is not listed.
 * @param {{ inputs: Record<string, { imports?: { path: string }[] }> }} metafile
 * @param {string} outdir
 * @returns {string[]} absolute paths
 */
export const coreImportFiles = (metafile, outdir) =>
  Object.entries(metafile.inputs)
    .filter(([, input]) =>
      input.imports?.some((i) => i.path === DI_RUNTIME_ID || i.path.startsWith(`${DI_RUNTIME_ID}/`)))
    .map(([file]) => metafilePath(file, outdir));

/**
 * Fails a package build that imports `@laratype/core` while the transform is off for it: its dist would import core
 * with no metadata to show for it. Checked on the Bun metafile of each build, after TS erasure.
 * @param {string} name package name
 * @param {{ inputs: Record<string, { imports?: { path: string }[] }> }} metafile
 * @param {string} outdir
 */
export const assertDiPlugin = (name, metafile, outdir) => {
  const files = coreImportFiles(metafile, outdir)
    .map((file) => path.relative(process.cwd(), file).replace(/\\/g, "/"));
  if (files.length === 0) return;
  throw new Error(
    `${name} imports ${DI_RUNTIME_ID} in ${files.join(", ")}, but the laratype:di plugin is not enabled for it.`
    + ` Add ${DI_RUNTIME_ID} to dependencies, or to peerDependencies as a required peer`
    + " (`peerDependenciesMeta.<name>.optional` must not be true).",
  );
};
