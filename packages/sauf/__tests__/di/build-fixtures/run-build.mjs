// Builds one fixture package the way bun.build.js builds a framework package (#328), and prints one JSON line:
//   { dist: { "index.esm.js": "<text>" }, metafile }
// Usage: bun run-build.mjs <fixture dir> <outdir> [plain]
//   (default) - the plugin when usesDi(pkg), with the package's optional peers (what bun.build.js does); a package
//               without @laratype/core in its deps or required peers is built without it
//   plain     - the plugin with no optional-peer list (the pre-#328 metadata, kept as a control)
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { laratypeDiBun } from "../../../src/di/index.ts";
import { optionalPeers, packageExternals, usesDi } from "../../../../../scripts/di-build.js";

const [fixtureArg, outdirArg, mode = "auto"] = process.argv.slice(2);
if (!fixtureArg || !outdirArg) throw new Error("usage: bun run-build.mjs <fixture dir> <outdir> [plain]");

const fixture = path.resolve(fixtureArg);
const outdir = path.resolve(outdirArg);
const pkg = JSON.parse(readFileSync(path.join(fixture, "package.json"), "utf8"));
const srcDir = `${path.resolve(fixture, "src").replace(/\\/g, "/")}/`;

const plugins = usesDi(pkg)
  ? [laratypeDiBun({
      include: (file) => file.startsWith(srcDir),
      optionalPeers: mode === "plain" ? [] : optionalPeers(pkg),
    })]
  : [];

const result = await Bun.build({
  entrypoints: [path.join(fixture, "src/index.ts")],
  outdir,
  target: "node",
  format: "esm",
  minify: true,
  naming: "[dir]/[name].esm.[ext]",
  external: packageExternals(pkg, ["@laratype/*"]),
  plugins,
  metafile: true,
});
if (!result.success) {
  console.error(result.logs.map((log) => log.message).join("\n"));
  process.exit(1);
}

const dist = Object.fromEntries(
  readdirSync(outdir).filter((file) => file.endsWith(".js")).map((file) => [file, readFileSync(path.join(outdir, file), "utf8")]),
);
console.log(JSON.stringify({ dist, metafile: result.metafile }));
