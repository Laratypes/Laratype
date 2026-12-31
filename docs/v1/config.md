---
area: config
packages: ["@laratype/core", "@laratype/support"]
issues: [152]
verified-against: Laratype@af0177b4 (+ this PR's head per section; 0.5 state checked on 256a743 and v0.5.4 @ 053be38)
last-verified: 2026-11-25
---

# Config and env

Typed configuration files, `config()` with dot-path inference, and an environment validated at boot.

**State on master (0.5):** checked on `256a743`. The same files are unchanged on `v0.5.4`.
- The config type is one fixed interface, `LaratypeConfig.AppConfig`, in `@laratype/support` ([`Config.ts` @ 256a743](https://github.com/Laratypes/Laratype/blob/256a7432bb24d6812e4b0903cd1d6528b0607fdf/packages/support/src/contracts/Config.ts#L18-L31)). The example app's files are `app/config/config.ts`, `auth.ts` and `providers.ts`.
- `Config.get(keys)` takes a path of keys typed against that interface, reads `globalThis.__laratype_config`, and throws `ConfigLoaderNotLoadYet` before the config is loaded ([`config/Config.ts` @ 256a743](https://github.com/Laratypes/Laratype/blob/256a7432bb24d6812e4b0903cd1d6528b0607fdf/packages/support/src/config/Config.ts#L7-L24)). It still works: the K1 loader keeps filling it from `app/config/config.ts`.
- The optional key `api: { root?, base? }` sets the contract tree root and its URL base (default `app/api` → `/api`), read by `sauf types:generate` and the dev scan behind `$api` (merged, [#104](https://github.com/Laratypes/Laratype/issues/104); [contract.md › Contract folder tree](./contract.md#contract-folder-tree)).
- `Env.get(key, defaultVal)` reads `process.env` with no validation ([`environ/Env.ts` @ 256a743](https://github.com/Laratypes/Laratype/blob/256a7432bb24d6812e4b0903cd1d6528b0607fdf/packages/support/src/environ/Env.ts#L3-L8)).

| Section | Status |
|---|---|
| [Config files and config()](#config-files-and-config) | merged ([#405](https://github.com/Laratypes/Laratype/pull/405) @ 77abca22); a reserved key below an `unknown` level proposed: PR [#430](https://github.com/Laratypes/Laratype/pull/430) @ df353f31 |
| [Environment validation](#environment-validation) | merged ([#405](https://github.com/Laratypes/Laratype/pull/405) @ 77abca22); the env file order and the shared guard proposed: PR [#430](https://github.com/Laratypes/Laratype/pull/430) @ df353f31; the env file loaded once per app boot (`loadEnvOnce()`, also from `PassportServiceProvider`) proposed: PR [#449](https://github.com/Laratypes/Laratype/pull/449) @ 7d1941d6 (A7 [#338](https://github.com/Laratypes/Laratype/issues/338)); `.env.keys` and `.env.me` left out proposed: K4 [#314](https://github.com/Laratypes/Laratype/issues/314) @ 8b227fef |

---

## Config files and config()

### Status
merged ([PR #405](https://github.com/Laratypes/Laratype/pull/405) @ 77abca22) for K1 [#152](https://github.com/Laratypes/Laratype/issues/152); the reserved-key type below an `unknown` level is proposed: PR [#430](https://github.com/Laratypes/Laratype/pull/430) @ df353f31 (K4 [#314](https://github.com/Laratypes/Laratype/issues/314)).

### Public API
[`core/src/config.ts` @ df353f31](https://github.com/Laratypes/Laratype/blob/df353f316db74b9065818182dce72ae559ff7296/packages/core/src/config.ts), [`ConfigLoadServiceProvider.ts` @ df353f31](https://github.com/Laratypes/Laratype/blob/df353f316db74b9065818182dce72ae559ff7296/packages/support/src/config/ConfigLoadServiceProvider.ts)

```ts
// @laratype/core
export interface Register {}            // augmented by the app: { config: { <file>: typeof <file> } }
export type AppConfigs = Register extends { config: infer C } ? C : Record<string, unknown>
export type ConfigPath<T = AppConfigs> = /* every dot path of T, but a reserved key */ string
export type ConfigValue<P extends string, T = AppConfigs> = /* the value at P; undefined for a reserved key */ unknown
export const defineConfig: <const T extends object>(config: T) => T
export function config<const P extends ConfigPath>(path: P): ConfigValue<P>
/** @internal Called by ConfigLoadServiceProvider. */
export const setConfigs: (configs: Readonly<Record<string, unknown>>) => void
```

### Invariants
- **Files:** one file per area in `app/config/*.ts`, default-exporting `defineConfig({...})`. The app manifest collects them (B1, merged [#125](https://github.com/Laratypes/Laratype/issues/125)); `providers.ts` and the env file (`env.ts`) are not configs.
- **Registration (Q16):** the app types `config()` by module augmentation, the same pattern as the auth `Register` ([auth.md › Typed Register](./auth.md#typed-register)):
  ```ts
  import type database from './database'
  declare module '@laratype/core' { interface Register { config: { database: typeof database } } }
  ```
  Without a registration, any string path is accepted and the value is `unknown`, except a path that is exactly a reserved key (`constructor`), which is `undefined`.
- **Paths:** the first segment is the file name: `config('database.default')` reads `default` of `app/config/database.ts`. 0.5's single file reads as `config('config.<key>')`.
- **Typing:** `defineConfig` keeps literal values (`'mysql'`, `3306`), so driver names are typed. A path stops at arrays, functions and classes, and after 8 levels. An optional key, or a key read through an index signature, adds `| undefined`. A key that contains a dot ends a path. A key that is exactly a reserved key (`constructor`, `prototype` or `__proto__`) is never a declared path, and `ConfigValue` types a path that is exactly a reserved key as `undefined`, at any depth. A key that merely contains a reserved segment is an ordinary key: the lookup reads the whole rest of the path as a key first, so `b.constructor` can hold a value, and below a key typed `unknown` (an index signature, or an unregistered config) `ConfigValue` types it as `unknown`, not `undefined`.
- **Lookup:** at each level, the whole rest of the path as a key first, then the segment before the first dot. Own data properties are values, and so is a getter, own or inherited (`URL.host` on an instance): `ConfigPath` types a class instance's members (`config('mail.url.host')` is `string`). A getter is app code: it runs when the path reads it, and an error it throws propagates. A data property above the object (a method such as `URL.prototype.toString`, or a class's prototype constant) is never read, so `config('app.url.toString')` is `undefined` even though the type still lists it as a function leaf, like `config('mail.transport')` (an own function). The keys `constructor`, `prototype` and `__proto__` never name a value when the lookup key is exactly one of them (as a whole path or as a segment) — `ConfigPath` leaves them out and `ConfigValue` types them as `undefined` — and neither does an `Object.prototype` member. A key that contains a dot, even one that ends with a reserved segment (`'b.constructor'`), is read whole and can hold a value. A path that is not a string is a miss (`undefined`), so app code on it never runs. A key missing at run time gives `undefined`.
- **Boot:** `ConfigLoadServiceProvider` (after `EnvLoadServiceProvider`) imports `app/config/config.ts` first, fills 0.5's `Config.get()`, then imports the other config files together, in parallel, and fills the store in file order. A failing file fails the boot with the first failure in file order, not the first to settle; every other file settles before the failure is raised, so a file that never settles hangs the boot. `config()` is sync, so a config file (or a module it imports) can't call `config()` at load time. A config file must not depend on another config file at load time either: the others load in parallel, and only `config.ts` is guaranteed to load first. `app/config/config.ts` stays required.
- The store is kept on `globalThis` (`__laratype_configs`), like `HTTP_APP`, until the `@laratype` packages are real externals ([#188](https://github.com/Laratypes/Laratype/issues/188)).

### Diagnostics
- Runtime, before boot: `[@laratype/core] config('<path>') ran before the configs were loaded (ConfigLoadServiceProvider)`.
- Runtime, no config file: `app/config/config.ts not found: the app manifest has no config` (unchanged from 0.5).
- Type-only (`core/__tests__/config.test-d.ts`): an unknown path, a path into an array, a function, a class, through a dotted key, or to a reserved key fails with TS2345, the parameter type being the union of the registered paths. With the [example](./examples/config/proposed/config.ts)'s registration, `config('cache.default')` gives:
  `error TS2345: Argument of type '"cache.default"' is not assignable to parameter of type '"database" | "database.default" | "database.connections" | "database.connections.mysql" | "database.connections.mysql.host" | "database.connections.mysql.port"'.`

### Example
[`examples/config/proposed/config.ts`](./examples/config/proposed/config.ts).

### Non-goals
- No `config(path, default)` and no runtime writes (`config.set`).
- No generated registration: the app writes the `declare module` block. Generating it from the manifest is a follow-up.

### Open questions
- Resolved: the config type is registered by a `declare module` interface, like the auth `Register` (Q16, [#152](https://github.com/Laratypes/Laratype/issues/152#issuecomment-6099909669)).

### Acceptance
[#152 Done when](https://github.com/Laratypes/Laratype/issues/152)

---

## Environment validation

### Status
merged ([PR #405](https://github.com/Laratypes/Laratype/pull/405) @ 77abca22) for K1 [#152](https://github.com/Laratypes/Laratype/issues/152); the env file order and the shared `isStandardSchema` guard are proposed: PR [#430](https://github.com/Laratypes/Laratype/pull/430) @ df353f31 (K4 [#314](https://github.com/Laratypes/Laratype/issues/314)); loading the env file once per app boot (`loadEnvOnce()`, also from `PassportServiceProvider`, before every provider's `register()`) is proposed: PR [#449](https://github.com/Laratypes/Laratype/pull/449) @ 7d1941d6 (A7 [#338](https://github.com/Laratypes/Laratype/issues/338)); leaving out `.env.keys` and `.env.me` is proposed: K4 [#314](https://github.com/Laratypes/Laratype/issues/314) @ 8b227fef.

### Public API
[`core/src/env.ts` @ 7d1941d6](https://github.com/Laratypes/Laratype/blob/7d1941d6e57c7a4702976b73cab532f8709833f4/packages/core/src/env.ts), [`support/src/environ/validateEnv.ts` @ 7d1941d6](https://github.com/Laratypes/Laratype/blob/7d1941d6e57c7a4702976b73cab532f8709833f4/packages/support/src/environ/validateEnv.ts), [`support/src/environ/EnvLoadServiceProvider.ts` @ 8b227fef](https://github.com/Laratypes/Laratype/blob/8b227fefe6bcf13dc52d6f7c1b8a32cca00537df/packages/support/src/environ/EnvLoadServiceProvider.ts)

```ts
// @laratype/core
export const ENV_CONFIG_NAME = 'env'
export interface EnvDefinition<S extends StandardSchemaV1 = StandardSchemaV1> { readonly schema: S }
export const defineEnv: <S extends StandardSchemaV1>(schema: S) => EnvDefinition<S>

// @laratype/support
export const loadEnv: (projectDir?: string) => string | undefined   // the one file loaded, or undefined when nothing loads
export const loadEnvOnce: (app: Container) => void                 // once per app boot; provider order does not matter only
                                                                   // for a provider that registers after EnvLoadServiceProvider or PassportServiceProvider
export interface EnvIssue { readonly name: string; readonly message: string }
export class EnvValidationError extends Error {
  readonly name: 'EnvValidationError'
  readonly issues: ReadonlyArray<EnvIssue>
}
```

### Invariants
- **Schema:** any Standard Schema (zod 4.6.6+, valibot, arktype, ...), validated with `@laratype/contract`'s `validate`, sync or async. The guard is `@laratype/contract`'s `isStandardSchema` ([contract.md › Standard Schema types](./contract.md#standard-schema-types)): an object or callable schema whose `~standard.validate` is a function.
- **File (Q18):** `app/config/env.ts` default-exports `defineEnv(schema)`. The manifest already collects it with the configs; no build change.
- **Env file order (K4):** `loadEnv` reads one file into `process.env`, keeping the values already set, in this order: `.env`, `.env.local`, `.env.<NODE_ENV>` when `NODE_ENV` matches `^[A-Za-z0-9_-]+$` and that file exists, then the first other `.env.*` file in name order. The template names `.env.example`, `.env.sample`, `.env.template` and `.env.dist`, and `.env.vault`, `.env.keys` and `.env.me`, are never selected or loaded, whatever their case (`.env.EXAMPLE`, `.env.VAULT` included): a project that ships only these files loads nothing, and the boot goes on. They are left out by file name alone, never by content. Symbolic links are followed, and a link is judged by its own name, not by its target's. `NODE_ENV` is joined into a path only when it matches that pattern, so an empty value, or one with `/`, `\`, `..` or NUL, is ignored (the order goes on with the name-ordered fallback) and can never read a file outside the project directory. A candidate that exists but cannot be read (for example `EACCES`) fails the load with the read error, while an absent file, or one that vanished between the check and the read (`ENOENT`), loads nothing, and a directory named `.env` is skipped because only regular files are candidates. dotenv runs as `configDotenv()` with `path`, `quiet: true`, `override: false`, `debug: false`, `encoding: 'utf8'` and `fast: false`: the `DOTENV_*` and `DOTENV_CONFIG_*` variables cannot change those options, `DOTENV_KEY` is ignored, and nothing is printed.
- **Boot:** `EnvLoadServiceProvider.register()` calls `loadEnvOnce(app)`, which loads the env file (the order above) with or without an app manifest — a CLI helper or a unit test still gets its `.env` — once per app boot; the kernel's provider list (`bootstrap.register()`) puts this provider first, and `bootProviders()` awaits each `register()` in list order, so in that list it runs before every other provider's `register()`. `PassportServiceProvider.register()` calls the same `loadEnvOnce(app)` before it imports `app/config/auth.ts` (which reads `Env.get()`), so a provider list that puts it before `EnvLoadServiceProvider` still boots with the values. Provider order does not matter only for a provider whose `register()` runs after `EnvLoadServiceProvider`'s or `PassportServiceProvider`'s: one registered before both sees `process.env` without the file's values. The marker on the app container makes the second call a no-op, and a new container (a dev restart) loads the file again. An existing env file that cannot be read (for example `EACCES`) fails the load with the read error, and so do `sauf types:generate` and `sauf dev`; an absent file, or one that vanished between the check and the read (`ENOENT`), loads nothing and the boot goes on. `EnvLoadServiceProvider.boot()` then validates a copy of `process.env` with the schema, before any config file loads. `app/config/auth.ts` is read before that validation, so a value it reads has not been validated yet, but an invalid env still fails the boot ([auth.md › Guards in the container](./auth.md#guards-in-the-container)). An app without `env.ts`, or without a manifest, is not validated; a manifest with a scan error still fails the boot. The schema's output is not written back: `process.env` keeps its strings.
- **Error (Q19):** an invalid env throws one `EnvValidationError` listing every failing variable once (its name + a fixed message), and boot fails. The vendor issues are not kept.
- **Values are never printed:** a failing line prints the variable's name — the issue's first path segment — and `does not match the schema`; it never prints a value, and no text from the schema is printed. A schema transforms its input before a check (lowercase, `decodeURIComponent`, base64) and a validator then quotes that transformed value, which no redaction of the raw env value can catch, so no validator text is trusted. An error the schema throws (a transform's `new URL(value)`) is replaced by one that withholds its name and message and has no `cause`. The printed name is the issue's first path segment (`path[0]`, and `path[0].key` when the segment is an object) — the only schema-derived text printed; a dotted name (`db.password`) is one variable name. A path is app data, not env data, but a schema that re-keys by a value (`path: [value]`) would print that value, so the name is printed only when it is a variable of the environment, or a name the schema declares: a key of the issues it reports for an empty object, which holds no env value (a missing variable). Any other path, and issues with no path, share the `(environment)` line.
- **Breaking change (0.5):** an `app/config/env.ts` that is a plain 0.5 config (a default-exported object, not `defineEnv(schema)`) no longer boots: that file is the env file (Q18), so `EnvLoadServiceProvider` throws `TypeError: ... must default-export defineEnv(schema) (a 0.5 config named env: rename the file, e.g. app/config/environment.ts)`. Migration: rename the file, for example to `app/config/environment.ts`; the manifest collects it as a config, and the app adds it to the config `declare module` to type `config('environment.<key>')`.

### Diagnostics
- Runtime, invalid env:
  ```
  [@laratype/support] Invalid environment (app/config/env.ts), <n> failing:
  - <NAME>: does not match the schema
  ```
  `<n>` is the number of failing variables, plus the `(environment)` line when issues have no path; a name is listed once however many of its checks failed.
- Runtime, the schema throws: `[@laratype/support] the schema of app/config/env.ts threw while validating the environment; the error is withheld since it may hold a value`.
- Runtime, `env.ts` without `defineEnv`: `TypeError: [@laratype/support] app/config/env.ts must default-export defineEnv(schema) (a 0.5 config named env: rename the file, e.g. app/config/environment.ts)`.
- Runtime, not a schema: `TypeError: [@laratype/core] defineEnv(schema): schema must be a Standard Schema (zod 4.6.6+, valibot, arktype, ...)`.
- Type-only (`core/__tests__/config.test-d.ts`), a value that is not a Standard Schema:
  - `defineEnv({ PORT: 'number' })`: `error TS2353: Object literal may only specify known properties, and 'PORT' does not exist in type 'StandardSchemaV1<unknown, unknown>'.`
  - `defineEnv((value: unknown) => value)`: `error TS2345: Argument of type '(value: unknown) => unknown' is not assignable to parameter of type 'StandardSchemaV1<unknown, unknown>'.`

### Example
[`examples/config/proposed/config.ts`](./examples/config/proposed/config.ts).

### Non-goals
- No typed accessor for the validated env, and no writing defaults or coerced values back to `process.env` (follow-up).

### Open questions
- Resolved: `defineEnv` lives in `app/config/env.ts`, which the manifest loads (Q18, [#152](https://github.com/Laratypes/Laratype/issues/152#issuecomment-6099909669)).
- Resolved: an invalid env lists every failing variable and fails boot; values are never printed (Q19, [#152](https://github.com/Laratypes/Laratype/issues/152#issuecomment-6099909669)).
- Resolved: there is no allow-list of non-secret ambient variables (`NODE_ENV`, `APP_ENV`) that would get their schema text printed. Schema text can quote any value (another variable's, a transformed one), so every variable keeps the fixed message (K4 [#314](https://github.com/Laratypes/Laratype/issues/314)).

### Acceptance
[#152 Done when](https://github.com/Laratypes/Laratype/issues/152); [#338 Done when](https://github.com/Laratypes/Laratype/issues/338) for loading the env file once per app boot, before every `register()` (A7).
