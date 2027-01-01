---
area: build
packages: ["sauf", "@laratype/testing"]
issues: [95, 102, 116, 125, 126, 127, 128, 129, 130, 131, 132, 155, 156, 172, 173, 185, 187, 188, 189, 190, 191, 329]
verified-against: Laratype@d9e8df2
last-verified: 2026-10-12
---

# Build

v1 has one plugin chain for `sauf dev`, `sauf build` and tests, so DI metadata and decorators behave the same everywhere. Production builds are bundled, verified and type-generated. This file also records the packaging constraints the framework packages must keep.

**State on master (0.5):**
- **Dev** (`sauf dev`) uses Vite SSR with the [plugin chain](#plugin-chain) (`packages/sauf/src/plugins.ts`), and an HMR restart (`commands/dev.ts`).
- **Production** builds run `sauf types:generate`, compile with `tsc -b tsconfig.build.json`, then `sauf build` adds the DI metadata ([DI step](#plugin-chain)), runs `tsc-alias`, copies the `cli.js` / node adapter entries and writes `dist/app.manifest.js` last (`commands/build.ts`).
- **Discovery:** the app manifest (`virtual:laratype/app` in dev, `dist/app.manifest.js` in production) lists the app's modules; the framework no longer finds them by file path ([Plugin chain](#plugin-chain), [#125](https://github.com/Laratypes/Laratype/issues/125)).
- **Framework packages** build with `bun.build.js` (ESM + CJS), then `tsc` + `rollup-plugin-dts`. The packages that declare `@laratype/core` in `dependencies`, or as a required peer, run the DI transform as a Bun plugin ([Bun DI plugin](#bun-di-plugin)).

| Section | Status |
|---|---|
| [Package build fixes (B11–B13)](#package-build-fixes-b11b13) | merged @ 2ad49ad (B13), acf9f2a (B13 CI), e3112eb (B12), f66eafd (B11) |
| [Packaging follow-ups (B16)](#packaging-follow-ups-b16) | merged ([#191](https://github.com/Laratypes/Laratype/issues/191)); `bun run check:pkg` lints every public package |
| [Plugin chain](#plugin-chain) | T2 merged ([#102](https://github.com/Laratypes/Laratype/issues/102)); B1 manifest merged ([#125](https://github.com/Laratypes/Laratype/issues/125)); shared chain ([#126](https://github.com/Laratypes/Laratype/issues/126)) @ ad4acc41; build output checks proposed: B34 [#517](https://github.com/Laratypes/Laratype/issues/517) @ 8ce1920d |
| [sauf build steps](#sauf-build-steps) | planned → #127, #128, #129, #130, #172, #173, #155, #156 |
| [Testing preset](#testing-preset) | planned → #131 |
| [Browser targets and budgets](#browser-targets-and-budgets) | planned → #132 |
| [Bun DI plugin](#bun-di-plugin) | merged @ a574d16c (T4 [#116](https://github.com/Laratypes/Laratype/issues/116)); optional-peer and required-peer rules: proposed: PR [#453](https://github.com/Laratypes/Laratype/pull/453) @ 7c858edf (T6 [#328](https://github.com/Laratypes/Laratype/issues/328)) |
| [CI and release](#ci-and-release) | partly merged ([#189](https://github.com/Laratypes/Laratype/issues/189)); B15 proposed: PR [#421](https://github.com/Laratypes/Laratype/pull/421) @ 78e081a9 → [#190](https://github.com/Laratypes/Laratype/issues/190) |
| [Type-performance benchmark](#type-performance-benchmark) | proposed: PR [#360](https://github.com/Laratypes/Laratype/pull/360) @ e7cbc00 |

---

## Package build fixes (B11–B13)

### Status
Merged in this order:
1. merged @ 2ad49ad (B13 [#188](https://github.com/Laratypes/Laratype/issues/188)), and its CI step `bun run check:dist` merged @ acf9f2a;
2. merged @ e3112eb (B12 [#187](https://github.com/Laratypes/Laratype/issues/187));
3. merged @ f66eafd (B11 [#185](https://github.com/Laratypes/Laratype/issues/185)).

### Public API
No public API. These are build configuration and scripts:
- B13 changes `bun.build.js` and `packages/sauf/build.config.js`, and adds `bun run check:dist`.
- B12 adds the regression test `packages/sauf/__tests__/devSsr.test.ts`.
- B11 sets `"verbatimModuleSyntax": true` in `tsconfig.app.json` and `examples/basic/tsconfig.build.json`.

### Invariants
Constraints every package build must keep:
- **No dist inlines another workspace package.** Bun's `external` takes strings and wildcards only; a RegExp is silently ignored. So externals are `"@laratype/*"`, plus every workspace package name, plus each package's own `dependencies` / `peerDependencies` and `buildOptions.external`. Inlined copies gave module singletons (tokens, the container, `ContextApi`) a different identity in each bundle. This is why D4's `HTTP_APP` is temporarily kept on `globalThis` ([di.md](./di.md#serviceprovider-v2-and-kernel-boot)).
- **No `"sideEffects": false` on packages that re-export defaults** (http, database, log). Bun 1.3.14 drops `export { default as X } from './mod'` re-exports under that flag, which left http's `Middleware` `undefined`. That was the root cause of the B12 "superclass is not a constructor" error. `@laratype/contract` and `@laratype/core` keep `sideEffects: false`.
- **CJS output is named `dist/index.cjs`** in `"type": "module"` packages. `main` / `exports.require` point at it. This includes the v1 packages contract, core and client, which S4 added after B13 branched (fixed in ccf9894). This is a breaking change for CJS consumers.
- **`globalThis.__PROD__` is not folded into library dists.** `packages/sauf/src/cli.ts` sets it at runtime, so the dev dist→src rewrite in `sauf dev` stays live.
- **Build-machine paths stay out of every dist and the sauf resources bundles (B25 [#329](https://github.com/Laratypes/Laratype/issues/329)).** `import.meta.url`, `__dirname` and `__filename` are runtime expressions in the ESM and CJS builds, never build-time constants. ESM keeps `import.meta.url`; CJS has no `import.meta`, so Bun folds it to a `file://<source file>` literal and `bun.build.js` rewrites that literal to `require("node:url").pathToFileURL(__filename).href` after the build. figlet's Node entry bakes `__dirname` into its font path, so sauf's resources bundles resolve `figlet` through `packages/sauf/figlet-browser.mjs` (the browser entry plus the Standard font data, no file reads) and the package dists keep it external, as a declared dependency. `bun run check:dist` fails a dist or a sauf resources bundle that contains the repository root, in its native, forward-slash, escaped-backslash or `file://` form, including the percent-encoded URL `pathToFileURL()` writes for a space or a non-ASCII character.
- **Every dist loads under plain Node**, both ESM `import()` and CJS `require()`, with every export defined. `bun run check:dist` verifies this.
- **Type-only imports use `import type`** (`verbatimModuleSyntax`), as required by S3 condition 1 ([#86](https://github.com/Laratypes/Laratype/issues/86)). B11 brings TS1484/TS1485/TS1205 errors down from 62 to 0, and other pre-existing type errors are unchanged.

### Diagnostics
- `check:dist` fails if a dist inlines another workspace package, or if a dist fails to load under Node.
- `check:dist` fails with `<file>: contains the build root path at offset <n> (<form>)` when a dist or a sauf resources bundle carries the build machine's repository root.
- `TS1484` / `TS1485` for a type imported as a value.

### Example
None.

### Non-goals
- No change to sauf's SSR logic or `plugin.ts` (B12 needed none).

### Open questions
- CI wiring of `devSsr.test.ts` → [#189](https://github.com/Laratypes/Laratype/issues/189). `check:dist` runs in CI since acf9f2a.
- Removing the `HTTP_APP` `globalThis` workaround after B13 → [#188](https://github.com/Laratypes/Laratype/issues/188) follow-up

### Acceptance
[#188 Done when](https://github.com/Laratypes/Laratype/issues/188) · [#187 Done when](https://github.com/Laratypes/Laratype/issues/187) · [#185 Done when](https://github.com/Laratypes/Laratype/issues/185)

---

## Packaging follow-ups (B16)

### Status
merged ([#191](https://github.com/Laratypes/Laratype/issues/191)); `bun run check:pkg` lints every public package.

### Public API
Package manifests, build configuration and scripts:
- **`exports["."]`** of every public package (auth, client, console, contract, core, database, http, i18n, laratype, log, sauf, support, validation) has types for each condition:
  ```json
  ".": {
    "import": { "types": "./dist/index.d.ts", "default": "./dist/index.esm.js" },
    "require": { "types": "./dist/index.d.cts", "default": "./dist/index.cjs" }
  }
  ```
  `bun run build:type` (`rollup.dts.config.js`) writes `dist/index.d.cts` next to `dist/index.d.ts`.
- **Peer dependencies:**
  - `hono` (`^4.13.23`) for http, support and laratype;
  - `zod` (`^4.6.6`) for http and validation, whose `.d.ts` import zod.
  - Optional workspace peers for imports that are type-only or loaded on demand: support → http; http → auth; laratype → http, auth; sauf → laratype, database.
  - support also has `passport` and `@types/passport` as optional peers (the auth config type).
- **Dependencies** that were devDependencies:
  - support: `dotenv`, `glob`, `mlly`, `ts-toolbelt`;
  - http: `es-toolkit`;
  - auth: `jsonwebtoken`, `@types/jsonwebtoken`, `@types/passport`, plus the workspace packages it imports (`@laratype/console`, `@laratype/database`);
  - database: `reflect-metadata`;
  - console: `@laratype/support`;
  - sauf: the CLI's imports (`commander`, `handlebars`, `figlet`, `kolorist`, `@hono/node-server`, the rollup plugins and `rollup`).
- **support** ships `env.d.ts` (`@laratype/support/env`), and its `module` field points at `./dist/index.esm.js`.
- **sauf**'s `bin` dist starts with `#!/usr/bin/env node` (`buildOptions.banner`).
- **broadcast, mail, schedule, storage and ts-gen** are `private: true` until they have code.
- **`bun run check:pkg`** (`scripts/check-packages.mjs`) runs `publint --strict` and `attw --pack` on every public package. It is not a CI step.

### Invariants
- **Every runtime import of a third-party package is in `dependencies` or `peerDependencies`.** bun.build.js keeps those external. A runtime import declared only in devDependencies is bundled into the dist, which ships a second copy (hono's `HTTPException` / `instanceof`). `check:dist` fails on it.
- **A package that exposes another package's types or instances is a peer of it** (hono, zod, typeorm, dayjs). Packages that are only used internally are `dependencies`.
- **Packages the public `.d.ts` imports are declared too**, as a dependency or a peer (an optional peer when the import is type-only and the edge would be circular). Types-only packages the `.d.ts` needs (`@types/*`, `ts-toolbelt`) are `dependencies`, unless the matching runtime package is an optional peer (support's `@types/passport`).
- **Peer ranges are explicit** (`^4.13.23`), never `catalog:`. The workspace keeps the `catalog:` devDependency for its own install.
- **Each `exports` condition has its own `types`:** `.d.ts` for `import`, `.d.cts` for `require`. In a `"type": "module"` package, one `.d.ts` for both is read as ESM types for the CJS build (attw "Masquerading as ESM").
- **The public `.d.ts` resolve for a consumer** under `moduleResolution: NodeNext`, ESM and CJS, with `skipLibCheck: false`. They do not refer to the repo-only globals in `packages/global.d.ts`. Deep imports use the target's `exports` keys (`typeorm/driver/.../XConnectionOptions.js`).
- **Named imports from CommonJS packages are not used once the package is external** (`import Handlebars from "handlebars"`, not `import { compile }`). Node's ESM loader cannot always detect CJS named exports. `check:dist` loads every ESM chunk to catch this.
- **sauf's resources bundles (`resources/app`) stay self-contained.** `sauf build` copies them into the app's `dist`, where sauf's own dependencies are not resolvable.

### Diagnostics
- `check:dist`: `<metafile>: inlines <pkg> (<n> inputs), declared only in devDependencies`.
- `check:dist`: an ESM chunk that fails to load (`sauf chunk dist/chunk-*.js: SyntaxError: Named export ... not found`).
- `check:pkg`: the publint or attw output of the failing package.

### Non-goals
- No CI step for `check:pkg` (#189/#190 decide CI).
- publint suggestions are not applied: `engines.node` (would be breaking), and `sideEffects: false` for console and support.

### Acceptance
[#191 Done when](https://github.com/Laratypes/Laratype/issues/191)

---

## Plugin chain

### Status
The DI plugin in `sauf dev` (T2) is merged ([#102](https://github.com/Laratypes/Laratype/issues/102)). The app manifest (B1) is merged ([#125](https://github.com/Laratypes/Laratype/issues/125)). The shared chain ([#126](https://github.com/Laratypes/Laratype/issues/126), B2) @ ad4acc41: `sauf dev` and the example's tests run the whole chain, `sauf build` runs its DI step only. The refused module formats, the refused namespace import alias and writing the manifest last are proposed: B34 [#517](https://github.com/Laratypes/Laratype/issues/517) @ 8ce1920d. The DI transform core itself is merged @ 8dc389b ([di.md › DI transform](./di.md#di-transform)).

### Design (non-binding)
```
laratype:manifest  →  laratype:di  →  swc (decorators for the ORM)  →  alias (tsconfig paths)
```

**What is shared today** (`laratypePlugins()`, internal to sauf): the DI step is the same in `sauf dev` and `sauf build` (one transform, one rule for which files are app code). SWC and the alias step are not: the build keeps `tsc` for emitting and `tsc-alias` for path aliases until B4 [#128](https://github.com/Laratypes/Laratype/issues/128). The only alias step of the chain today is `laratype:api` (`$api`); tsconfig `paths` are not resolved in dev.
- **`laratype:manifest` (B1, merged [#125](https://github.com/Laratypes/Laratype/issues/125)):** the app manifest, which replaces runtime path discovery (path discovery prevents bundling). [`packages/sauf/src/manifest/`](../../packages/sauf/src/manifest/) · [`packages/support/src/manifest/AppManifest.ts`](../../packages/support/src/manifest/AppManifest.ts)
  - **Shape:** `{ providers, configs, routes, commands, models, migrations, seeders, factories, modules, lang }`. `providers` is the entry of `app/config/providers.ts` (or `.mts`, `.js`, `.mjs`; never a config): the explicit list of providers the app boots, in its order. Provider classes in `app/providers/` (or `app/src/providers/`) are **not** registered on their own; the list names them. Every other kind is a list of `ManifestEntry { name, path, load }`, where `name` is the file name without its extension (the folder name for a module, the path in the folder for a seeder, `<locale>/<file>` for a translation) and `path` the source file relative to the project.
  - **Lazy loaders with static specifiers:** each `load` is `() => import('<literal>')`. A bundler still sees every module, and the CLI imports only what a command needs: `sauf --help` or `make:*` loads no route, model or `$api`, and `db:seed --class X` loads one seeder.
  - **Discovery** (`MANIFEST_DIRS`, the one table of folders): `app/config` (configs), `app/routes` (routes: `api`, `console`, `channels`), `app/src/console/commands` and `app/console/commands`, `app/src/models` and `app/models`, `app/database/{migrations,seeders,factories}` and `database/{migrations,seeders,factories}`, `app/modules/<name>/index.ts` (or `index.mts`, `.js`, `.mjs`; modules, read by K2 [#153](https://github.com/Laratypes/Laratype/issues/153); nothing boots them yet), and `lang/<locale>/<file>.ts` (translations, I1 [#167](https://github.com/Laratypes/Laratype/issues/167); one locale folder, no file directly in `lang/`; the `lang` kind ships only when the build tsconfig includes `lang/**/*`, see Production). The 0.5 folders come first, then the v1 layout of [overview.md › Project structure](./overview.md#project-structure). Each kind reads what the runtime discovery before the manifest loaded (`KIND_EXTENSIONS`): models any of `*.ts`, `*.mts`, `*.js`, `*.mjs` (the old `src/models/*` glob), the provider list and module indexes too, and the other kinds `*.ts` and `*.mts`, so a stray `helper.js` among the commands is not loaded. A `*.d.ts`, `*.test.*` or `*.spec.*` file is never read. Symlinks are followed, as the old glob did, but not to a target outside the project or back to a folder being read (a loop): those are skipped, and one warning lists them (`[laratype:manifest] symlinks not followed: <path> (links outside the project), <path> (a symlink loop)`). Seeders are read with their sub-folders and named by their path there (`Admin/UserSeeder`, as `db:seed --class` takes it); lang reads one locale folder (`lang/<locale>/<file>.ts`); the other kinds read the folder's top level only. A folder that does not exist is skipped, and a kind found in both layouts is loaded from both. One name twice in a kind (`app/src/models/User.ts` and `app/models/User.ts`, `User.ts` next to `User.mjs`, `providers.ts` next to `providers.mjs`, or two `index.*` in a module) is a scan error: `models/User is in both app/src/models/User.ts and app/models/User.ts: rename or remove one`. A `.js` next to the `.ts` of the same name (`.mjs` next to `.mts`) is tsc's output when it emits next to the sources: without `outDir` (`sauf dev`, a 0.5 build), or with one equal to the root tsc mirrors (`"outDir": "."` with `"rootDir": "."`). It is not read, so it is no duplicate. With an `outDir` elsewhere, such a `.js` may be output of an earlier in-place build (`tsc -w` of `sauf dev`, an older build) or a hand-written file: the scan skips it and warns once, naming the files to check (`[laratype:manifest] <files> may be a stale build output: check it before deleting it`; `outputs` and `them` for several), not a duplicate name. In dev the manifest then carries the error (`AppManifest.error`, prefixed `[laratype:manifest] `). Every `sauf` command prints it once as a warning, and `appManifest()` throws it, so only what needs the app fails: `sauf dev`, `build`, `route:list`, `db:*` and every command that boots the app. `--help`, `types:generate` and `make:*` (`static bootsApp = false`) run. `sauf build` fails on it too. E3 [#135](https://github.com/Laratypes/Laratype/issues/135) moved `examples/basic` to the v1 layout; removing the 0.5 folders is [#419](https://github.com/Laratypes/Laratype/issues/419).
  - **Dev:** the `laratype:manifest` Vite plugin (first in the `laratypePlugins()` list, `packages/sauf/src/plugins.ts`) serves `virtual:laratype/app`. `sauf`'s warmup scans the folders once with a plain `scanManifest()` to register the commands and hands that result to the plugin, so `appStart` reuses it: one `sauf dev` start scans once, and a scan error still only fails the commands that need the app (`sauf dev` fails with the error, warned once). Its loaders import the source files, so Vite transforms them like any module. Adding or deleting a file the scan reads (`isManifestFile()`: a module file at the depth its kind is read, so not a helper in `app/models/concerns/`, nor an `X.js` next to its `X.ts`, which is `tsc -w`'s output) clears the primed result and invalidates the module, and a folder-listing check before reusing it catches a file or folder added, removed or renamed in the scanned folders that the watcher has not delivered yet, so `appStart` scans again (the check compares names and entry types, and requires every folder the scan read and every symlink or junction it followed to still resolve inside the project; a target that moved within it is not noticed). Under `sauf dev --hmr` the restart rescans and boots with the new list. The CLI loads the app's commands through Vite with `fixStacktrace`.
  - **Production:** `sauf build` runs `tsc-alias`, then copies the two entry files (`dist/index.js` and `dist/cli.js`), so the paths step does not rewrite them, and writes `dist/app.manifest.js` next to them last. It removes the old manifest before it reads `tsconfig.build.json`, and from then on a build that stops leaves no manifest, so the app does not start. It loads `typescript` (an optional peer of sauf) only there: `sauf build needs typescript (install it as a devDependency)` when it is missing. It parses `tsconfig.build.json` once. An error diagnostic fails the build, except one about an option or value the loaded `typescript` does not know (TS5023, TS5025, TS6046, and TS5103 for an `ignoreDeprecations` value a newer tsc wrote), which is a warning, as is a non-error diagnostic. An `include` that matches nothing (`sauf build: tsconfig.build.json: No inputs were found in config file ...`) or a program of declaration files only (`sauf build: tsconfig.build.json has no source file to build (its "include": [...])`) fails the build, where it would have shipped an empty manifest. `getOutputFileNames` then says where tsc emitted each source, so any `outDir` / `rootDir` works: the 0.5 build (`include: ["app/**/*"]`, no `rootDir`: `dist/config/config.js` on TypeScript 5), `"rootDir": "."` (`dist/app/config/config.js`), or another `outDir` (`../build/app/config/config.js`). A 0.5 app keeps its `tsconfig.build.json`. Only an app that imports `$api` needs `"rootDir": "."`, so that `dist/.laratype/api/index.gen.js` finds `../../app/api/*`. A source that is not in the build program (excluded, or the v1 layout's root `database/` without `"database/**/*"` in `include`, or `lang/` without `"lang/**/*"`) is left out of the manifest, with one warning: `Not in the program of tsconfig.build.json, so left out of dist/app.manifest.js: <files> (add their folder to "include" to ship them)`. A `lang` entry gets its own warning instead, because production would otherwise ship no translations for it and `trans()` would return its raw keys: `Lang files are not in the program of tsconfig.build.json, so dist/app.manifest.js leaves them out and production has no translations for them: <files> (add "lang/**/*" to the build tsconfig's "include")`. A source in the program whose output is missing fails the build: `sauf build: tsc emitted no file for <source> (<output>): run tsc -b tsconfig.build.json first (its "include": [...])`. `sauf build` requires `outDir`: without one it fails with `sauf build: tsconfig.build.json: outDir is required` before it writes `dist/app.manifest.js` or the entry files, because the `tsc-alias` step needs the emitted tree. The manifest records `appDir`, where tsc emits `app/` relative to it (`""`, `"app"`, `"../build/app"`): `outDir` plus the path of `app/` from the root tsc mirrors there, so it holds even when no `app/` file is in the program. That root is `rootDir`, or the config's folder for a composite project or from TypeScript 6 (its default without `rootDir`: the 0.5 build then emits `dist/app/config/config.js`, `appDir` `"app"`, and tsc reports TS5011 until `rootDir` is set). Otherwise (TypeScript 5), tsc takes the common folder of every source of the program, the files imported from outside `include` too (`$api` from `.laratype/` without `"rootDir": "."`), which the config does not list: `sauf build` builds the program (parsed, without the default lib and `@types`, not type-checked) to list them, as tsc does. `dist/index.js` and `dist/cli.js` without the manifest fail with ``dist/app.manifest.js not found: run `sauf build` ``. **DI step:** before the `tsc-alias` step, `sauf build` compiles every source of the build program that is app code (by its real path: under the project, not in `node_modules`, not a declaration file) and that the [DI transform](./di.md#di-transform) changes, again with TypeScript and the options of `tsconfig.build.json`, over `tsc`'s output (`noEmitOnError` off; `tsc` type-checked already). Its `design:type` is the one `tsc` records, so column types are unchanged. Declaration files `tsc` wrote are kept, and source maps keep the source's line numbers. All files are compiled before one is written; if anything fails after the old manifest is removed, no manifest is left and the app does not start. The emitted code imports `@laratype/core`, so it must be installed for an app that has a class with constructor parameters (an `Error` subclass too; an empty `constructor()` counts) or an abstract class, with or without its own constructor; if it is not, the build fails: `sauf build: <files>: a class with constructor parameters, or an abstract class, needs @laratype/core, which is not installed for this app: run \`npm install @laratype/core\` (or \`bun add @laratype/core\`)`. A class whose params cannot be resolved does not fail the build, as in dev. A constructor parameter typed by a class gets the container's instance even if it has a default value, in `sauf dev` and in the build. Where the default matters, bind the value or use `@Inject(token)`. A parameter type whose import `tsc` drops from the emitted file (an interface or a type alias imported without `type`, a name exported with `export type`) reads as `undefined` in its slot, as in dev, where `ns.Dep` of a dropped `ns` throws; so does a plain name (`Dep`, not `ns.Dep`) that is a `declare` of a `.ts` file, and that slot does not keep its import. A parameter typed by a member of a `declare namespace` of a `.ts` file is not supported in the build: use the class itself as the type, or `@Inject(token)`. A constructor parameter that refers to a class or another runtime value (a token, for example) through an import alias inside a namespace (`namespace N { import Dep = O.Dep }`), as its type or as the token of `@Inject` (`Dep`, or a member such as `ns.Dep`), fails the build: ``sauf build: <file>: a constructor parameter refers to a class or another runtime value (a token, for example) by `<name>`, an import alias inside a namespace. Fix: name the class or value itself, not the alias, as the type or in @Inject``, where `<name>` is the alias. An interface, a type alias, or an enum used as the type, behind such an alias does not fail the build: the slot reads `undefined` (`ns.Dep` throws), though `sauf dev` has an object for an enum. `sauf build` refuses a module format it cannot record metadata for: when the `module` of the build tsconfig (after `extends`, in any letter case) is `AMD`, `UMD` or `System`, the build fails before it writes anything, with ``sauf build: tsconfig.build.json: sauf build cannot record dependency metadata for "module": "<format>". Fix: set "module" to one of <formats>``, where `<formats>` are the other module formats of the installed `typescript` (CommonJS, the ES and Node formats, and `Preserve`). Without `module`, tsc's default applies. `tsc` drops the import of a `const enum` too unless `isolatedModules` or `verbatimModuleSyntax` is on (`preserveConstEnums` alone does not keep it): the slot is then `undefined`, where dev gives the object. A syntax error in a transformed file fails the build, naming the file. A class that reaches the program through a project reference is compiled by that project: it gets no metadata in the build.
  - **Runtime:** the entry (`sauf dev` and the `sauf` CLI in dev, `dist/index.js` and `dist/cli.js` in production) loads the manifest and calls `setAppManifest()` before the providers boot. `register()` (providers), `ConfigLoadServiceProvider` (`config`), `PassportServiceProvider` (`auth`, the `PersonalAccessToken` model), `DatabaseServiceProvider` (models), the CLI (commands, `app/routes/console.ts`) and `db:seed` (seeders) read `appManifest()`, which throws `No app manifest: start the app with ...` when no entry set one. `register()`'s optional `{ framework }` (`FrameworkProviders`: `RequestKernel`, `PassportServiceProvider`, `ResponseKernel`) lets a caller that already imported those classes boot them from source instead of `dist/`, in the same order (`bootstrap.ts`); each key present is added and an absent key is left out, and without the option all three load from the built packages; a package `importModule()` cannot resolve is left out (`importModule(...) ?? {}`), so the caller gets only what resolved. The examples' test boot passes all three from source ([support/boot.ts](../../examples/basic/__tests__/support/boot.ts)). `DatabaseServiceProvider` imports every model before it connects: a model that fails to import fails the database boot. `db:seed --class` takes the seeder's path in the seeders folder, with `/` or `\`, `./`, `..` or a doubled separator (normalised), and with or without its extension (`Admin\UserSeeder`, `./Admin//UserSeeder`, `UserSeeder.ts`). A command file that fails to import is skipped, with a warning naming the file, then its error and stack (`Skipped <file>: the command file failed to load`), as a scan error is, and so is an `app/routes/console.ts` that fails to import: the other commands, `--help`, `types:generate` and `make:*` still run. A command file whose default export is not a command class (a class with a static `signature`) is skipped, with one warning naming the files. `app/routes/console.ts` exports an array of command classes and closure commands; a non-command entry is skipped with a warning, and so is a defined default export that is not an array. A command that does not override `providers()` is resolved by the app container after the providers register, so constructor DI works in dev; a command that filters the provider list itself keeps the 0.5 pre-boot order ([services.md › Console commands](./services.md#console-commands)). `db:seed` with an unknown seeder prints `Seeder class <name> not found in the seeders folder (app/database/seeders or database/seeders)` and exits 1. Without `@laratype/database`, `db:*` fails with `Database package is not installed. Please install it with ...`.
  - `getAppPath()` of `@laratype/support` is deprecated: the framework no longer calls it, and it stays for 0.5 user code until [#419](https://github.com/Laratypes/Laratype/issues/419). In production it resolves against the `appDir` of `dist/app.manifest.js` (`dist/<appDir>/<path>`, globs and folders included) without TypeScript or probing, and against `dist/<path>` when there is none, as in 0.5.
- **Contract tree:** in dev, `laratype:api` (merged, [#104](https://github.com/Laratypes/Laratype/issues/104); in `laratypePlugins()` after `laratype:di` and before SWC) resolves `$api` and scans the [contract folder tree](./contract.md#contract-folder-tree) the first time the app imports it. `sauf dev --hmr` rescans before a restart when a contract or `_scope.ts` is added or deleted under the root, or the config file changes ([http.md › Router v2](./http.md#router-v2)). Regenerating without a restart, and for the FE, is merged @ 8ad92ae9 (G2 [#142](https://github.com/Laratypes/Laratype/issues/142)); the type watch writes the files, and server route reload without a restart is a follow-up ([typegen.md › Watch mode in sauf dev](./typegen.md#watch-mode-in-sauf-dev)). Production does no scanning (merged, [#125](https://github.com/Laratypes/Laratype/issues/125)): the build script runs `sauf types:generate` before `tsc`, which compiles `.laratype/api/index.gen.ts` into `dist/.laratype/api/index.gen.js` next to the compiled contracts, and `sauf build` (`tsc-alias`) rewrites `$api` to it. Folding these steps into `sauf build` is B3 [#127](https://github.com/Laratypes/Laratype/issues/127).
- **`laratype:di` (T2):**
  - runs `transformDi` with `enforce: 'pre'`, before `RollupPluginSwc`;
  - resolves `virtual:laratype/di` to `@laratype/core` and chains source maps;
  - works with the HMR restart;
  - Done when `sauf dev` on `examples/basic` resolves a controller with constructor DI.
- **SWC:** (dev and tests) covers `.ts`, `.tsx`, `.mts`, `.cts` and `.jsx`, and keeps `decoratorMetadata: true` while TypeORM is in use ([#88](https://github.com/Laratypes/Laratype/issues/88)).
- **Alias:** resolved in the bundler from B4 on, which removes `tsc-alias`. It also resolves `$api` to the generated `.laratype/api/index.gen.ts` ([contract.md › Contract folder tree](./contract.md#contract-folder-tree)).
- **Shared (B2):** `laratypePlugins()` (`packages/sauf/src/plugins.ts`) is used by `sauf dev` and `vitest.examples.config.ts`; the published test preset is B8 [#131](https://github.com/Laratypes/Laratype/issues/131). Dev and build record the same DI metadata (`packages/sauf/__tests__/di/devBuild.test.ts`).

### Acceptance
[#102 Done when](https://github.com/Laratypes/Laratype/issues/102) · [#125 Done when](https://github.com/Laratypes/Laratype/issues/125) · [#126 Done when](https://github.com/Laratypes/Laratype/issues/126)

---

## sauf build steps

### Status
planned → [#127](https://github.com/Laratypes/Laratype/issues/127) (B3), [#128](https://github.com/Laratypes/Laratype/issues/128) (B4), [#129](https://github.com/Laratypes/Laratype/issues/129) (B5), [#130](https://github.com/Laratypes/Laratype/issues/130) (B6). The typegen step is [#133](https://github.com/Laratypes/Laratype/issues/133). Platforms: [#172](https://github.com/Laratypes/Laratype/issues/172), [#173](https://github.com/Laratypes/Laratype/issues/173), [#155](https://github.com/Laratypes/Laratype/issues/155), [#156](https://github.com/Laratypes/Laratype/issues/156).

### Design (non-binding)

| Step | What | Output | Fails the build? |
|---|---|---|---|
| 1. typecheck (B3) | `tsc --noEmit`; skip with `--no-typecheck` | none | yes |
| 2. bundle (B4) | Vite SSR build with the [plugin chain](#plugin-chain); dependencies stay external; source maps | `dist/server.js`, `dist/cli.js` | yes |
| 3. verify (B5) | Dry-run boot (no listen, no DB): DI graph, route registry, bindings, policies | none | yes |
| 4. typegen (G1) | `sauf types:generate` ([typegen.md](./typegen.md)) | types + `openapi.json` | yes |
| 5. adapter (B6) | Entry per `--platform`: `node` (reuse `packages/sauf/src/adapters/node`), `bun` | `dist/index.js` | n/a |

- **App scripts:** become `"build": "sauf build"` and `"start": "node dist/index.js"`. B4 is done when `node dist/index.js` serves `examples/basic`.
- **Verify step:** B5 is done when removing a binding fails the build with a clear message. It uses D5b's boot-time graph diagnostics ([#113](https://github.com/Laratypes/Laratype/issues/113)).
- **More platforms:**
  - Heroku: `--platform node` reads `$PORT`, plus a Procfile (#172);
  - Vercel adapter (#173);
  - `--standalone`, which bundles dependencies (#155);
  - Cloudflare and Deno (#156).

### Acceptance
[#127](https://github.com/Laratypes/Laratype/issues/127) · [#128](https://github.com/Laratypes/Laratype/issues/128) · [#129](https://github.com/Laratypes/Laratype/issues/129) · [#130](https://github.com/Laratypes/Laratype/issues/130) Done when

---

## Testing preset

### Status
planned → [#131](https://github.com/Laratypes/Laratype/issues/131) (B7, `@laratype/testing`).

### Design (non-binding)
- Vitest uses esbuild by default, so it would skip the DI transform and decorator metadata.
- `defineLaratypeConfig()` therefore reuses the [plugin chain](#plugin-chain).
- `createTestApp()` boots from the manifest and provides `app.swap()` and a typed `request()`. That `request()` is typed by `AppApi`, the type of the generated `appApi`; `AppRouter` is retired.
- Tests fail when an endpoint throws an error it doesn't declare, and `sauf test` reports declared errors no test triggers ([http.md › Undeclared-error check](./http.md#undeclared-error-check)).
- Done when the `examples/basic` tests run through the preset.

### Acceptance
[#131 Done when](https://github.com/Laratypes/Laratype/issues/131)

---

## Browser targets and budgets

### Status
planned → [#132](https://github.com/Laratypes/Laratype/issues/132) (B8).

### Design (non-binding)
- `@laratype/contract` and `@laratype/client` build with `target: 'browser'` and `sideEffects: false`.
- CI checks:
  - no `node:*` imports;
  - the size budget: the runtime of client + contract stays **under 5 kB gzip**, excluding the schema library ([client.md › Bundle budget](./client.md#bundle-budget));
  - an FE fixture that type-checks against `dist/`.
- The source-level browser-safety check already exists. `packages/contract/__tests__/typecheck.test.ts` compiles `src` with `lib: [ES2022, DOM]` and `types: []` (merged @ d70daa7).

### Acceptance
[#132 Done when](https://github.com/Laratypes/Laratype/issues/132)

---

## Bun DI plugin

### Status
merged @ a574d16c (T4 [#116](https://github.com/Laratypes/Laratype/issues/116)). A param typed with an optional peer gets no thunk, and `usesDi()` counts a required `@laratype/core` peer: proposed: PR [#453](https://github.com/Laratypes/Laratype/pull/453) @ 7c858edf (T6 [#328](https://github.com/Laratypes/Laratype/issues/328)).

### Invariants
- `bun.build.js` runs `laratypeDiBun()` (`packages/sauf/src/di/bun.ts`), the same core transform as `laratype:di`, on the ESM and CJS builds of every package that declares `@laratype/core` in `dependencies` or as a required peer (not `@laratype/core` itself; today `@laratype/http`, `@laratype/support`, `@laratype/auth`, `@laratype/database`, `@laratype/i18n`, `@laratype/log` and `laratype`), on its own `src/` only, with the package's optional peers (`peerDependenciesMeta.<name>.optional`): a constructor param typed with a value import from one gets an unresolved slot instead of a thunk, so the transform adds no import of that peer to the dist; an explicit `@Inject(TOKEN)` whose token comes from an optional peer keeps its thunk and the source's own import ([di.md › Bun build plugin](./di.md#bun-build-plugin)). A package whose entry build (the `entries` tasks) imports `@laratype/core` at runtime while the plugin is off for it fails the build, checked on the Bun metafile after type erasure; a build task a package adds in its own `build.config.js` is not checked (known limit, T6 [#328](https://github.com/Laratypes/Laratype/issues/328) follow-up). Framework classes resolved by the container then work from `dist/`. Public API, invariants, diagnostics, example and non-goals: [di.md › Bun build plugin](./di.md#bun-build-plugin); this section only records the build wiring.

### Acceptance
[#116 Done when](https://github.com/Laratypes/Laratype/issues/116)

---

## CI and release

### Status
B15 ([#190](https://github.com/Laratypes/Laratype/issues/190)) is proposed in PR [#421](https://github.com/Laratypes/Laratype/pull/421) @ 78e081a9: the fixed-version
release tool (`scripts/release/`), the `v*`-tag publish workflow inside the `npm-release` environment, and the `alpha`
dist-tag.
Its Done-when needs the user (one alpha publish from CI, the npm trusted publishers, deleting `NPM_TOKEN`), so the PR
is `Refs #190`. B14 ([#189](https://github.com/Laratypes/Laratype/issues/189)) merged pkg-pr-new previews and the LF
rule; proposed: PR [#437](https://github.com/Laratypes/Laratype/pull/437) @ 8672f452 adds the workflow hardening: SHA-pinned
actions, credential-free checkouts, the lockfile check, `--ignore-scripts`, the blocking audit and the weekly audit. What
remains after it is branch protection and the user settings. Dependabot version updates: proposed: PR
[#365](https://github.com/Laratypes/Laratype/pull/365) @ 380c963 → [#364](https://github.com/Laratypes/Laratype/issues/364)
(B27).

### Invariants
- **`pkg-preview.yml` publishes a pkg.pr.new preview of every public package** (pkg-pr-new skips `"private": true` ones), on each PR from a branch of this repo (any base; fork PRs are skipped) and on push to `master`, only in `Laratypes/Laratype` (forks skip it). Changes that touch only `docs/**` or root-level `*.md` files publish nothing (`paths-ignore`); a `.md` file inside a package (none today) would still publish, since npm packs it. On `master`, the latest commit of a burst of pushes that changes anything else is published, intermediate ones may be skipped (GitHub keeps one pending run per concurrency group and replaces it), and docs-only commits publish nothing. It runs with `permissions: contents: read` and no secrets; the pkg.pr.new GitHub App posts the install links. It packs with `bun pm pack` (`--bun`), because `npm pack` leaves `catalog:` specifiers unresolved. Peers are packed as plain versions, not preview URLs, so a preview of a package with workspace peers is installed together with those peers' previews.
- **Required: Settings › Actions › General › "Approval for running fork pull request workflows from contributors" must be set to "all external contributors".** A `pull_request` run uses the workflow file from the PR's merge ref, so a fork PR can remove `pkg-preview.yml`'s job-level `if:` that skips forks, and publish installable packages under the Laratypes pkg.pr.new namespace. The `if:` only skips the normal case; the approval is the control.
- **Dependabot keeps dependencies and actions current** (`.github/dependabot.yml`, B27 [#364](https://github.com/Laratypes/Laratype/issues/364)). It opens weekly PRs for the `bun` workspace (`bun.lock`) and for `github-actions`, including the composite `.github/setup-bun`, bumping each SHA pin together with its `# vX.Y.Z` comment. A 14-day `cooldown` means an updated package younger than two weeks is never proposed. The cooldown does not cover transitive versions that bun resolves anew, so the `bun.lock` review checks the publish date of every added `name@version`. Minor and patch updates are grouped per ecosystem; majors come as their own PRs. Its PRs run CI like any branch of this repo (read-only token, no secrets), but CodeRabbit skips them (`.coderabbit.yaml` `ignore_usernames`), so what reviews a Dependabot PR is CI (including the `check:lockfile` step and the blocking `bun audit --audit-level=high`), `dependency-review` (which does not read `bun.lock`), the leader read, and security for any `bun.lock` or lifecycle-script change. They are never auto-merged. Before running `bun install` in a checkout of a Dependabot branch, read the lifecycle scripts of the updated packages, as [CONTRIBUTING.md › Security](../../CONTRIBUTING.md#security) requires for any branch.
- **Text files are LF in the repo and in every checkout.** `.gitattributes` sets `* text=auto eol=lf` and marks `*.png` binary, so `core.autocrlf=true` on Windows no longer checks fixtures and snapshots out as CRLF.
- **Actions are SHA-pinned, checkouts keep no credentials, and the lockfile is checked (B14).** Every third-party action is pinned to a commit with a `# vX.Y.Z` comment, and Dependabot bumps both. Every checkout sets `persist-credentials: false`. `.github/setup-bun` installs with `--ignore-scripts --frozen-lockfile`, so dependency lifecycle scripts never run in CI or release, and a local install uses `bun install --ignore-scripts` too: Bun runs the lifecycle scripts of its default-trusted list (esbuild today) even though `bun pm untrusted` does not list them. `bun run check:lockfile` parses `bun.lock` as JSONC and walks every `packages` entry: `name@ref` is split at the first `@` after the name (a leading scope `@` skipped), the `[0]` name must equal the package name its key names (the last segment, or the last two for a scope), except an alias pinned by key, `[0]` and digest in `ALLOWED_LOCK_ALIASES` (today the three `*-cjs` aliases from `@isaacs/cliui`), the ref must be plain semver or `workspace:` and must not contain another `@` or a `:` outside `workspace:`, a `workspace:` ref must name a directory declared by `workspaces.packages` (a traversing, absolute, backslash or undeclared path fails), the registry slot must be empty, and the tuple must have exactly four elements with the integrity at element 3: `sha512-` plus Base64 that decodes to 64 bytes. A duplicate key in any lock object fails, because `JSON.parse` would keep the last one. It scans the manifests derived from `workspaces.packages` (`dir` and `dir/*`), `resolutions`, `workspaces.catalog` and `workspaces.catalogs.*`, and the JSON-decoded lock values, in addition to the raw text scan; a manifest spec that starts with `npm:` is a non-registry source in every one of those maps. It resolves the repository root, every workspace directory, its glob base and every `package.json` with `realpathSync` before listing or reading, and refuses a target outside the repository; running through a junction to the root keeps working. A `dir/*` entry must be a real directory (the dirent's lstat type), so a symlinked directory does not register as a workspace. It fails a `trustedDependencies` entry in a manifest or in the lock, an install script outside the `name@version` allowlist, a package in Bun's default-trusted list outside its `name@version` allowlist, or a `.npmrc`/`bunfig.toml` in the root or a workspace outside the path allowlist (either can redirect the registry). A missing `node_modules` skips the install-script check with a warning locally and fails when `CI` is set. `ci.yml` ends with a blocking `bun audit --audit-level=high`; `.github/workflows/audit.yml` repeats it weekly. `dependency-review` does not read `bun.lock` (the dependency graph has no Bun parser, so its summary lists only `package.json` files), so `check:lockfile` and `bun audit` are the lock coverage.
- **One fixed version for every package (B15).** `bun run release:check` fails when a `packages/*/package.json` or the root disagrees, and `bun run release:version` writes the same version to all 18 packages and the root before anything is tagged. The 13 public packages publish that version; the 5 private ones are bumped with the line and never packed.
- **A `v*` tag is the release intent (B15).** `release-npm.yml` publishes on a push of a `v<version>` tag, and on a manual `workflow_dispatch` from `refs/heads/master` only. The ref and ancestry checks run right after checkout and before `setup-bun` installs dependencies: on a tag run the tag must start with `v` and its commit must be an ancestor of `origin/master`, and a dispatch must be the tip of `origin/master`. Only then is the version read from the commit object (`git show <sha>:packages/laratype/package.json` + `JSON.parse`, never `require`, which could execute a symlinked `.js`), shape-checked as `X.Y.Z` or `X.Y.Z-prerelease`, and compared with the tag. A repository ruleset restricts creating, updating and deleting `v*` tags to admins.
- **A prerelease publishes under `alpha`; `latest` only moves on a stable version (B15).** `node scripts/release/cli.js dist-tag <version>` returns `alpha` for `X.Y.Z-alpha.N` and `latest` for a stable `X.Y.Z`, and fails for any other prerelease id, so the publish step never passes `latest` for a prerelease. The workflow runs `check --publish`, which also fails a stable tree that still has `.changeset/pre.json`: `release:pre-exit` must run before a stable release. The 10 packages already on npm keep `latest` at `0.5.4` until a stable `1.0.0` is published.
- **No workflow uses a secret (B15).** Trusted publishing: `permissions: contents: read` + `id-token: write`, `npm publish --provenance`, and the `npm-release` environment with required reviewers. The npm trusted publisher of each package names this repo, `release-npm.yml` and `npm-release`; no workflow reads `NPM_TOKEN`, and the repository secret is deleted after the first CI publish (procedure step 7).
- **A package with no code is `private: true` (B15, B16 [#191](https://github.com/Laratypes/Laratype/issues/191)).** `release:check` fails a public `packages/*` without `src/`, and the pack loop skips private packages. Today: `@laratype/broadcast`, `mail`, `schedule`, `storage`, `ts-gen`.
- **Changesets are files in `.changeset/` (B15).** `bun run release:changeset <pkg> <patch|minor|major> "<summary>"` writes the standard front matter; `release:version` consumes them into the root `CHANGELOG.md` and deletes them. `.changeset/pre.json` holds the alpha line (`base`); there is no version bot: the maintainer runs the versioner on a release branch.

### Diagnostics
- `scripts/release/cli.js` prints `release: <message>` and exits 1 on: a version mismatch between `packages/*` or the
  root; a summary that is empty, over 2000 characters, has control characters or an unpaired UTF-16 surrogate; an
  unknown or private package in a changeset; an unknown bump; a pre-mode base that is not stable or not ahead of the
  current version; a prerelease id other than `alpha`; a public package without `src/`; a `CHANGELOG.md` without the
  `# Changelog` header; with `--publish`, a stable version that still has `.changeset/pre.json`.
  `release: nothing to release, staying at <version>` exits 0.
- `release-npm.yml` fails with `::error::` before any dependency install when the ref type is wrong, the tag does not start with `v`, the tag commit is not an
  ancestor of `origin/master`, a manual dispatch is not from `refs/heads/master` at its current tip, or a tag does not match the tree version. The
  version read fails closed when `packages/laratype/package.json` is not JSON (a symlink blob is its target path) or its `version` is not
  `X.Y.Z`/`X.Y.Z-prerelease`; later the workflow also fails when a public package version differs from the release, or a tarball still carries
  `workspace:`/`catalog:`.
- `bun run check:lockfile` prints `check:lockfile passed (...)` and exits 0, or one `check:lockfile: <problem>` per failure and exits 1. It fails closed
  on: a missing or unparseable `bun.lock`; a duplicate key; a `packages` entry that is not an array or a `name@ref`; a `[0]` name that does not match its
  key (except an alias pinned in `ALLOWED_LOCK_ALIASES`); a ref with a second `@` or a `:` outside `workspace:`; a traversing, absolute, backslash-separated
  or undeclared workspace ref; a non-empty registry slot; a tuple that is not four elements or has no real `sha512-` digest at element 3; a
  non-registry source in the raw text or the decoded values, including an `npm:` alias in a manifest; a `trustedDependencies` entry in a manifest or the
  lock; a workspace path that `realpathSync` resolves outside the repository; an install script or default-trusted package
  outside its `name@version` allowlist; a `.npmrc` or `bunfig.toml` outside `ALLOWED_REGISTRY_FILES`; and an unrecognized `bun pm untrusted` or
  `bun pm default-trusted` line. A symlinked entry under a `dir/*` glob is ignored by discovery: it is not a failure, and a real workspace
  beside it still passes. A missing `node_modules` warns locally and fails when `CI` is set.

### Example
`scripts/release/` is dependency-free and local. The first v1 line is `1.0.0-alpha.N`, pinned by `.changeset/pre.json`
(`base: 1.0.0`); a bump level never moves that line, and leaving pre mode writes the stable base.

1. **Every PR that changes a published package adds a changeset:**
   `bun run release:changeset @laratype/http minor "Describe the change"` (or a hand-written
   `.changeset/<slug>.md` in the same format; see [`.changeset/README.md`](../../.changeset/README.md)). A package
   that is not public is rejected, the bump must be `patch`, `minor` or `major`, and the summary is the changelog
   entry (max 2000 characters).
2. **Maintainer, version PR:** on a `chore/release-<version>` branch, run `bun run release:version`; it writes the
   version to every `packages/*/package.json` and the root, prepends `CHANGELOG.md`, deletes the applied changesets
   and prints the new version and dist-tag. It is a no-op when no changeset is pending, so the first alpha needs one
   first: `bun run release:changeset laratype minor "v1 alpha"`. Review the diff (19 `package.json`, `CHANGELOG.md`,
   deleted changesets), commit `chore(release): <version>`, open the PR. This is deliberately not a bot workflow:
   nothing gets `contents: write` / `pull-requests: write`.
3. **The user merges the version PR** through the normal review (CI runs the full suite).
4. **One-time user setup before the first tag** (see the sub-section below): the `npm-release` environment, the `v*`
   tag ruleset, the npm trusted publishers, and the first manual publish of the three new packages.
5. **The user pushes the tag:** `git tag -a v<version> -m "<version>"` and `git push origin v<version>`. The publish
   workflow waits on the `npm-release` environment for a reviewer; approving it publishes every public package with
   `bun pm pack` + `npm publish --provenance --tag <dist-tag>`.
6. **Verify:** `npm view @laratype/http@<version> version dist.attestations` and
   `npm view @laratype/http dist-tags` (`latest` must still be `0.5.4` while the release is an alpha).
7. **Delete the `NPM_TOKEN` repository secret** (Settings › Secrets and variables › Actions) after the first CI
   publish succeeds; no workflow reads it.
8. **Next alpha:** add changesets and run `release:version` again; the version becomes the next `alpha.N`. **Stable:**
   `bun run release:pre-exit` then `bun run release:version` writes the stable `base`; pending changesets only
   contribute their notes, they never move the base, and the tag `v1.0.0` moves `latest`. The stable changelog section
   holds those notes, or is empty when every note was already recorded in a prerelease section.

#### One-time user setup (first release)
- **Environment:** Settings › Environments › `npm-release`: required reviewers (your account, plus one more admin if
  GitHub blocks self-approval), "Deployment branches and tags" = *Selected branches and tags* with `master` as a
  **branch** rule and `v*` as a **tag** rule, and no environment secrets. Name the ref types: a `v*` **branch** rule
  would let any writer push a branch such as `v-x` with an edited `release-npm.yml` and dispatch it, and the in-file
  master check would be gone because the dispatched run uses that branch's workflow. Before approving, the reviewer
  checks the run's ref and SHA: a `v*` tag whose commit is on `master`, or a `workflow_dispatch` from
  `refs/heads/master`. The production rule is the reviewer.
- **Tag ruleset:** Settings › Rules › Rulesets › *New tag ruleset*, target `v*`, *Active*, bypass list = repository
  admins, rules *Restrict creations*, *Restrict updates* and *Restrict deletions*. The tag is the release intent, so
  only admins can create, move or delete one.
- **Trusted publishers** for every public package: npmjs.com › *package* › Settings › Trusted publishing › GitHub
  Actions: organization/user `Laratypes`, repository `Laratype`, workflow file `release-npm.yml`, environment
  `npm-release`. A connection created after 2026-09-03 allows only `npm stage publish` by default, so tick
  **Allowed actions › npm publish** for every package; otherwise the workflow's direct `npm publish` is rejected.
  Leave **npm dist-tag** off: the workflow passes the dist-tag to `npm publish --tag` and never calls `npm dist-tag`
  (the optional `npm dist-tag add` after the first publish runs under your own npm login, not this connection). A
  connection cannot be edited after it is created, so a wrong setting means delete and recreate it. The 10 existing
  packages can be configured now; `@laratype/client`, `@laratype/contract` and `@laratype/core` only after their first
  publish (the page exists only once the package does).
- **First publish of the three new packages** (OIDC cannot create a package): after the first version PR is merged, on
  that commit, with an npm account that can publish the `@laratype` scope:
  ```sh
  npm login
  bun install --ignore-scripts
  bun run build && bun run build:type
  tmp=$(mktemp -d)
  for p in client contract core; do
    tarball=$(cd "packages/$p" && bun pm pack --destination "$tmp" --quiet | tail -n1)
    npm publish "$tarball" --access public --tag alpha
  done
  ```
  These three first tarballs have no provenance attestation (that needs OIDC); every later CI publish does. A package
  with no `latest` gets `latest` pointed at its first published version even with `--tag alpha`, so `latest` of
  `@laratype/client`, `contract` and `core` stays at the first alpha while CI publishes `alpha.N` under `alpha`. That
  is expected until `1.0.0`. After the first publish run `npm view <pkg> dist-tags`; if the maintainer wants `latest`
  to follow the alphas, `npm dist-tag add <pkg>@<version> latest` is a product choice.
- **Delete the `NPM_TOKEN` repository secret** (Settings › Secrets and variables › Actions) after the first CI publish
  succeeds. No workflow reads it.

### Design (non-binding)
- **B14:** one CI. Since H16 ([#184](https://github.com/Laratypes/Laratype/issues/184)), `ci.yml` runs the full test suite after the build, `check:dist` and `check:pkg`, including `devSsr.test.ts` and `docs/v1/examples/typecheck.test.ts`. It also runs `check:lockfile`, the blocking `bun audit --audit-level=high`, and a weekly `audit.yml`; every action is SHA-pinned, every checkout keeps no credentials, and `setup-bun` installs with `--ignore-scripts`. The incident workflow is absent from master and the remote branch heads; what remains is branch protection, the user settings and the incident confirmation. The stacked-PR retarget note is in [AGENTS.md › Stacked PRs](../../AGENTS.md#stacked-prs).
- **B15:** npm releases with Trusted Publishing (OIDC), provenance and a fixed-version changeset tool in `scripts/release/`.
- Review agent-instruction, `.github/` and tooling changes in a branch's diff from a session outside its checkout, before you base work on the branch or review its PR and before any agent session or `bun install` runs there: see [CONTRIBUTING.md › Security](../../CONTRIBUTING.md#security).

### Acceptance
[#189 Done when](https://github.com/Laratypes/Laratype/issues/189) · [#190 Done when](https://github.com/Laratypes/Laratype/issues/190) · [#364 Done when](https://github.com/Laratypes/Laratype/issues/364)

---

## Type-performance benchmark

### Status
proposed: PR [#360](https://github.com/Laratypes/Laratype/pull/360) @ e7cbc00 (S6 [#95](https://github.com/Laratypes/Laratype/issues/95)); the SHA is the harness commit. CI runs it in [`.github/workflows/type-bench.yml`](../../.github/workflows/type-bench.yml) on every pull request and on push to `master`.

### Public API
No public API. Build tooling only, with no new dependency:
- **`bun run bench:types`** ([`scripts/bench-types/run.mjs`](https://github.com/Laratypes/Laratype/blob/e7cbc00/scripts/bench-types/run.mjs)) generates the fixture, runs `tsc --extendedDiagnostics` on each case, prints the table and exits non-zero when a threshold fails. The generator is [`scripts/bench-types/fixture.mjs`](https://github.com/Laratypes/Laratype/blob/e7cbc00/scripts/bench-types/fixture.mjs).
- **`BENCH_TYPES_MAX_MS`** (default `3000`): the check-time limit, in milliseconds, for the `app` program at 500 endpoints. `BENCH_TYPES_MAX_MS=1` always fails.
- **`BENCH_TYPES_NODE`** (default `node`): the Node binary that runs `node_modules/typescript/lib/tsc.js` (tsc runs under Node, not Bun).
- **CI:** the `Type benchmark` workflow (`type-bench.yml`, `pull_request` and push to `master`, `contents: read`, no secrets) runs `bun run bench:types` with `BENCH_TYPES_MAX_MS=3000` under the repo's `.node-version`. `BENCH_TYPES_NODE` is never set there.

```sh
bun run bench:types
BENCH_TYPES_MAX_MS=1 bun run bench:types   # exit 1 by construction
```

### Invariants
- **Real public APIs only.** Contracts use `defineContract`, `endpoint` and `ContractPrefix`; the tree uses `defineApi`; the server program uses `Route.api`, `r.contract()`, `Controller` and `Ctx`; the client program uses `createClient`. `@laratype/*` resolves through the `paths` of `tsconfig.app.json` (`packages/*/src`), not through a published dist. The fixture uses a tiny Standard Schema v1 helper instead of a schema library, so it needs no dependency and measures `@laratype/*` types.
- **Two programs, plus the route baselines.** `app` is the FE program: contracts + `appApi` + `createClient` calls, with no server import (no Hono, no TypeORM) and `types: []` (the contract stays browser-pure). `controllers` is the server graph without the router: contracts + controllers + the same `app-api-<group>` modules that `routes` imports; `routes` adds `Route.api`/`r.contract()`, so the route proof is the difference between the two and the API tree is in both. `routes-models` repeats `routes` @ 500 with the 10-model `Register['models']` map an app's generated `models.d.ts` writes (H14 [#163](https://github.com/Laratypes/Laratype/issues/163)), recorded only, so the implicit-binding types are measured. The threshold applies to `app` at 500 endpoints; the 100 and 1000 sizes and the server cases are recorded and never fail the run.
- **Gate fallback.** The threshold is check time for `app` @ 500 only. One flake on `master` or a PR switches the gate to instantiations with a margin, in a one-line PR: `app` @ 500 records 409,156 instantiations in the table below, and instantiations are deterministic while check time is not. The `routes` program stays recorded, not gated, until the TypeORM type floor has its own perf issue.
- **The fixture is generated, never committed.** It is written under a per-run `.bench-types/run-*` directory (gitignored), regenerated on each run and removed at the end; concurrent runs cannot delete each other's files. One contract per 10 endpoints, one controller per contract.
- **Route modules are grouped by 50 contracts.** A single `Route.api` over 100 contracts fails with `TS2589` today; 50-contract groups type-check, and a large app splits its route modules anyway.
- **Measured values.** `check` is the lower of two `tsc` runs (`Check time`); `total` is that run's `Total time`; `instantiations` is `Instantiations`, `memory` is `Memory used`, and `files` is `Files`. `wall` is the tsc process and is informational only. Instantiations are deterministic; check time moves with machine and CPU load.

### Diagnostics
- `bench-types: tsc failed for <scenario> @ <n> endpoints (<exit code or spawn error>)`, then the first 20 `error TS` lines.
- `bench-types: no "Check time" line in the tsc output for <scenario> @ <n> endpoints`.
- `bench-types: TypeScript not found at node_modules/typescript/lib/tsc.js. Run "bun install" in the repo root first.`
- `bench-types: could not run <nodeBin> node_modules/typescript/lib/tsc.js --version: <spawn error or exit code>`.
- `bench-types: no app @ 500 endpoints result to compare against the threshold`.
- `Threshold: app @ 500 endpoints check time <x> <|>= <limit> (BENCH_TYPES_MAX_MS=<n>): pass|FAIL`; `FAIL` sets exit code 1.
- `bench-types: BENCH_TYPES_MAX_MS must be a positive number of milliseconds, got "<value>"`.
- `Note: routes @ 500 endpoints is <x> (recorded only, not gated; see docs/v1/build.md).` when the recorded route program is over the threshold.

### Example
On Windows 11, Node 24.22.0, TypeScript 5.9.2, one run on a shared machine (`check` is the lower of two runs; check time moved between runs, instantiations are deterministic):

| case | endpoints | contracts | files | check | total | instantiations | memory |
|---|---|---|---|---|---|---|---|
| app | 100 | 10 | 88 | 0.60s | 0.88s | 138,836 | 135.7 MB |
| app | 500 | 50 | 128 | 1.30s | 1.65s | 409,156 | 159.3 MB |
| app | 1000 | 100 | 178 | 2.21s | 2.64s | 837,056 | 316.9 MB |
| controllers | 50 | 5 | 1529 | 3.34s | 4.54s | 1,642,459 | 920.4 MB |
| controllers | 100 | 10 | 1539 | 3.73s | 4.96s | 1,651,504 | 896.4 MB |
| controllers | 500 | 50 | 1619 | 4.36s | 5.80s | 1,727,464 | 1087.9 MB |
| controllers | 1000 | 100 | 1720 | 3.75s | 4.82s | 1,821,433 | 1004.7 MB |
| routes | 50 | 5 | 1529 | 3.21s | 4.14s | 1,678,253 | 924.9 MB |
| routes | 500 | 50 | 1619 | 6.35s | 7.39s | 3,716,753 | 1202.6 MB |

The app program grows by about 780 instantiations per endpoint between 100 and 1000 endpoints: 138,836 at 100, 409,156 at 500 and 837,056 at 1000. The server graph starts at about 1.64M instantiations: the controllers program (contracts + controllers + the `app-api-<group>` modules, no `Route.api`) reports 1,642,459 at 50 and 1,727,464 at 500, because importing `@laratype/http` loads `@laratype/support`, whose `contracts/Config.ts` imports the 13 `typeorm/driver/*ConnectionOptions` types. Adding `Route.api`/`r.contract()` raises that to 1,678,253 at 50 and 3,716,753 at 500: the route proof adds ~36k at 50 endpoints and ~2.0M at 500, so it is superlinear in the number of contracts. That TypeORM floor, not the route proof, is why the `routes` cases are far above the 3 s app threshold; it is recorded here and left for a separate perf issue (S6 does not tune the library). Check times moved with machine load (the same code measured app @ 500 between 1.15 s and 3.96 s, routes @ 500 between 5.3 s and 16.8 s on a 97 %-busy box); instantiations are deterministic, which is why they sit next to the check time. Since H14 the run also prints `routes-models` (the same 500-endpoint proof with 10 registered models): it reports 3,991,676 instantiations against `routes`' 3,967,702, so an implicit map of 10 models costs the proof about 24k instantiations (0.6 %), while its check time is recorded only and moves with the machine.

### Non-goals
- No change to `@laratype/contract`, `@laratype/http` or `@laratype/client` types, and no library tuning: this PR measures, it does not optimize.
- No `workflow_dispatch`, no secret and no new dependency; the workflow only runs the benchmark.
- No TypeORM or `@laratype/support` type-graph refactor.
- No committed fixture and no schema library in the fixture.

### Open questions
- Resolved: the gate is check time for `app` @ 500; one flake on a shared runner switches it to instantiations (deterministic) in a one-line PR ([#95](https://github.com/Laratypes/Laratype/issues/95)).

### Acceptance
[#95 Done when](https://github.com/Laratypes/Laratype/issues/95)
