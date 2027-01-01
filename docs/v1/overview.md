---
area: overview
packages: ["@laratype/contract", "@laratype/core", "@laratype/client", "@laratype/http", "@laratype/validation", "@laratype/database", "@laratype/auth", "sauf"]
issues: [83, 84, 85, 86, 87, 88, 125]
verified-against: Laratype@d70daa7 (+ 256a743 for Project structure)
last-verified: 2026-10-09
---

# Laratype v1: overview

The v1 redesign keeps Laravel's ergonomics (route files, FormRequest, Resources, Policies, facades, `sauf make:*`) and adds NestJS structure (a DI container, an explicit request pipeline) with types carried end to end. Tracking: [#83](https://github.com/Laratypes/Laratype/issues/83).

This file holds what every area shares: principles, the package graph, the project structure, cross-cutting rules and the decision log. Each area's API is specified in its own file (table below). How to read a spec (Status values, section skeleton, examples) is in [README.md](./README.md).

## Areas

| Area | Spec | Packages | Issues |
|---|---|---|---|
| Contract | [contract.md](./contract.md) | `@laratype/contract` | C1–C6 (#89–#94) |
| DI | [di.md](./di.md) | `@laratype/core`, `sauf` (transform), `@laratype/support` (ServiceProvider) | D1–D8 (#96–#100, #112–#115), T1–T5 (#101–#103, #116, #158), K2 (#153) |
| Config | [config.md](./config.md) | `@laratype/core`, `@laratype/support` (boot) | K1 (#152) |
| Client | [client.md](./client.md) | `@laratype/client` | CL1–CL6 (#109, #110, #124, #140, #141, #159) |
| Validation | [validation.md](./validation.md) | `@laratype/validation` | H3 (#106), H10 (#137) |
| HTTP | [http.md](./http.md) | `@laratype/http` | H1–H16, X3 (#157) |
| Build | [build.md](./build.md) | `sauf` | B1–B16 |
| CLI | [cli.md](./cli.md) | `sauf` | E2 (#134), command list |
| Auth | [auth.md](./auth.md) (skeleton) | `@laratype/auth` | A1–A4 (#119–#121, #151) |
| Typegen | [typegen.md](./typegen.md) | `sauf`, typegen | G1–G4 (#133, #142–#144) |
| Database | [database.md](./database.md) (placeholder; TypeORM decided in S5 #88) | `@laratype/database` | DB1–DB6 (#145–#150) |
| Services | [services.md](./services.md) | `@laratype/core` (Manager), `console`, `log`, `cache`, `storage`, `queue`, `mail`, `i18n`, `schedule`, `broadcast` | F1–F2 (#160, #161), EV1 (#165), CA1 (#166), I1 (#167), ST1 (#168), Q1–Q2 (#169, #175), ML1 (#170), SC1 (#171), PR1 (#176), BR1–BR2 (#177, #178) |
| View | [view.md](./view.md) | `sauf`, `@laratype/contract` | VW1–VW3 (#174, #181, #182) |

## Principles

Status: decided ([#83](https://github.com/Laratypes/Laratype/issues/83) "Key decisions"; S1/S2 in [DECISIONS-S1-S2.md](https://github.com/Laratypes/Laratype/blob/4c558fd553cbf1c909e2ef71715d289ca003f4c0/spikes/v1/DECISIONS-S1-S2.md) on #197; S3 in [FINDINGS.md](https://github.com/Laratypes/Laratype/blob/bddc5d8c56c18c2bced6594e87c5b757ba3709c3/spikes/v1/s3-di/FINDINGS.md) on #183).

1. **Contract first. Schemas are runtime values.** An endpoint is a runtime object that holds [Standard Schema](https://standardschema.dev) schemas (zod 4.6.6+, valibot, arktype). The same object drives runtime validation, handler types, the FE client, OpenAPI and Detective (G4 [#144](https://github.com/Laratypes/Laratype/issues/144)). Types are inferred from schemas, never from decorators. The contract also declares capabilities (`auth`, `authorize`, `throttle`, `throws`), and the framework derives its errors from them ([contract.md › Capabilities and derived errors](./contract.md#capabilities-and-derived-errors)).
2. **Decorators are for DI and the ORM only, never for API types.** TS decorators cannot change types. Routes, validation and responses are declared in contracts. Decorators are used for `@Inject(token)`, for `@Injectable({ scope })` when the default scope is wrong, and for ORM entities.
3. **Constructor DI without mandatory decorators.** A build transform (oxc, before SWC) emits dependency thunks for every class with an own constructor. Concrete classes autowire, while interfaces and primitives need a token.
4. **The FE never imports server code.** The FE imports only contracts: the generated `appApi` (`$api`, `.laratype/api/index.gen.ts`) or a contract file from the [folder tree](./contract.md#contract-folder-tree), never `typeof routes` (S2). `@laratype/contract` and `@laratype/client` are browser-safe.
5. **The controller declares, the route proves.** Handlers are class methods annotated with `Ctx<typeof endpoint, Requires>`. The route (middleware + `.bind()`) proves those requirements at `r.contract()` with a conditional-type check (S1, option A).
6. **One build pipeline.** `sauf dev`, `sauf build` and tests share one plugin chain: manifest → di → swc → alias.
7. **Clean break.** v1 is a redesign with breaking changes. Migration from 0.5 is tracked in K3 [#154](https://github.com/Laratypes/Laratype/issues/154).

## Package graph

Status column: `merged @ <sha>` | `proposed: PR #N @ <head sha>` | `planned → #N`. "0.5" means 0.5.x code that v1 will replace or port.

| Package | Role in v1 | Status | Depends on (v1) |
|---|---|---|---|
| `@laratype/contract` | `endpoint`, path params, error catalog, Standard Schema types; capabilities and derived errors (planned → #228) | merged @ d70daa7 (C1/C2/C4); C3 merged @ 883a8e2; C5 merged @ e2eac4b | none (browser-safe, no `node:*`) |
| `@laratype/core` | DI container, tokens, deps registry | D1 merged @ cfa85c3; D2 merged @ 36ba917 | none |
| `@laratype/client` | `createClient(appApi)` | scaffold merged @ d70daa7; `createClient` merged (#109); result union merged (#110) | `@laratype/contract` only |
| `@laratype/client-query` | `createQueryApi(api)`: TanStack Query keys, query and mutation options | proposed: [#141](https://github.com/Laratypes/Laratype/issues/141) (CL5) | `@laratype/client` (types); no runtime dependency |
| `@laratype/support` | `ServiceProvider` lifecycle (and 0.5 helpers) | 0.5; ServiceProvider v2 merged @ 468c2ec | `@laratype/core` |
| `sauf` | CLI, dev server, the `laratype:di` transform | 0.5; transform core merged @ 8dc389b, abstract-class flag merged (#101); Vite wiring in `sauf dev` merged (#102) | `@laratype/core` (runtime helper) |
| `@laratype/http` | Router v2, pipeline, controllers, `Ctx` | 0.5; Router v2 merged ([#104](https://github.com/Laratypes/Laratype/issues/104)), controllers and route proof merged ([#105](https://github.com/Laratypes/Laratype/issues/105)), request pipeline proposed: PR [#301](https://github.com/Laratypes/Laratype/pull/301) @ 4ea9155 | contract, core |
| `@laratype/validation` | FormRequest v2 on Standard Schema | 0.5; v1 FormRequest proposed: #137 @ 2d2573c4 | contract |
| `@laratype/auth` | Guards, typed `Register`, policies | 0.5; guards in the container proposed: PR #330 @ 699f1f8 (#151); v1 planned → #119, #120, #121 | core, http |
| `@laratype/database` | Eloquent-like Model | 0.5 (TypeORM); v1 planned → #145–#150 (TypeORM, S5 #88) | core |
| typegen (replaces `@laratype/ts-gen`) | `sauf types:generate` (`api.ts`) and `sauf openapi:generate` (OpenAPI) | `types:generate` merged ([#133](https://github.com/Laratypes/Laratype/issues/133)); OpenAPI proposed: PR [#399](https://github.com/Laratypes/Laratype/pull/399) @ b4418032 ([#143](https://github.com/Laratypes/Laratype/issues/143)) | contract |
| `laratype` | Kernel / `Serve` | 0.5; container boot merged @ 468c2ec | core, support |

The 0.5 packages `console`, `log`, `mail`, `i18n`, `schedule`, `broadcast` and `storage` are ported or built in M3/M4, together with the new `cache` and `queue` packages. They are specified in [services.md](./services.md). On master, `mail`, `i18n`, `schedule`, `broadcast` and `storage` contain only `package.json`.

### Invariants
- `@laratype/contract` compiles with `lib: [ES2022, DOM]` and `types: []`. This is enforced by `packages/contract/__tests__/typecheck.test.ts` ("src is browser-safe").
- `@laratype/client` imports only `@laratype/contract`. The FE bundle budget is under 5 kB gzip for the runtime of `@laratype/client` + `@laratype/contract`, excluding the user-chosen schema library (B8 [#132](https://github.com/Laratypes/Laratype/issues/132)).
- `@laratype/core` has no dependency on HTTP. The Hono app enters the container as a binding (`HTTP_APP`, see [di.md](./di.md#serviceprovider-v2-and-kernel-boot)).

## Project structure

### Status
Discovery merged ([#125](https://github.com/Laratypes/Laratype/issues/125), B1): the manifest reads both this layout and the 0.5 one. `examples/basic` is on this layout (E3 [#135](https://github.com/Laratypes/Laratype/issues/135)): controllers, middleware and resources under `app/http/` (its 0.5 request classes were replaced by contract body schemas), models, policies, providers and services under `app/`, and factories and seeders under `database/`. Dropping the 0.5 paths and `getAppPath()` is follow-up [#419](https://github.com/Laratypes/Laratype/issues/419). The layout comes from the "Added to scope" comment on DOC8 [#219](https://github.com/Laratypes/Laratype/issues/219).

### Design (non-binding)
```
app/
  api/              contract folder tree, the only folder the FE imports (contract.md › Contract folder tree)
    users.ts        /api/users
    users/
      [user]/
        _scope.ts   folder scope
        posts.ts    /api/users/:user/posts
  http/
    controllers/
    middleware/
    requests/
    resources/
  console/
    commands/       class commands (services.md › Console commands)
  models/
  policies/
  providers/
  modules/          optional (K2, di.md › Modules)
  routes/
    api.ts
    channels.ts     broadcast channels (services.md › Broadcasting server)
    console.ts
  config/*.ts       (K1, config.md)
database/
  migrations/
  factories/
  seeders/
lang/
  {locale}/*.ts     translations (services.md › Localization)
public/             static files (view.md › Serving a Vite SPA)
resources/
  js/app.ts         frontend entry (view.md › Serving a Vite SPA)
```
- **Generated:** `sauf dev` and `sauf types:generate` write `$types.d.ts` per contract folder under `.laratype/types/`, `models.d.ts` (the app's `Register['models']`, H14 [#163](https://github.com/Laratypes/Laratype/issues/163)) next to them, and the runtime module `.laratype/api/index.gen.ts` (`appApi`, imported as `$api`) ([typegen.md](./typegen.md#sauf-typesgenerate)).
- **Discovery:** the app manifest (B1, merged [#125](https://github.com/Laratypes/Laratype/issues/125); `virtual:laratype/app` in dev, `dist/app.manifest.js` in production) lists providers, configs, routes, commands, models, migrations, seeders, factories, modules and lang, each loaded lazily through a static specifier. It replaces runtime path discovery ([build.md › Plugin chain](./build.md#plugin-chain)).
- **0.5 layout:** other apps keep their classes under `app/src/` (for example `app/src/http/controllers/`, `app/src/providers/`) and their factories and seeders under `app/database/`; `examples/basic` used those paths until E3 [#135](https://github.com/Laratypes/Laratype/issues/135) moved it. Dropping the 0.5 paths and `getAppPath()` is follow-up [#419](https://github.com/Laratypes/Laratype/issues/419).

### Open questions
- Resolved: Laravel layout. `lang/`, `public/` and `resources/js/app.ts` sit at the project root, and `app/routes/channels.ts` sits next to `api.ts` ([#125](https://github.com/Laratypes/Laratype/issues/125), [#167](https://github.com/Laratypes/Laratype/issues/167), [#174](https://github.com/Laratypes/Laratype/issues/174), [#177](https://github.com/Laratypes/Laratype/issues/177)).

### Acceptance
[#125 Done when](https://github.com/Laratypes/Laratype/issues/125)

## Cross-cutting rules

| Rule | Why | Status / source |
|---|---|---|
| App code uses `import type` for type-only imports (`verbatimModuleSyntax: true`) | An interface imported as a value breaks DI differently in each environment: a Node ESM link error, a `vite build` "is not exported" error, or a `sauf dev` resolve-time `DiError`. Only TS1484 catches it consistently. | S3 condition 1 ([#86](https://github.com/Laratypes/Laratype/issues/86)). Enabled repo-wide by B11 [#185](https://github.com/Laratypes/Laratype/issues/185), merged @ f66eafd. |
| Keep SWC `decoratorMetadata: true` | TypeORM's bare `@Column()` needs `design:type`, and throws `ColumnTypeUndefinedError` without it | S3 condition 2. TypeORM stays for v1 (S5 [#88](https://github.com/Laratypes/Laratype/issues/88)), so the rule stays |
| Consumers need TypeScript ≥ 5.4 | `Endpoint.response()` uses `NoInfer` in emitted `.d.ts` files | `@laratype/contract` peer dep `typescript >=5.4` (optional) |
| Apps and FEs using contract types need `strictNullChecks` | Without it the contract checks report false errors (`.authorize() needs auth`) | [contract.md](./contract.md) package-level invariants; `sauf types:generate` refuses a tsconfig without it |
| Docs and stubs write `import * as z from "zod"` | With zod 4, `import { z }` defeats tree-shaking (47.1 vs 16.0 KiB gzip FE entry) | S2 ([#85](https://github.com/Laratypes/Laratype/issues/85)) |
| Zod 4 coerce in contracts: `z.coerce.number<number>()` | Plain `z.coerce.number()` has input type `unknown`, so client query types become `unknown` | S2 finding for C3 |
| The FE type is `AppApi = typeof appApi`, from the generated `$api` module (`.laratype/api/index.gen.ts`, merged [#133](https://github.com/Laratypes/Laratype/issues/133)). `AppRouter` is retired. | `typeof routes` pulls server files into the FE program (8 in the S2 fixture) | S2; fixture `fe/bad.ts` (merged @ e2eac4b) |

## Decision log

| # | Decision | Outcome | Record |
|---|---|---|---|
| S1 | Controller handler typing | **Option A:** class methods with an explicit `Ctx<E, Requires>` annotation; `implements ControllerOf<typeof c>` is optional. The route proves requirements at `r.contract()` using `[Provided] extends [Param]`. Option B (`action()`) is deferred. | [#84](https://github.com/Laratypes/Laratype/issues/84), [DECISIONS-S1-S2.md §S1](https://github.com/Laratypes/Laratype/blob/4c558fd553cbf1c909e2ef71715d289ca003f4c0/spikes/v1/DECISIONS-S1-S2.md#s1-84-decision). Code: merged ([#105](https://github.com/Laratypes/Laratype/issues/105), H2a + H2b) |
| S2 | FE API surface and client runtime | **FE imports contracts only** (`defineApi`). **Monorepo:** (a) `createClient(appApi)` by default; (c) a generated slim manifest as an opt-in. **Separate repo:** (c) `sauf types:generate` writes `api.ts` (`AppApi` + manifest). The named call style `api.users.show()` is primary; the path style is type-only (CL4). | [#85](https://github.com/Laratypes/Laratype/issues/85), [DECISIONS-S1-S2.md §S2](https://github.com/Laratypes/Laratype/blob/4c558fd553cbf1c909e2ef71715d289ca003f4c0/spikes/v1/DECISIONS-S1-S2.md#s2-85-decision) |
| S3 | Constructor DI metadata transform | **GO**, with 3 conditions: `verbatimModuleSyntax`, keep `decoratorMetadata`, keep runtime diagnostics. Output: `__laratype_deps(Cls, [slots], { params, optional })`. Cost: about 0.3 ms warm for 43 files. | [#86](https://github.com/Laratypes/Laratype/issues/86) (closed), [FINDINGS.md](https://github.com/Laratypes/Laratype/blob/bddc5d8c56c18c2bced6594e87c5b757ba3709c3/spikes/v1/s3-di/FINDINGS.md) |
| S4 | Package scaffold | `contract`, `core` and `client` exist and build (ESM/CJS + d.ts). The zod catalog is `^3.25`. | [#87](https://github.com/Laratypes/Laratype/issues/87) (closed), merged in 037b6d5 |
| S5 | ORM for v1 | **TypeORM stays for v1** (2026-10-29). The 0.5 `Model`, factories and seeders are TypeORM, migrations run on its `DataSource`, DB1–DB6 build on them, and the auth guard already reads TypeORM metadata (`ModelManagement`). Not adopted: the alternative typed query builder. Given up: column-level typing of `where` and `select`. v1 limits the cost with the typed `Model` statics of DB1 and with `BindableModel` ([#347](https://github.com/Laratypes/Laratype/pull/347)), which names no ORM. H14 (#163) and DB1–DB6 are unblocked. | [#88](https://github.com/Laratypes/Laratype/issues/88), [#347](https://github.com/Laratypes/Laratype/pull/347) (step 1) |

| E | Errors from contract capabilities (E3–E13) | **The contract declares capabilities** (`auth`, `authorize`, `throttle`, `throws`) and the framework derives 401/403/404/422/429 from them. Domain errors use `defineError(status, code, body?)`, are thrown at any depth and are declared with `throws`. Contracts live in a folder tree (`app/api/users/[user]/posts.ts` → `/api/users/:user/posts`), with `_scope.ts` folder scopes. Server wiring: `Route.api(appApi, ...)`, `r.scope()`, `r.contract(c, Ctrl, { policy, endpoints })`. `.errors()`, `fail()` and `ErrorReply` are superseded. | [#230](https://github.com/Laratypes/Laratype/issues/230) (spec), [#228](https://github.com/Laratypes/Laratype/issues/228) (contract package). Server: [#104](https://github.com/Laratypes/Laratype/issues/104), [#105](https://github.com/Laratypes/Laratype/issues/105), [#108](https://github.com/Laratypes/Laratype/issues/108), [#120](https://github.com/Laratypes/Laratype/issues/120), [#121](https://github.com/Laratypes/Laratype/issues/121), [#157](https://github.com/Laratypes/Laratype/issues/157), [#229](https://github.com/Laratypes/Laratype/issues/229) |

Later rulings (recorded here because they settle conflicting wording in older sources):

- **`ControllerOf<C>`** is the name of the optional controller interface. `Implement<>` is stale.
- **Scopes:** `singleton`, `request` and `transient`. "scoped" is an old word for `request`.
- **DI transform output:** the T1 shape `__laratype_deps(Cls, [thunk | { unresolved, index }], { params, optional })` is canonical. See [di.md](./di.md#di-transform).

## Non-goals (v1)
- Decorator-based route, validation or response declarations (Nest-style `@Get()` / `@Body()`).
- Inferring FE types from server route files.
- Edge platforms beyond node, bun and vercel before M4 (X2 [#156](https://github.com/Laratypes/Laratype/issues/156)).
