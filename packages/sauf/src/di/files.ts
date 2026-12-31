/** The file rules shared by the Vite and Bun DI plugins, and by `sauf build`. */

/** Forward slashes, so both plugins compare and filter paths the same way on Windows. */
export const normalize = (path: string) => path.replace(/\\/g, '/');

/** What the Bun `onLoad` filter and the Vite `isAppFile` check both match: `.ts`, `.tsx`, `.mts` and `.cts`. */
export const sourceRE = /\.(?:ts|tsx|mts|cts)$/;

const dtsRE = /\.d\.(?:ts|mts|cts)$/;

/** A `normalize`d source file outside `node_modules`, and not a declaration file. */
export const isTransformable = (file: string) =>
  sourceRE.test(file) && !dtsRE.test(file) && !file.includes('/node_modules/');

/** App code: a transformable file under `root`, a `normalize`d folder. `ignoreCase` as the file system compares names. */
export const isAppFile = (root: string, file: string, ignoreCase = false) => {
  const prefix = `${root.replace(/\/$/, '')}/`;
  const path = normalize(file);
  if (!isTransformable(path)) return false;
  return ignoreCase ? path.toLowerCase().startsWith(prefix.toLowerCase()) : path.startsWith(prefix);
};
