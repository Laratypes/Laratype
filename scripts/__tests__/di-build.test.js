// @ts-check
import { describe, expect, it } from "vitest";
import {
  assertDiPlugin,
  coreImportFiles,
  optionalPeers,
  packageExternals,
  requiredPeers,
  usesDi,
} from "../di-build.js";

const core = "@laratype/core";

describe("usesDi", () => {
  it("is true for @laratype/core in dependencies", () => {
    expect(usesDi({ name: "@laratype/http", dependencies: { [core]: "workspace:*" } })).toBe(true);
  });

  it("is true for a required peer, even when dependencies are missing or empty", () => {
    expect(usesDi({ name: "@laratype/http", peerDependencies: { [core]: "workspace:*" } })).toBe(true);
    expect(usesDi({
      name: "@laratype/http",
      dependencies: {},
      peerDependencies: { [core]: "workspace:*" },
      peerDependenciesMeta: { [core]: { optional: false } },
    })).toBe(true);
  });

  it("is false for an optional peer: a consumer may not have installed it", () => {
    expect(usesDi({
      name: "@laratype/http",
      dependencies: { hono: "^4.8.0" },
      peerDependencies: { [core]: "workspace:*" },
      peerDependenciesMeta: { [core]: { optional: true } },
    })).toBe(false);
  });

  it("is false for a package with no @laratype/core entry, and for a devDependency", () => {
    expect(usesDi({ name: "@laratype/contract", peerDependencies: { typescript: ">=5.4" } })).toBe(false);
    expect(usesDi({ name: "@laratype/contract", dependencies: {}, devDependencies: { [core]: "workspace:*" } }))
      .toBe(false);
  });

  it("is false for @laratype/core itself, which would import itself", () => {
    expect(usesDi({ name: core, dependencies: { [core]: "workspace:*" } })).toBe(false);
  });

  it("survives a package.json without dependency fields", () => {
    expect(usesDi({})).toBe(false);
  });
});

describe("optionalPeers / requiredPeers", () => {
  it("splits peerDependencies by peerDependenciesMeta.optional", () => {
    /** @type {{ peerDependencies: Record<string, string>, peerDependenciesMeta: Record<string, { optional?: boolean }> }} */
    const pkg = {
      peerDependencies: { hono: "^4.8.0", passport: "^0.7.0", "@laratype/http": "workspace:*" },
      peerDependenciesMeta: { passport: { optional: true }, "@laratype/http": { optional: true }, hono: { optional: false } },
    };
    expect(optionalPeers(pkg)).toEqual(["passport", "@laratype/http"]);
    expect(requiredPeers(pkg)).toEqual(["hono"]);
    expect([...optionalPeers(pkg), ...requiredPeers(pkg)].sort()).toEqual(Object.keys(pkg.peerDependencies).sort());
  });

  it("treats a peer with no meta entry, or `optional: false`, as required", () => {
    const pkg = { peerDependencies: { hono: "^4.8.0", zod: "^4.6.6" }, peerDependenciesMeta: { zod: { optional: false } } };
    expect(requiredPeers(pkg)).toEqual(["hono", "zod"]);
    expect(optionalPeers(pkg)).toEqual([]);
  });

  it("ignores a meta entry for a name that is not a peer", () => {
    expect(optionalPeers({ peerDependencies: {}, peerDependenciesMeta: { hono: { optional: true } } })).toEqual([]);
  });

  it("returns [] without peerDependencies", () => {
    expect(optionalPeers({})).toEqual([]);
    expect(requiredPeers({})).toEqual([]);
  });

  it("reads a `__proto__` peer name as data, and ignores non-enumerable keys", () => {
    const pkg = JSON.parse('{"peerDependencies":{"__proto__":"*","hono":"^4.8.0"},"peerDependenciesMeta":{"__proto__":{"optional":true}}}');
    expect(optionalPeers(pkg)).toEqual(["__proto__"]);
    expect(requiredPeers(pkg)).toEqual(["hono"]);

    const json = { peerDependencies: { hono: "^4.8.0" } };
    Object.defineProperty(json.peerDependencies, "zod", { value: "^4.6.6", enumerable: false });
    expect(requiredPeers(json)).toEqual(["hono"]);
  });
});

describe("packageExternals", () => {
  it("keeps the workspace list, then the package's dependencies and peers in order", () => {
    const pkg = {
      dependencies: { "@laratype/core": "workspace:*", hono: "^4.8.0" },
      peerDependencies: { passport: "^0.7.0" },
    };
    expect(packageExternals(pkg, ["@laratype/*", "sauf"])).toEqual([
      "@laratype/*",
      "sauf",
      "@laratype/core",
      "hono",
      "passport",
    ]);
  });

  it("returns the workspace list alone without dependencies or peers", () => {
    expect(packageExternals({}, ["@laratype/*"])).toEqual(["@laratype/*"]);
  });
});

describe("coreImportFiles / assertDiPlugin", () => {
  /** One metafile input per entry, `null` for a file with no `imports` field. */
  const metafile = (/** @type {Record<string, { path: string }[] | null>} */ inputs) => ({
    inputs: Object.fromEntries(Object.entries(inputs).map(([file, imports]) => [file, imports ? { imports } : {}])),
  });

  it("finds a root import and a subpath import, and ignores other packages", () => {
    const files = coreImportFiles(metafile({
      "packages/a/src/index.ts": [{ path: "@laratype/http" }],
      "packages/a/src/one.ts": [{ path: core }],
      "packages/a/src/two.ts": [{ path: `${core}/registry` }, { path: "hono" }],
      "packages/a/src/three.ts": null,
      "packages/a/src/four.ts": [{ path: "@laratype/core-extra" }],
    }), process.cwd());
    expect(files.map((file) => file.replace(/\\/g, "/").split("/src/")[1])).toEqual(["one.ts", "two.ts"]);
  });

  it("fails with the package and every source file", () => {
    const dir = process.cwd();
    expect(() => assertDiPlugin("@laratype/a", metafile({
      "packages/a/src/one.ts": [{ path: core }],
      "packages/a/src/two.ts": [{ path: core }],
    }), dir)).toThrow(
      "@laratype/a imports @laratype/core in packages/a/src/one.ts, packages/a/src/two.ts,"
      + " but the laratype:di plugin is not enabled for it. Add @laratype/core to dependencies, or to peerDependencies"
      + " as a required peer (`peerDependenciesMeta.<name>.optional` must not be true).",
    );
  });

  it("passes when no input imports @laratype/core", () => {
    expect(() => assertDiPlugin("@laratype/a", metafile({ "packages/a/src/index.ts": [{ path: "hono" }] }), process.cwd()))
      .not.toThrow();
    expect(coreImportFiles({ inputs: {} }, process.cwd())).toEqual([]);
  });
});
