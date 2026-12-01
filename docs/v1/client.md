---
area: client
packages: ["@laratype/client", "@laratype/client-query"]
issues: [85, 109, 110, 124, 132, 133, 140, 141, 159, 228, 255, 259, 315, 326]
verified-against: Laratype@d70daa7
last-verified: 2026-10-15
---

# Client (`@laratype/client`)

The typed FE client is driven by contracts. `createClient` (CL1) and the result union (CL2) are merged; the other sections are decided (S2) or planned. Signatures quoted from the S2 spike are a non-binding reference, not a spec.

Decision record: S2 [#85](https://github.com/Laratypes/Laratype/issues/85), [DECISIONS-S1-S2.md §S2](https://github.com/Laratypes/Laratype/blob/4c558fd553cbf1c909e2ef71715d289ca003f4c0/spikes/v1/DECISIONS-S1-S2.md#s2-85-decision). Spike prototypes: `spikes/v1/s2-api/client/*` on PR #197 @ 4c558fd. The type side the client consumes (`ApiTypes`, `EndpointShape`, `ApiShape`) is in [contract.md › API type projection](./contract.md#api-type-projection).

| Section | Status |
|---|---|
| [Package scaffold](#package-scaffold) | merged @ d70daa7 |
| [FE import rule](#fe-import-rule) | decided (S2 #85); enforced by C5 fixtures, merged @ e2eac4b; generated entry merged ([#228](https://github.com/Laratypes/Laratype/issues/228), [#133](https://github.com/Laratypes/Laratype/issues/133)) |
| [createClient](#createclient) | merged ([#109](https://github.com/Laratypes/Laratype/issues/109)); `joinPath` separator and same-origin check proposed: PR [#285](https://github.com/Laratypes/Laratype/pull/285) @ a712b84; JSON-safe request input and provided headers proposed: PR [#311](https://github.com/Laratypes/Laratype/pull/311) @ 5673167; input detection by the `defineApi` root brand proposed: PR [#310](https://github.com/Laratypes/Laratype/pull/310) @ cb9a5fe; `redirect` option and outcomes proposed: PR [#332](https://github.com/Laratypes/Laratype/pull/332) @ 789f0fb (CL9 [#315](https://github.com/Laratypes/Laratype/issues/315)); manifest overloads take `ManifestClientOptions` proposed: PR [#390](https://github.com/Laratypes/Laratype/pull/390) @ da9cbbcc (CL6 [#159](https://github.com/Laratypes/Laratype/issues/159)); the one shared origin rule and the `baseUrl` split memo proposed: PR [#401](https://github.com/Laratypes/Laratype/pull/401) @ 61e6da36 (C11 [#293](https://github.com/Laratypes/Laratype/issues/293)); the manifest's status/body/error fields and their validation proposed: PR [#402](https://github.com/Laratypes/Laratype/pull/402) @ 6042bd34 (CL8 [#259](https://github.com/Laratypes/Laratype/issues/259)); the snapshot `headers` value, the overload split and the `toJSON` body type proposed: PR [#425](https://github.com/Laratypes/Laratype/pull/425) @ 3b7c846c (CL9 [#315](https://github.com/Laratypes/Laratype/issues/315), CL10 [#326](https://github.com/Laratypes/Laratype/issues/326)) |
| [Result union](#result-union) | merged ([#110](https://github.com/Laratypes/Laratype/issues/110)); redirect outcomes proposed: PR [#332](https://github.com/Laratypes/Laratype/pull/332) @ 789f0fb (CL9 [#315](https://github.com/Laratypes/Laratype/issues/315)); the manifest route fields proposed: PR [#402](https://github.com/Laratypes/Laratype/pull/402) @ 6042bd34 (CL8 [#259](https://github.com/Laratypes/Laratype/issues/259)) |
| [Options and hooks](#options-and-hooks) | proposed: PR [#302](https://github.com/Laratypes/Laratype/pull/302) @ f68de49 ([#124](https://github.com/Laratypes/Laratype/issues/124)); `redirect` option proposed: PR [#332](https://github.com/Laratypes/Laratype/pull/332) @ 789f0fb (CL9 [#315](https://github.com/Laratypes/Laratype/issues/315)); the hook receivers, the preflight and the abort reason fallback proposed: PR [#425](https://github.com/Laratypes/Laratype/pull/425) @ 3b7c846c (CL9 [#315](https://github.com/Laratypes/Laratype/issues/315)) |
| [Path-style calls](#path-style-calls) | proposed: PR [#389](https://github.com/Laratypes/Laratype/pull/389) @ 3ec3396 ([#140](https://github.com/Laratypes/Laratype/issues/140)); `validateResponses` refused at compile time and at `createPathClient`: PR [#390](https://github.com/Laratypes/Laratype/pull/390) @ da9cbbcc (CL6 [#159](https://github.com/Laratypes/Laratype/issues/159)) |
| [Separate-repo FE (generated manifest)](#separate-repo-fe-generated-manifest) | merged ([#133](https://github.com/Laratypes/Laratype/issues/133)); `createClient(manifest)` merged ([#109](https://github.com/Laratypes/Laratype/issues/109)); the manifest route fields and their validation proposed: PR [#402](https://github.com/Laratypes/Laratype/pull/402) @ 6042bd34 (CL8 [#259](https://github.com/Laratypes/Laratype/issues/259)) |
| [Bundle budget](#bundle-budget) | planned → #132 |
| [TanStack Query adapter](#tanstack-query-adapter) | proposed: PR [#436](https://github.com/Laratypes/Laratype/pull/436) @ 9a5beb50 ([#141](https://github.com/Laratypes/Laratype/issues/141), CL5) |
| [Dev-mode response validation](#dev-mode-response-validation) | proposed: PR [#390](https://github.com/Laratypes/Laratype/pull/390) @ da9cbbcc ([#159](https://github.com/Laratypes/Laratype/issues/159)) |

---

## Package scaffold

### Status
merged @ d70daa7 (S4 [#87](https://github.com/Laratypes/Laratype/issues/87)).

### Public API
[`client/src/index.ts` @ d70daa7](https://github.com/Laratypes/Laratype/blob/d70daa77bfceeb99bba44938431535908784a9ce/packages/client/src/index.ts)

```ts
export const PACKAGE_NAME = '@laratype/client' as const
```

### Invariants
- The package's only `@laratype/*` dependency will be `@laratype/contract`. It must stay browser-safe (no `node:*`).

### Diagnostics
None.

### Example
None yet.

### Non-goals
- No server code. No schema library as a dependency (the user chooses it).

### Open questions
- None recorded.

### Acceptance
[#87 Done when](https://github.com/Laratypes/Laratype/issues/87)

---

## FE import rule

### Status
Decided by S2 ([#85](https://github.com/Laratypes/Laratype/issues/85)). Enforced by the C5 FE fixtures, merged @ e2eac4b (`packages/contract/__tests__/fixtures/fe/*`, compiled with `types: []` and the DOM lib). The entry module is the generated `appApi`, merged ([#228](https://github.com/Laratypes/Laratype/issues/228), [#133](https://github.com/Laratypes/Laratype/issues/133)): the FE imports it from `$api` (`.laratype/api/index.gen.ts`) or imports a contract file from the [folder tree](./contract.md#contract-folder-tree). The rule itself (contracts only, never server code) is unchanged.

### Public API
None of its own. The FE entry is `.laratype/api/index.gen.ts`, written by `sauf types:generate` and imported as `$api`:

```ts
export const appApi = defineApi({ 'users': { contract, path, scopes }, 'users.posts': { ... } })   // see contract.md › defineApi
export type AppApi = typeof appApi
```

### Invariants
- The FE imports **only** `$api` (`appApi` / `AppApi`) or contract files, never `typeof routes`. In the S2 fixture, `tsc --listFilesOnly` loads 0 server files this way and 8 through `typeof routes`.
- `AppRouter` is retired. The FE type is `AppApi`, projected with `ApiTypes<AppApi>`.
- Contracts and docs write `import * as z from "zod"` (tree-shaking) and `z.coerce.number<number>()` with zod 4.
- FEs need TypeScript ≥ 5.4 (the contract types use `NoInfer`). `@laratype/client` declares it as an optional peer (`>=5.4`), so a JS-only or bundler-only install gets no missing-peer warning.
- FEs need `strictNullChecks`, as every consumer of the contract types does ([contract.md](./contract.md)).

### Diagnostics
- The negative-control fixture `fe/bad.ts` (C5, merged @ e2eac4b) shows the anti-pattern: importing the type from server routes pulls server files into the FE program.

### Example
[`examples/contract/proposed/contracts.ts`](./examples/contract/proposed/contracts.ts) (`AppApi`, `ApiTypes`).

### Non-goals
- No FE type inference from controllers or routes.

### Open questions
- None recorded.

### Acceptance
[#85](https://github.com/Laratypes/Laratype/issues/85) (decision) · [#93 Done when](https://github.com/Laratypes/Laratype/issues/93)

---

## createClient

### Status
merged ([#109](https://github.com/Laratypes/Laratype/issues/109)). Calls resolve to the [result union](#result-union), merged ([#110](https://github.com/Laratypes/Laratype/issues/110)). The `joinPath` separator and the same-origin route path check (C9 [#257](https://github.com/Laratypes/Laratype/issues/257)) are proposed: PR [#285](https://github.com/Laratypes/Laratype/pull/285) @ a712b84. The JSON-safe request input and the headers `options.headers` provides (CL7 [#255](https://github.com/Laratypes/Laratype/issues/255)) are proposed: PR [#311](https://github.com/Laratypes/Laratype/pull/311) @ 5673167. The `redirect` option and the redirect outcomes of a call (CL9 [#315](https://github.com/Laratypes/Laratype/issues/315)) are proposed: PR [#332](https://github.com/Laratypes/Laratype/pull/332) @ 789f0fb. The manifest overloads taking `ManifestClientOptions`, which narrows `validateResponses` to `false`, are proposed: PR [#390](https://github.com/Laratypes/Laratype/pull/390) @ da9cbbcc (CL6 [#159](https://github.com/Laratypes/Laratype/issues/159)). The same-origin check now uses the [URL builder's one origin rule](./contract.md#url-builder) instead of its own `URL` parse, and `splitBaseUrl` is memoized per client and `baseUrl` string: PR [#401](https://github.com/Laratypes/Laratype/pull/401) @ 61e6da36 (C11 [#293](https://github.com/Laratypes/Laratype/issues/293)). The manifest route fields (success status, body flag, error statuses) and the validation of every manifest route at `createClient` are proposed: PR [#402](https://github.com/Laratypes/Laratype/pull/402) @ 6042bd34 (CL8 [#259](https://github.com/Laratypes/Laratype/issues/259)). A `headers` value is now snapshotted at `createClient` (the function form stays live), the contract/node/api overloads are split so an explicit `Hd` only applies to a static `options.headers`, and a `toJSON` that may return `undefined` no longer accepts the raw value: PR [#425](https://github.com/Laratypes/Laratype/pull/425) @ 3b7c846c (CL9 [#315](https://github.com/Laratypes/Laratype/issues/315), CL10 [#326](https://github.com/Laratypes/Laratype/issues/326)).

### Public API
[`packages/client/src/client.ts`](../../packages/client/src/client.ts), [`packages/client/src/types.ts`](../../packages/client/src/types.ts)

```ts
// Hd: the type of a static options.headers (inferred; the manifest and the contract/node/api static overloads take it as a type argument)
export function createClient<T extends ApiShape<T> = never>(manifest: Manifest, options?: ManifestClientOptions): Client<T>;   // separate-repo FE
export function createClient<T extends ApiShape<T>, Hd extends HeadersInit>(manifest: Manifest, options: ManifestClientOptions<Hd> & { headers: Hd & HeaderValues }): Client<T, ProvidedHeaders<Hd>>;
export function createClient<C extends AnyContract, const Hd extends HeadersInit>(contract: C, options: ClientOptions<Hd> & { headers: Hd & HeaderValues }): ClientOf<C, ProvidedHeaders<Hd>>;
export function createClient<C extends AnyContract>(contract: C, options?: ClientOptions): ClientOf<C>;   // no headers value, or a function
export function createClient<N extends ApiNodeShape, const Hd extends HeadersInit>(node: N, options: ClientOptions<Hd> & { headers: Hd & HeaderValues }): ClientOf<N, ProvidedHeaders<Hd>>;
export function createClient<N extends ApiNodeShape>(node: N, options?: ClientOptions): ClientOf<N>;
export function createClient<A extends ApiRootShape, const Hd extends HeadersInit>(api: A, options: ClientOptions<Hd> & { headers: Hd & HeaderValues }): ClientOf<A, ProvidedHeaders<Hd>>;   // the appApi
export function createClient<A extends ApiRootShape>(api: A, options?: ClientOptions): ClientOf<A>;
export type ApiNodeShape = { readonly [API_NODE]: ApiNodeInfo };
export type ApiRootShape = { readonly [API_ROOT]: true };   // the root brand that defineApi sets

export interface ClientOptions<Hd extends HeadersInit = HeadersInit> {
  baseUrl?: string;                 // an absolute URL (https://…) or a path starting with /; default "" (same origin)
  fetch?: FetchLike;                // default: the global fetch
  headers?: Hd | (() => HeadersInit | undefined | Promise<HeadersInit | undefined>);   // a value is copied at createClient; a function is called at each call and provides no header to the types
  credentials?: RequestCredentials; redirect?: RequestRedirect; onRequest?: …; onResponse?: …      // see Options and hooks (CL3, CL9)
  validateResponses?: boolean;      // CL6 #159; ManifestClientOptions narrows it to false for the manifest
  // every option except a headers value is read from this object at each call
}
export type ManifestClientOptions<Hd extends HeadersInit = HeadersInit> = Omit<ClientOptions<Hd>, "validateResponses"> & { validateResponses?: false };
export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export type ClientOf<A, P = {}> = Client<ApiTypes<A>, P>;
export type Client<T, P = {}> = { readonly [K in keyof T]: T[K] extends EndpointShape ? EndpointCall<T[K], P> : Client<T[K], P> };
export type EndpointCall<E extends EndpointShape, P = {}>;   // (input: CallInput<E, P>) => Promise<ClientResult<E>>, input optional when nothing in it is required
export type CallInput<E extends EndpointShape, P = {}>;      // { params?, query?, body?, headers?, signal? }, see Invariants; P: the headers options.headers provides
export type ProvidedHeaders<Hd>;   // the headers an options.headers object always sends, with their values; {} for Headers, pairs or Record<string, string>
export type ResponseData<E extends EndpointShape>;   // the wire type of the response schema; undefined without one or for a declared 204 or 205
export type HeaderValues = Record<string, string>;
export interface ManifestError { readonly status: number; readonly code: string }
export interface ManifestRoute {
  readonly method: string; readonly path: string;
  readonly status?: number;                       // the declared success status; absent: any 2xx (a pre-CL8 manifest)
  readonly response?: boolean;                    // the success carries a JSON body; absent: parse a body if there is one
  readonly errors?: readonly (string | ManifestError)[];   // a string is a code with no pinned status (pre-CL8, or a status union typegen keeps wide): any 4xx/5xx
}
export type Manifest = Readonly<Record<string, ManifestRoute>>;   // the generated `manifest` of api.ts
```

```ts
import { appApi } from '$api'                       // .laratype/api/index.gen.ts
const api = createClient(appApi)                    // or createClient(appApi.users), createClient(postsContract)
const result = await api.users.posts.update({ params: { user: 1, post: 2 }, body: { title: 'Hi' } })
if (result.ok) result.data.title                     // see Result union
```

### Invariants
- **Input:** `createClient` takes exactly one of four inputs: the generated `appApi` from `$api` (`.laratype/api/index.gen.ts`), one API node (`appApi.users`), one contract file, or the generated `manifest` of api.ts for a [separate-repo FE](#separate-repo-fe-generated-manifest). The inputs are told apart by their brands, with `isApiRoot`, `isApiNode`, `isContract` and `isEndpoint` from `@laratype/contract`, never by shape ([contract.md › defineApi and route names](./contract.md#defineapi-and-route-names)): only the root that `defineApi` returns is the `appApi`, so a hand-made object such as `{ posts: appApi.users.posts }`, `{ users: appApi.users }` or `{ users: usersContract }` is rejected, at compile time and at runtime. A spread `{ ...appApi }` drops the non-enumerable brand, so it throws at runtime, but compiles: TypeScript keeps the symbol key in its type. The overloads type the same four inputs, so anything else, a single endpoint included, fails to compile. It takes the contract **values** (S2 option a), so the same schemas are available for client-side form validation. Since the [folder tree](./contract.md#contract-folder-tree), the `appApi` mode needs `sauf dev` or `sauf types:generate` to have run. A single endpoint throws `[@laratype/client] createClient: got a single endpoint; pass its contract, an API node or the appApi`, and anything else throws `[@laratype/client] createClient: expected the appApi from defineApi, an API node, a contract or the generated manifest`. Endpoints are recognized by their `Symbol.for` brand ([contract.md › Endpoint builder](./contract.md#endpoint-builder)), so a contract from another bundle or package copy works.
- **Names** follow the folder tree (`api.users.posts.update`). Name-style calls are the primary style. Each client node is frozen, has a null prototype and lists its endpoints and child nodes in definition order.
- **One source of routes:** every input is turned into flat routes (name, method, full path) and nested by route name. The `appApi`, an API node and a contract go through `apiPaths()` ([contract.md › defineApi and route names](./contract.md#defineapi-and-route-names)), the same walker behind the router's `apiRoutes()`, so names and paths match the router's. The walk re-checks each endpoint's path and GET body, so `createClient(rawContract)` refuses a forged or older-copy endpoint at `createClient`, before any call (C11 [#293](https://github.com/Laratypes/Laratype/issues/293)). It resolves no capabilities: a route's declared errors are resolved lazily, on its first 4xx or 5xx answer, and a contract whose `.authorize()` gets `auth` from a folder scope still builds on its own. An API node's names are relative to it. The manifest gives its routes directly, after `createClient` has validated them (see [Manifest](#result-union) in the result union).
- **The manifest is validated at `createClient` (CL8 [#259](https://github.com/Laratypes/Laratype/issues/259)):** the manifest and each route must be a plain object (`Object.prototype` or no prototype); a Map, Set, class instance or array is refused, and so is a route object that isn't plain. Every route field is read once into the client, so a Proxy or a getter cannot change its answer later; unknown fields are ignored, and non-enumerable and symbol keys are not route names. The method must be a known `Method`; the path must pass the contract's own path check (one leading `/`, not `//` or `/\`, no control characters); `status`, when present, an integer from 100 to 599 and 2xx; `response`, when present, a boolean and `false` for a 204/205; `errors`, when present, an array of non-empty code strings or `{ status, code }` objects (status 400–599, non-empty code, at most 1000 entries). **The key is authoritative:** the emitter writes no `name` on a route, and a hand-edited route whose own `name` differs from its key is refused, naming both. A route name without a `.`, with an empty segment or with a control character is refused. Diagnostics JSON-escape a string and cut every echoed value at 120 characters; `NaN` and `Infinity` print as themselves.
- **URLs** are the contracts' full paths (`/api/users/:user/posts/:post`), built with [`buildUrl`](./contract.md#url-builder). `baseUrl` is only the origin; it defaults to `""` (same origin) and trailing slashes are stripped. It must be an absolute URL with `://` or a path starting with `/`: anything else (`localhost:3000/api`, `api`, a protocol-relative `//host/api`) throws `[@laratype/client] createClient: baseUrl "<baseUrl>" must be an absolute URL (https://…) or a path starting with /`, and so does a query, a hash, a backslash or any whitespace or control character. `baseUrl` is parsed with `URL` once per client and `baseUrl` string (against a sentinel origin, so a path stays a path); every call with the same value reuses the split, from a small bounded cache, and a changed `options.baseUrl` is split again. The path is normalized (`/a/./b/../c` is `/a/c`) and the origin is the parsed one. An invalid URL (a bad port), credentials (`https://user:pass@…`) or a scheme other than `http`/`https` throws, at `createClient` and at a call if `options.baseUrl` is changed later. The S2 reference `baseUrl: "/api"` no longer applies. A single contract has no folder prefix, so its endpoint paths are appended to `baseUrl`, and its params are only its own. `buildUrl` fills the route path alone, then the result is joined to `baseUrl`'s path with the server's `joinPath`, so `baseUrl` is never parsed as route syntax (a `:tenant` in it stays as it is). `joinPath` always puts a `/` between the two, so a route path that doesn't start with `/` (a hand-edited manifest, a forged endpoint) can't extend the host: `':tenant/x'` with `{ tenant: '.evil.com' }` under `https://api.example.com` is `https://api.example.com/.evil.com/x`, not `https://api.example.com.evil.com/x` (#257). A path `baseUrl` and the joined pathname are checked with the [URL builder's one origin rule](./contract.md#url-builder), the same `leavesOrigin` the contract uses, not a second implementation: a path that URL parsing reads as another host (`//host/api`, `/\evil.com`, a tab or CR inside it) throws. [`buildUrl`](./contract.md#url-builder) already refuses a route path that URL parsing reads as another host (`//evil.com`, `/\evil.com`, `/<tab>/evil.com`), and under a same-origin `baseUrl` (no origin) the joined pathname is checked with the same rule, which catches a route path that only becomes another host once `/` is put before it (`<tab>/evil.com`); the call rejects with `[@laratype/client] route path "<path>" would leave the page's origin: "<joined path>"`. A route path of `/` is `baseUrl` itself (`https://host/api/users`, not `.../users/`, which strict routing answers with 404).
- **Call input** (`CallInput<E>`):
  - `params`: every param of the full path, `[x]` folder params included. Values are `string | number` and are encoded with `encodeURIComponent`. A missing required param is a type error and throws before `fetch` is called. A `/` is `%2F` by default; a regex param whose pattern needs a literal `/` (`:file{.+/.+}`) is split per segment, each segment encoded on its own, so the server reads the value whole; a top-level `|` in a pattern throws only when the split would be sent and Hono's two routers read it differently (`a|.+/.+` with `admin/all`), while a value without `/` keeps the encoded form; a split that is used rejects an empty, `.` or `..` segment, and a value the pattern rejects in both forms is sent encoded and reaches the server as one segment (a 404, not a throw). A pattern Hono cannot route (a `}` before a `/`, `:f{a{2}/x}`) throws, naming the path. A `*` wildcard segment cannot be built: `buildUrl` refuses it (a type error in its own `params`, and a throw naming the path), so a call to a route with one rejects before `fetch`; a wildcard contributes no param of its own, so a path with only one has empty typed `params` ([contract.md › URL builder](./contract.md#url-builder)).
  - `query`: the query schema input, serialized by `buildUrl`. A `Date` value (alone or in an array) is typed `Date | string`, since `buildUrl` sends it as its ISO string. `buildUrl` takes flat values only: the query itself must be a plain object of keys (a `null` prototype or any realm's `Object.prototype`, so a vm or iframe object passes), so an array, a `Map`, a `URLSearchParams`, a `Date` or a class instance rejects before `fetch` (these are refused at runtime only: the type cannot express plainness), and a schema input with a nested object is accepted by the type but rejects before `fetch` with `buildUrl`'s `query "<key>"` error, since there is no `a[b]=1` serialization. Every query value reaches the server as a string (a repeated key as an array), and converting it is the schema's job (H3, PR [#301](https://github.com/Laratypes/Laratype/pull/301)), so a number, boolean or date field needs a coercing schema (`z.coerce.number()`, `z.coerce.date()`).
  - `body`: the [JSON-safe input](#json-safe-request-input) of the body schema, sent as `JSON.stringify(body)` with `content-type: application/json` unless a `content-type` is set: the call's own `headers` win, then `options.headers`, then the `application/json` default.
  - `headers`: the headers schema input plus any `Record<string, string>`. They override `options.headers`. A schema header that `options.headers` always sends, with a value the schema accepts, is optional in every call (names compare case-insensitively): `createClient(appApi, { headers: { 'x-api-key': key } })` makes a required `x-api-key` optional. `createClient` infers the type of `options.headers` as `const` (a literal value such as `'2'` keeps its literal type, with no `as const`), and `ProvidedHeaders` keeps its literal keys that are required in every member of a union, with their value types: an optional key (also under `exactOptionalPropertyTypes`), a key in only some members, `string` or a pattern key (`` `x-${string}` ``) provides nothing, and so do a `Headers` and an array of pairs, so required schema headers stay required. A provided value the schema rejects (`'1'` for `z.literal('2')`, or any `string` for it) leaves the header required too, and so does a `headers` function ([Options and hooks](#options-and-hooks)): its headers are known only when it runs. The manifest client can't infer the headers type next to the explicit `AppApi`, so it is the second type argument of a second overload, where `options.headers` is required, must send those headers and may send others: `createClient<AppApi, { 'x-api-key': string }>(manifest, { headers: { 'x-api-key': key } })`. The type trusts `options.headers` as given at `createClient`, and so does the client: a `headers` value is read once at `createClient` and copied, so adding, changing or removing a header on that object later changes nothing; a token that changes after `createClient` needs the function form ([Options and hooks](#options-and-hooks)).
  - `signal`: an `AbortSignal`, passed to `fetch`.
  - A part is absent when the endpoint has no such schema, optional when all its keys are optional, and required otherwise. The whole input is optional when nothing in it is required.
- **Result:** a call resolves to the [result union](#result-union) and never rejects for an HTTP or network outcome. It never throws either: a configuration or programming error rejects, whether the URL cannot be built (a missing required param), the body cannot be serialized, or there is no `fetch`. A redirect is an HTTP outcome, not a rejection: under the default `redirect: "manual"` ([Options and hooks](#options-and-hooks)) a real 3xx (Node, Bun, Deno, workerd) is the unexpected result with its status and `response` set, and a browser's `opaqueredirect` is the status-0 unexpected result with `response` set; the `"error"` opt-in makes `fetch` reject (the status-0 result without `response`), except on Cloudflare Workers, where the mode itself is refused, so every call under it fails, a plain 200 included: the status-0 result, or a rejected call under `do_not_capture_async_api_throws` ([Options and hooks](#options-and-hooks)).
- **Global `fetch` vs injected `fetch`:** both get `(url, init)`, and `fetch` resolves a relative URL itself (against the document's base URL in a browser). The client checks only what would otherwise look like a network failure: a GET with a body rejects with `[@laratype/client] a GET request cannot have a body: "<path>"`, and with the global `fetch` a relative URL outside a browser (no `document` or `location`, as in Node SSR or Deno without `--location`, or a page base that doesn't resolve the URL to http(s), such as `about:blank`, `about:srcdoc`, the jsdom default, `blob:` or `data:`) rejects; set `baseUrl` to an absolute URL, or pass `fetch`. An injected `fetch` is not guarded, since it may resolve relative URLs itself. A synchronous throw from `fetch`, global or injected, rejects the call; only a rejected promise is the status-0 result.
- <a id="json-safe-request-input"></a>**JSON-safe request input** (#255): the server validates the parsed JSON body ([validation.md](./validation.md); H3, PR [#301](https://github.com/Laratypes/Laratype/pull/301), reads a JSON body by its media type), so the call's `body` is typed with what `JSON.stringify` carries, not the raw schema input. A value with `toJSON` is accepted as itself or as its JSON form (`Date` → `Date | string`; both send the same ISO string), unless that form is one JSON can't carry (`toJSON(): bigint`): then the value is `never` too, since `JSON.stringify` throws. When the JSON form may be `undefined` (`toJSON(): undefined`, or `string | undefined`), `JSON.stringify` can return `undefined` and send no body for a call whose type required one, so the raw value is not accepted: only the non-undefined JSON form is, and `toJSON(): undefined` is `never` (#326). A value JSON can't carry is `never`, so passing it is a type error: `bigint` (`JSON.stringify` throws), `Map` / `Set` (sent as `{}`), functions and symbols; a body that is one of them as a whole stays required, as `never`. An `undefined` array item is removed from the item type, since it is sent as `null`. Everything else is the schema input unchanged, optional keys included. The wire carries a string, so a body or query field whose handler wants a `Date` needs a schema that accepts the ISO string: `z.coerce.date<Date>()` (as `z.coerce.number<number>()` in [contract.md › Validation adapter](./contract.md#validation-adapter)); a handler that wants the ISO string itself uses `z.iso.datetime()`. A `z.date()` body field fails validation (422) for any request, since no JSON value is a `Date`; the client type can't tell it from `z.coerce.date<Date>()` (both have the input `Date`). `packages/client/__tests__/wire-input.test.ts` sends a `Date` body field and a `Date` query value to a server that validates them as validation.md specifies, and gets them back without a 422.
- **Options are live, except a `headers` value:** `baseUrl`, `fetch`, `credentials`, `redirect`, the hooks and `validateResponses` are read from the options object when each call starts, so changing one later applies to the next call. A `headers` value (an object, an array of pairs, a `Headers`) is read once at `createClient` and copied, and reading it may throw there (a getter, an invalid entry), so the headers `ProvidedHeaders` types are what every call sends; reassigning `options.headers` after `createClient` (to a value, another function, or from absent) rejects every call with `[@laratype/client] options.headers was replaced after createClient: use the headers function form, or create a new client`, while mutating a value in place is not detected; a token that changes after `createClient` (login, logout, refresh) needs the function form, `headers: () => ({ authorization: currentToken() })`, which is called at each call, or a new client.
- **Wire type** (`ResponseData`, and the error bodies): the schema output after `JSON.stringify` + `JSON.parse` (#107). `Date` → `string` (through `toJSON`). `undefined`, functions and symbols are removed from unions, and a property of only those types is dropped. A property that may be `undefined` (`x?: X` or `x: X | undefined`) is optional, since `JSON.stringify` drops it. In arrays they become `null`. A **top-level** `undefined` — an optional response schema, `z.string().optional()` — is `null`, since the server sends `null` when JSON has no text for the handler's value, so that `data` is `string | null` (H32 [#312](https://github.com/Laratypes/Laratype/issues/312)). `bigint` → `never`, `Map` / `Set` → `{}`. An endpoint without a response schema, or with a declared 204 or 205, gives `undefined`. `Jsonify` is exported by `@laratype/contract` ([API type projection](./contract.md#api-type-projection)).
- **Runtime:** no Node dependencies. It uses `fetch`, `Headers`, `Request`, `URL`, `URLSearchParams` and `DOMException` only, and the global `fetch` is read at each call, so a polyfill or a test stub installed later is used.
- The FE program loads 0 server files and 0 hono files: `packages/client/__tests__/fe.test.ts` compiles `fixtures/fe/main.ts` with its own tsconfig (`types: []`, DOM lib, not extending the repo tsconfig) and checks the program of one `tsc --listFiles` run.

### Diagnostics
- `[@laratype/client] createClient: expected the appApi from defineApi, an API node, a contract or the generated manifest`
- `[@laratype/client] createClient: got a single endpoint; pass its contract, an API node or the appApi`
- `[@laratype/client] createClient: the manifest must be a plain object, got a Map` (also `an array`, `an instance of <Class>`, `a non-plain object`)
- `[@laratype/client] createClient: "<key>": a route must be a plain object, got <value>`
- `[@laratype/client] createClient: "<key>": the method must be one of get, post, put, patch, delete, got <value>`
- `[@laratype/client] createClient: "<key>": the path must start with one "/" and must not contain control characters, got <value>`
- `[@laratype/client] createClient: "<key>": the status must be an integer from 100 to 599, got <value>` and `... the status must be a 2xx success status (200-299), got <value>`
- `[@laratype/client] createClient: "<key>": response must be a boolean, got <value>` and `... a 204 or 205 has no body; response must be false`
- `[@laratype/client] createClient: "<key>": errors must be an array of error codes (strings) or { status, code } entries, got <value>`, `... errors.length must be a non-negative integer, got <value>`, `... errors has <n> entries, more than the 1000 supported`, `... errors[<i>] must be an error code (a non-empty string) or { status, code }, got <value>`, `... errors[<i>].status must be an integer from 400 to 599, got <value>`, `... errors[<i>].code must be a non-empty string, got <value>`
- `[@laratype/client] createClient: "<key>": the route name "<name>" does not match its manifest key`
- `[@laratype/client] createClient: invalid route name "<name>" in the manifest`
- `[@laratype/client] createClient: baseUrl "<baseUrl>" must not have a query or a hash` (at `createClient`; a call rejects with it if `options.baseUrl` is changed later)
- `[@laratype/client] no fetch available: pass options.fetch` (the call rejects)
- `[@laratype/client] route path "<path>" would leave the page's origin: "<joined path>"` (the call rejects: a same-origin `baseUrl` and a route path that URL parsing reads as another host)
- `[@laratype/contract] buildUrl: <message>` (from [buildUrl](./contract.md#url-builder)): `buildUrl: missing param "<name>" for "<path>"`, `buildUrl: query "<key>" must be a string, number, boolean, bigint or Date, or an array of them`, `buildUrl: query must be a plain object of keys, got <Array | Map | an object | …>`, `buildUrl: path "<path>" has a "*" segment, which buildUrl cannot fill`, the multi-segment param errors (`has an empty segment`, `has a "." or ".." segment`, `Hono's two routers read differently for this value`), and the unroutable-pattern error (`has a pattern with "}" before "/", which Hono cannot route`).
- Type-level: a missing required param, body or schema header (unless `options.headers` always sends a value the schema accepts), an unknown param, a body that doesn't match the schema input, or a body value JSON can't carry (`bigint`, `Map`, `Set`, a function) (`packages/client/__tests__/client.test-d.ts`).
- Type-level, `ManifestClientOptions`: both manifest overloads take `ManifestClientOptions`, which narrows `validateResponses` to `false`. An options variable declared `ClientOptions` no longer matches either overload, even when its value is `{ baseUrl: "/api" }` and validation is off: a compile-time break from CL6 [#159](https://github.com/Laratypes/Laratype/issues/159). Declare such a variable as `ManifestClientOptions`, or with `satisfies ClientOptions`, which keeps its inferred literal type.

### Example
[`examples/client/create-client.ts`](./examples/client/create-client.ts)

### Non-goals
- No response parsing by schema: `data` is the parsed JSON body, typed `Jsonify<output>`, and [Dev-mode response validation](#dev-mode-response-validation) only checks it.

### Open questions
- None recorded.

### Acceptance
[#109 Done when](https://github.com/Laratypes/Laratype/issues/109) · [#255 Done when](https://github.com/Laratypes/Laratype/issues/255) · [#259 Done when](https://github.com/Laratypes/Laratype/issues/259)

---

## Result union

### Status
merged ([#110](https://github.com/Laratypes/Laratype/issues/110)). The redirect outcomes are proposed: PR [#332](https://github.com/Laratypes/Laratype/pull/332) @ 789f0fb (CL9 [#315](https://github.com/Laratypes/Laratype/issues/315)).

### Public API
[`packages/client/src/types.ts`](../../packages/client/src/types.ts), [`packages/client/src/client.ts`](../../packages/client/src/client.ts)

```ts
export type ClientResult<E extends EndpointShape> = ClientSuccess<E> | ClientFailure<E> | UnexpectedResult;
export interface ClientSuccess<E extends EndpointShape> {
  ok: true; status: E["status"]; data: ResponseData<E>; response: Response; code?: undefined; unexpected?: undefined;
}
export type ClientFailure<E extends EndpointShape>;   // per error of E["errors"]:
//   { ok: false; status: St; code: Code; error: Jsonify<Body>; response: Response; unexpected?: undefined }
export interface UnexpectedResult {
  ok: false; unexpected: true; status: number; error: unknown; response: Response | undefined; text?: string; code?: undefined;
}
```

```ts
const result = await api.users.store({ body })
if (result.ok) return result.data                     // 201, Jsonify<UserDto>
switch (result.code) {
  case 'EMAIL_TAKEN':      result.error.email; break   // 409, the body of EmailTaken
  case 'VALIDATION_ERROR': result.error.errors; break  // 422, { message, errors }
  case undefined:          result.unexpected; break    // true: network, undeclared status or code, non-JSON
}
```

### Invariants
- **Wire format of an error:** the JSON body is the error's body plus its code, flat: `{ "code": "EMAIL_TAKEN", "message": "...", "email": "..." }`. It holds for domain errors and the framework catalog errors alike (`{ "code": "VALIDATION_ERROR", "message": "...", "errors": {...} }`). A body is a plain object without its own `code` key ([contract.md › Domain errors](./contract.md#domain-errors)). The server side is H5 [#108](https://github.com/Laratypes/Laratype/issues/108) ([http.md › Exceptions](./http.md#exceptions)). The unknown-error 500 body `{ message: "Server Error" }` has no `code`, so the client sees it as unexpected.
- **Success:** the endpoint's declared status, which `status` is typed with. Any other 2xx (200 for a declared 201) is unexpected.
- **Data:** `undefined`, in the type and at runtime, for an endpoint with no response schema or a declared body-less status (204, 205, or another set with `.status(n)`); the body is then not read. With a response schema, `data` is the parsed JSON body, typed with the [wire type](#createclient) of the schema, and an empty 2xx body is unexpected, since the server broke the contract.
- **Manifest:** the generated manifest carries each route's method, full path, success status (`status`), whether the success has a JSON body (`response`) and the declared errors with their statuses (`errors: [{ status, code }]`). `createClient<AppApi>(manifest)` applies the same result rules as the contract client: a 2xx other than `status` is unexpected; with `response: true` the body is read and must be JSON (an empty body is unexpected), with `response: false` `data` is `undefined` and the body is not read (cancelled unless 204/205); an error matches only at one of the statuses its code is declared with, and a code declared at two statuses matches both. The types still come from `AppApi`, which the emitter builds from the same endpoint types, so the runtime checks what the types claim. A manifest generated before CL8 has no `status`/`response` and string `errors`: it is accepted with the old lenient behaviour (any 2xx, a body parsed if there is one, a code at any 4xx/5xx) and is not refused for being old. The manifest route fields are validated at `createClient`; the [createClient diagnostics](#createclient) list the messages.
- **Declared error:** a 4xx or 5xx JSON object body whose `code` is one of the endpoint's declared codes, and whose status is one of the statuses that code is declared with, when known (a code may be declared twice: a `.throws(defineError(410, 'NOT_FOUND'))` next to the derived 404 classifies both). `code` is that code and `error` is the body without `code`. The declared codes are the [derived errors](./contract.md#capabilities-and-derived-errors) of the endpoint's capabilities across all levels, plus the union of its `throws`. They come from `routeErrors` on each `apiPaths()` route ([contract.md › defineApi and route names](./contract.md#defineapi-and-route-names)) for an `appApi`, an API node or a contract, and from the manifest's `errors` for `createClient<AppApi>(manifest)` (each code with the statuses it is declared at; a bare code string, from a pre-CL8 manifest or a status type typegen does not expand ([typegen.md › sauf types:generate](./typegen.md#sauf-typesgenerate)), matches any 4xx or 5xx status). A contract alone has no scope chain, so its declared errors are those of its own options and endpoints, as `ClientOf` types them. It cannot know its folder's errors (a scope's `auth` 401, a folder param's 404); use an `appApi` node (`createClient(appApi.users.posts)`) to get the full error set.
- **Narrowing:** by `ok`, then by `code`. Two errors can share a status (`FORBIDDEN` and an app-defined `ACCOUNT_LOCKED` are both 403), so `status` alone doesn't identify the error. `code` is `undefined` on the unexpected variant, so `switch (result.code)` covers it with `case undefined`.
- **Unexpected** (`unexpected: true`), always with `response` except before the headers arrive:
  - a network failure or an abort before the headers arrive: `status: 0`, `response: undefined`, `error` is the thrown error (an abort whose `reason` is `undefined` gives a `DOMException` named `AbortError`; any other reason, including `null`, is kept); the `redirect: "error"` opt-in turns a redirect into the same result ([Options and hooks](#options-and-hooks)), except on Cloudflare Workers, where the mode itself is refused, so every call under it fails this way, a plain 200 included (or, under `do_not_capture_async_api_throws`, the call rejects);
  - a redirect under the default `redirect: "manual"` ([Options and hooks](#options-and-hooks)): the real 3xx on Node, Bun, Deno and workerd, so its HTTP status, with `response` set and `error` the parsed body (`undefined` for the usual empty 3xx body); a 3xx is never a declared error, whatever `code` its body carries, since a contract can't declare one and a manifest declares 2xx successes and 4xx/5xx errors. In a browser it is an `opaqueredirect` response: `status: 0` with `response` set (`response.type` is `opaqueredirect`) and `error: undefined`, since the body is empty. Either way `response` tells it apart from a network failure, with one exception: for a browser CORS request, a cross-origin 3xx must pass the CORS check before `fetch` builds the `opaqueredirect`, and when it fails `fetch` rejects, so the call is the status-0 result without `response`, like a network failure;
  - a cross-origin `mode: "no-cors"` request whose redirect mode isn't `"follow"` (the default `"manual"`, or `"error"`): the Fetch Standard makes it a network error before the request is sent, so it is the status-0 result without `response`, `error` is the thrown error. A same-origin no-cors request is sent, and a redirect gives the `opaqueredirect` above. A cross-origin no-cors call (a `mode` set by `onRequest`, or an injected `fetch`) needs `redirect: "follow"` to get an `opaque` response, which is the status-0 result with `response` set;
  - an abort or a network error while the body is read, after the headers arrived: the HTTP `status`, `response`, and `error` is the read error;
  - a 2xx other than the declared status, or an empty body where a response schema is declared;
  - with `validateResponses`, a success body that does not match the response schema: the HTTP status, `response`, and `error` is a `ResponseValidationError`; a schema that throws or rejects gives the same result with that error ([Dev-mode response validation](#dev-mode-response-validation));
  - a status or code the endpoint doesn't declare, or a JSON body without `code` (`error` is the parsed body);
  - a body that isn't JSON, on any status: `error` is the `SyntaxError`, and `text` holds the raw body (an HTML 502 from a proxy), since the body is consumed.
- **`response`** is the fetch `Response` on every variant except a failure before the headers. A status-0 `opaqueredirect` and a no-cors `opaque` response are the cases where status and headers aren't usable: the status is 0, the headers are empty and there is no `Location`. Otherwise the client reads its body once, so the body is consumed (`bodyUsed`); status and headers such as `Retry-After` stay usable. A body-less success (`data: undefined`) doesn't read the body; unless it is a 204 or 205, the client cancels it, so an unread body doesn't hold a connection open (undici).
- **`redirect()` from a handler:** a 0.5 `redirect()` returned by a contract handler (allowed unchecked by [http.md › Route proof at `r.contract()`](./http.md#route-proof-at-rcontract)) resolves as unexpected when the client receives the 3xx, as under the default `redirect: "manual"`, since a contract can't declare a 3xx success. Under `redirect: "follow"`, `fetch` returns the target's response, which is a success when it matches the endpoint's contract; use it to land on the target, or a browser navigation.
- A call never rejects for an HTTP or network outcome; see [createClient](#createclient) › Result. A synchronous `fetch` throw is a programming error, so it rejects the call ([createClient](#createclient) › Global `fetch` vs injected `fetch`).

### Diagnostics
Type-level (`packages/client/__tests__/client.test-d.ts`): narrowing by `ok` then `code` gives each error's status and body, including two errors with the same status. Reading `data` before narrowing by `ok`, or a field of one error's body (`result.error.email`) before narrowing by `code`, is a type error.

### Example
[`examples/client/create-client.ts`](./examples/client/create-client.ts) (`register`)

### Non-goals
- No retries, and no throwing variant (`unwrap`).
- No parsing by schema: the data is the parsed JSON body, and [Dev-mode response validation](#dev-mode-response-validation) only checks it.

### Open questions
- Resolved: result data is typed `Jsonify<output>` of the response schema (`Date` → `string`) in all three S2 client variants ([#110](https://github.com/Laratypes/Laratype/issues/110), [#107](https://github.com/Laratypes/Laratype/issues/107)).

### Acceptance
[#110 Done when](https://github.com/Laratypes/Laratype/issues/110)

---

## Options and hooks

### Status
proposed: PR [#302](https://github.com/Laratypes/Laratype/pull/302) @ f68de49 ([#124](https://github.com/Laratypes/Laratype/issues/124), CL3), with the `redirect` option proposed: PR [#332](https://github.com/Laratypes/Laratype/pull/332) @ 789f0fb (CL9 [#315](https://github.com/Laratypes/Laratype/issues/315)). The CL3 follow-ups (hook receivers, the pre-flight `Request`, the abort reason and the released body) are proposed: PR [#425](https://github.com/Laratypes/Laratype/pull/425) @ 3b7c846c (CL9 [#315](https://github.com/Laratypes/Laratype/issues/315)). Extends the `ClientOptions` of [createClient](#createclient).

### Public API
[`packages/client/src/types.ts` @ 3b7c846c](https://github.com/Laratypes/Laratype/blob/3b7c846c/packages/client/src/types.ts)

```ts
export interface ClientOptions {
  baseUrl?: string;                                              // as in createClient
  fetch?: FetchLike;                                             // as in createClient
  headers?: HeadersInit | (() => HeadersInit | undefined | Promise<HeadersInit | undefined>);   // CL9 #315
  credentials?: RequestCredentials;
  redirect?: RequestRedirect;                                    // CL9 #315
  onRequest?: (request: ClientRequest) => void | Promise<void>;
  onResponse?: (response: Response, request: ClientRequest) => void | Promise<void>;
}
export interface ClientRequest {
  readonly url: string;
  readonly init: RequestInit & { headers: Headers };
}
```

### Invariants
- **Live options, except a `headers` value:** every option except `headers` is read from the options object when each call starts, so one call never mixes old and new options; a `headers` value is copied at `createClient` and a `headers` function is captured there ([createClient](#createclient) › Options are live), and reassigning `options.headers` rejects the next call.
- **Dynamic headers:** a `headers` function is called, and awaited, at each call (a fresh auth token), with the options object as `this`, and may return `undefined` (no default headers for that call). Its headers are the defaults: the call's own `headers` override them, then `content-type: application/json` is added for a body when neither sets one ([createClient](#createclient) › Call input).
- **`credentials`:** set on every call's `RequestInit` when given; absent otherwise, so `fetch` keeps its default (`same-origin`).
- **Redirects:** the client sets `init.redirect` on every call from `options.redirect`, default `"manual"`, so a Fetch-conforming `fetch` doesn't follow a redirect. On Node, Bun, Deno and workerd the call gets the real 3xx and resolves as the [unexpected result](#result-union) with that status and `response` set. In a browser it gets an `opaqueredirect` response: the status-0 result, also with `response` set ([Result union](#result-union)), so a redirect is told apart from a network failure, except a cross-origin 3xx that fails a browser's CORS check, which `fetch` rejects (the status-0 result without `response`). `"follow"` and `"error"` are opt-ins. `"follow"` follows redirects, and on a cross-origin redirect it drops `authorization` but keeps other custom headers, and with `credentials: "include"` it may send the cookies the new origin has, subject to cookie policy (scope, `SameSite`). `"error"` makes `fetch` reject, so the call resolves as the status-0 unexpected result without `response`. Cloudflare Workers (`workerd`) doesn't implement the mode, and refuses the request itself rather than a redirect: **every** call under `redirect: "error"` fails, a plain 200 included, as a rejected promise (the status-0 result) while the `capture_async_api_throws` compatibility flag is on, which it has been by default since compatibility date 2022-10-31, or, with `do_not_capture_async_api_throws`, as a synchronous `fetch` throw that rejects the call itself ([createClient](#createclient) › Global `fetch` vs injected `fetch`). Some fetches ignore the mode: an injected `fetch`, and React Native's global `fetch` (XHR-based), which always follows. A cross-origin `mode: "no-cors"` request needs `"follow"`: any other mode is a network error before it is sent; a same-origin one is sent ([Result union](#result-union)). A per-call `init.redirect` set by `onRequest` still wins over `options.redirect`. This is a **breaking default** for v1 client users: before it, the client set no `redirect`, so `fetch` followed redirects; an app opts back in with `createClient(appApi, { redirect: "follow" })`.
- **`AbortSignal`:** per call, `signal` in the call input ([createClient](#createclient) › Call input). There is no client-wide signal; `onRequest` can set `request.init.signal`.
- **Custom `fetch`:** `options.fetch` ([createClient](#createclient) › Global `fetch` vs injected `fetch`).
- **Order of a call:** build the URL and the JSON body → the checks that reject before sending (a missing param, a GET with a body, a body JSON cannot hold, no `fetch`, a relative URL outside a browser) → the `headers` function → `onRequest` → one pre-flight `new Request` (the abort check, then what `fetch` would refuse: an invalid method, a stream body without `duplex: "half"`, with `keepalive`, or with a `mode` other than `same-origin` or `cors`) → `fetch(url, init)` → `onResponse` → the [result union](#result-union). So neither the `headers` function nor `onRequest` is called for a request that is never sent, and a request `fetch` would refuse rejects instead of coming back as the status-0 result.
- **`onRequest`** gets a frozen `{ url, init }`: the URL as built and the `init` that `fetch` then gets, its `headers` already merged into a `Headers`. It may change `init` (add a signature header, set a `signal`); the URL and the `init` object itself can't be replaced. A method-style hook is called on the options object, so `this` is the client's options. A plain object or pairs it puts back on `init.headers` are re-wrapped in a `Headers`, so `onResponse` can still call `request.init.headers.get`. It owns `init.signal`: assigning one replaces the call's signal, so combine them (`AbortSignal.any([request.init.signal, timeout].filter(Boolean))`) to keep both. A body it puts on a GET or HEAD (or on a request whose `method` it removes: `fetch` then sends a GET) rejects the call with `a <METHOD> request cannot have a body`.
- **Abort before `fetch`:** a call whose `signal` is aborted before `fetch` resolves as the status-0 unexpected result. A reason other than `undefined` is kept as-is, including `null`; only `undefined` falls back to a `DOMException` named `AbortError` (browsers before `AbortSignal.reason`: Safari < 15.4, Chrome < 98). The signal is checked before the `headers` function, before `onRequest` and before `fetch`, so no step runs once it is aborted; aborting does not interrupt a pending `headers` function or hook.
- **`onResponse`** gets every response `fetch` resolves with, whatever its status, and the same request, before the client reads the body; it must read a `response.clone()`, since the client reads the body itself, and one that reads or locks the body of `response` rejects the call. A body the hook releases after reading part of it is cancelled before the call rejects; one it keeps locked (a reader it holds) is the hook's own and can't be cancelled. A clone it makes is its own to read or cancel: if the hook throws, that clone is not cancelled. It is not called when `fetch` rejects (the status-0 result).
- **Failures:** a `headers` function or a hook that throws or rejects rejects the call, like the other configuration errors ([createClient](#createclient) › Result); it is never turned into a result. A failing `headers` function or `onRequest` means `fetch` is not called; a failing `onResponse` cancels the unread body, so it doesn't hold a connection open.
- **Runtime:** browser-pure, as the rest of the client: no Node API.

### Diagnostics
- The error a `headers` function or a hook throws rejects the call as it is.
- `[@laratype/client] a <METHOD> request cannot have a body: "<path>"` (the call rejects: `onRequest` put a body on a GET or HEAD)
- `[@laratype/client] the request body is a stream, which needs duplex: "half": "<path>"` (the call rejects, before `fetch`: `onRequest` set a stream body without `duplex`)
- `[@laratype/client] the request body is a stream, which cannot use keepalive: "<path>"` (the call rejects, before `fetch`: `onRequest` set a stream body with `keepalive`)
- `[@laratype/client] the request body is a stream, which needs mode: "same-origin" or "cors": "<path>"` (the call rejects, before `fetch`: `onRequest` set a stream body with another `mode`, including `no-cors`)
- `[@laratype/client] fetch would refuse the request: <fetch's reason>: "<path>"` (the call rejects, before `fetch`: an invalid method or body `onRequest` set; `fetch` is not called)
- `[@laratype/client] onResponse read the response body: read a response.clone() instead` (the call rejects, after cancelling what it can)
- `[@laratype/client] options.headers was replaced after createClient: use the headers function form, or create a new client` (the call rejects, before `fetch`: the option is snapshotted at `createClient`; in-place mutation of a value is not detected)
- Type-level (`packages/client/__tests__/client.test-d.ts`): a `headers` function that doesn't return `HeadersInit` or `undefined`, a `credentials` that isn't a `RequestCredentials`, a `redirect` that isn't a `RequestRedirect`, and assigning `request.url` are type errors.

### Example
[`examples/client/proposed/options-and-hooks.ts`](./examples/client/proposed/options-and-hooks.ts)

### Non-goals
- No retries, no replacing the response from `onResponse` (wrap `fetch` for that), and no hook on a network failure.
- No client-wide `AbortSignal` or timeout.

### Open questions
- None recorded.

### Acceptance
[#124 Done when](https://github.com/Laratypes/Laratype/issues/124)

---

## Path-style calls

### Status
proposed: PR [#389](https://github.com/Laratypes/Laratype/pull/389) @ 3ec3396 ([#140](https://github.com/Laratypes/Laratype/issues/140), CL4). The named style stays primary. The `validateResponses` refusal is CL6: PR [#390](https://github.com/Laratypes/Laratype/pull/390) @ da9cbbcc.

### Public API
[`packages/client/src/client.ts` @ da9cbbcc](https://github.com/Laratypes/Laratype/blob/da9cbbccc550ab890de25719518be0397eba4597/packages/client/src/client.ts), [`packages/client/src/types.ts` @ da9cbbcc](https://github.com/Laratypes/Laratype/blob/da9cbbccc550ab890de25719518be0397eba4597/packages/client/src/types.ts)

```ts
export function createPathClient<A extends ApiShape<A> = never>(options?: PathClientOptions): PathClient<A>;
export function createPathClient<A extends ApiShape<A>, Hd extends HeadersInit>(
  options: PathClientOptions<Hd> & { headers: Hd & HeaderValues },
): PathClient<A, ProvidedHeaders<Hd>>;
export type PathClientOptions<Hd extends HeadersInit = HeadersInit> = Omit<ClientOptions<Hd>, "validateResponses"> & { validateResponses?: false };   // no contract runtime (CL6 #159)

export type PathClient<A, P = {}> = { readonly [M in Method]: PathCall<A, M, P> };
export type PathCall<A, M extends Method, P = {}> = <Path extends string>(
  path: Path & CheckPath<A, M, Path>,
  ...input: [EndpointAt<A, M, Path>] extends [never]
    ? [input?: never]
    : {} extends CallInput<EndpointAt<A, M, Path>, P>
      ? [input?: CallInput<EndpointAt<A, M, Path>, P>]
      : [input: CallInput<EndpointAt<A, M, Path>, P>]
) => Promise<ClientResult<EndpointAt<A, M, Path>>>;
```

```ts
import type { ApiTypes } from '@laratype/contract'
import type { AppApi } from '$api'                       // .laratype/api/index.gen.ts, imported as a type only
import { createPathClient } from '@laratype/client'

const api = createPathClient<ApiTypes<AppApi>>({ baseUrl: 'https://api.example.com' })
const result = await api.get('/api/users/:user', { params: { user: 1 } })
```

### Invariants
- **Type-only:** `createPathClient` takes no contract value. The API type comes from `import type { AppApi } from '$api'` projected with `ApiTypes<AppApi>`, or from the generated `AppApi` of a separate-repo FE ([Separate-repo FE](#separate-repo-fe-generated-manifest)), so no contract file, schema or schema library reaches the bundle. Nothing about the contracts is read at runtime; the path alone is sent.
- **No response validation:** a path-style call has no contract at runtime, so the client cannot check a success body against a response schema. `PathClientOptions` narrows `validateResponses` to `false | undefined`, so `createPathClient({ validateResponses: true })` is a type error, and a `ClientOptions`-typed value is refused like the manifest overloads of [`createClient`](#createclient); an untyped caller that passes a truthy `validateResponses` gets the diagnostic below at `createPathClient`. It is not a silent no-op. Use `createClient` with the appApi, an API node or a contract for [Dev-mode response validation](#dev-mode-response-validation).
- **The path** is the full request path the server mounts, the same string [`buildUrl`](./contract.md#url-builder) gets: the contract's URL prefix and the folder tree, with `[x]` folder params in it (`app/api/users/[user]/posts.ts` → `/api/users/:user/posts/:post`, both `user` and `post` in `params`). It must be a literal: a `string` variable and a template-literal type are rejected, even when the method has one endpoint, and so is a helper that forwards a wider generic path type. The API type must name each location with a literal key and each path with a single literal: an index signature at any level (`Record<string, E>`) or a pattern key refuses every call, and an endpoint whose `path` type is `string` or a template-literal pattern (`` `/api/users/${string}` ``) refuses the calls of its own method, since none of them names one endpoint. A path that matches no endpoint of that method, or more than one (the same method and path in two contracts, even when the two endpoint types are identical), is a type error (see Diagnostics). `CheckPath`, `EndpointAt`, `MatchingLocations`, `HasNonLiteralKey` and `HasPatternPath` are private types.
- **Never build the path from user input.** A literal path is checked against the API type only, not at runtime: dot segments are not checked, so `/api/../admin` is sent as `/admin` after URL parsing — still same-origin, but a different endpoint than the type matched. Values belong in `params`, which `buildUrl` encodes and refuses when they are `.` or `..` (a dot segment).
- **The call** is typed from the matched endpoint with the named style's own types, so nothing is inferred twice: `EndpointShape`'s params, query, body, headers and `signal` become [`CallInput`](#createclient) (the input is optional when nothing in it is required), and the result and errors are [`ClientResult`](#result-union) (the declared status, the wire `data`, and the per-code error union). A missing param, a wrong body or a missing schema header is the same type error as in the named style. `options.headers` provides a schema header only with a static headers object and the headers type as the second type argument, as with the manifest client of `createClient`: `createPathClient<ApiTypes<AppApi>, { 'x-api-key': string }>({ headers: { 'x-api-key': key } })`; the second type argument requires `options.headers`, so a client cannot claim a header it never sends, and a `headers` function provides none to the types: `createPathClient<ApiTypes<AppApi>>({ headers })` sends them but uses `HeadersInit`, so a required schema header stays required.
- **Runtime reuse:** the path client reuses the named style's request path: [`buildUrl`](./contract.md#url-builder) fills the path and the query, `createSend` parses and joins `baseUrl`, applies the same-origin guard, merges the headers, sets the JSON `content-type`, `credentials`, `redirect` and the `init`, and `toResult` reads the response. Options and hooks are therefore the named style's ([Options and hooks](#options-and-hooks)): every option is read at each call, a `headers` function is called and awaited, `onRequest`/`onResponse` run, `redirect` defaults to `"manual"`, and a call rejects on the same configuration errors (a missing param, a GET with a body, no fetch, a relative URL outside a browser, a route path that would leave the page's origin).
- **Known gap, trust the path:** the runtime has no contract, so it knows neither the declared success status nor whether the endpoint has a response schema. A 2xx is the success only when its body can be read and is empty (zero bytes) or JSON: `data` is the parsed body, or `undefined` for an empty body. A 2xx whose body isn't JSON (an HTML 200 from a proxy, say) is [`unexpected`](#result-union) with `text` and the `SyntaxError`, not a success, and so is a body that fails while it is read (an abort or network error after the headers). A 4xx or 5xx JSON object with a string `code` is the declared-error shape, typed as that endpoint's declared error union **even when the code is not declared and whatever its status**. That includes a JSON 4xx/5xx with a string `code` from a proxy, gateway or CDN, which is typed as declared too: FE code should not trust the `error` fields to have the declared shape when it renders them. Everything else (a 4xx/5xx without a `code`, a non-JSON body, a network failure) is [`unexpected`](#result-union). For an endpoint that declares no errors, `ClientResult` has no failure branch: the runtime still returns the error shape, so there `code` is typed `undefined` and the object is outside the type. The client cannot check a code against the endpoint or a status against the code; [http.md › Undeclared-error check](./http.md#undeclared-error-check) is what keeps the server honest. Use the named style `createClient` when exact statuses and codes must be checked at runtime; a manifest client checks them when its manifest carries them, and a pre-CL8 manifest checks codes only ([Result union](#result-union) › Manifest).
- **No route table:** the client is five methods (`get`, `post`, `put`, `patch`, `delete`), one per HTTP method, frozen and with a null prototype; it has none of the named tree. It cannot check the path at runtime, since it never sees the API's routes: a caller that bypasses the types sends whatever path it passes.
- **Bundle:** with the S2 method (esbuild 0.25.9, bundle + minify, browser, ES2022, ESM, entries resolved to `packages/*/src`, gzip -9, no schema library), a path-only FE entry measured **3.55 KiB min+gzip**, and a named+path entry costs **0.10 KiB gzip** more than the same named manifest client (284 B min, 99 B gzip). Against the built `dist` the same entries are 4.27 KiB and +0.11 KiB (284 B min, 111 B gzip). The path client's own code is the five dispatchers, since it reuses the named request path; that is under the 5 kB [Bundle budget](#bundle-budget) for the client + contract runtime. The named client's own total (5.59 KiB in the same measurement) is above 5 kB before this change, which the CI budget check of [#132](https://github.com/Laratypes/Laratype/issues/132) tracks.

### Diagnostics
- Type-level, from `CheckPath`:
  - `[@laratype/client] createPathClient: the API type must declare literal keys (an index signature or a pattern key cannot name an endpoint)` (the API type argument has a `string` or `number` index signature at any level, such as `Record<string, E>`, or a template-literal key; every call is refused);
  - `[@laratype/client] createPathClient: the API declares a GET path that is not a single literal (a template-literal or string path matches more than one path)` (an endpoint of that method declares `path: string` or a template-literal path, so the path cannot select it; the other methods are unaffected);
  - `[@laratype/client] createPathClient: no GET endpoint at path "/api/nope"` (also for a known path with the wrong method, e.g. `no POST endpoint at path "/api/users/:user"`);
  - `[@laratype/client] createPathClient: more than one endpoint answers GET at path "/api/dup"` (two contracts with the same method and path, even when their endpoint types are identical: the check counts endpoint locations, not the members of their type union);
  - `[@laratype/client] createPathClient: the path must be a literal (a string variable is not a path)`;
  - the missing or wrong `params`, `query`, `body` and schema `headers` of the matched endpoint, as in [createClient](#createclient) › Diagnostics.
- Type-level, from `PathClientOptions`: `validateResponses: true` on the path client's options is refused (`false | undefined` only), and so is a `ClientOptions`-typed value, with the manifest client's rule.
- Runtime, from the shared request path (with the named style's text): `[@laratype/client] createClient: baseUrl …` (the shared `createClient:` prefix), `[@laratype/client] route path "…" would leave the page's origin: "…"`, `[@laratype/contract] buildUrl: …` and `[@laratype/client] a GET request cannot have a body: "…"`. There is no unknown-path runtime error: the runtime has no route table.
- `[@laratype/client] createPathClient: validateResponses needs the contract's response schemas; a path-style call has no contract at runtime (use createClient with the appApi, an API node or a contract)` (at `createPathClient`, when an untyped caller passes a truthy `validateResponses`).

### Example
[`docs/v1/examples/client/create-client.ts`](./examples/client/create-client.ts) shows the named style. The path style:

```ts
import type { ApiTypes } from '@laratype/contract'
import type { AppApi } from '$api'
import { createPathClient } from '@laratype/client'

const api = createPathClient<ApiTypes<AppApi>>({ baseUrl: 'https://api.example.com' })
const result = await api.get('/api/users/:user', { params: { user: 1 } })
if (result.ok) result.data.name
```

### Non-goals
- No named tree, route name lookup or runtime path check: the named style stays primary.
- No contract, schema or code/status check at runtime (the known gap above).
- No response validation: a path-style call has no contract at runtime, so the client refuses `validateResponses` at compile time and at `createPathClient` (CL6 [#159](https://github.com/Laratypes/Laratype/issues/159)).

### Open questions
- None recorded.

### Acceptance
[#140 Done when](https://github.com/Laratypes/Laratype/issues/140)

---

## Separate-repo FE (generated manifest)

### Status
merged ([#133](https://github.com/Laratypes/Laratype/issues/133)). Generation is specified in [typegen.md › sauf types:generate](./typegen.md#sauf-typesgenerate). The client for the manifest, `createClient<AppApi>(manifest)`, is merged ([#109](https://github.com/Laratypes/Laratype/issues/109)).

### Public API
[`packages/client/src/client.ts`](../../packages/client/src/client.ts), see [createClient](#createclient):

```ts
import { createClient } from '@laratype/client'
import { manifest } from './api'                      // generated by `sauf types:generate --api-out`
import type { AppApi } from './api'

const api = createClient<AppApi>(manifest, { baseUrl: 'https://api.example.com' })
const result = await api.users.posts.update({ params: { user: 1, post: 2 }, body: { title: 'Hi' } })
```

### Invariants
- **S2 option (c):** `sauf types:generate` writes one `api.ts` (default `.laratype/api.ts`, `--api-out` to place it in the FE repo). It holds a flattened `AppApi` type alias and a slim runtime manifest keyed by route name (method, full path, success status, whether the success has a body, and the derived and declared error codes with their statuses). It has no import, no contract lib and no schema lib.
- A separate FE compiles against `api.ts` alone, with `types: []` and the DOM lib; the test loads no other file (`packages/sauf/__tests__/typegen/generate.test.ts`).
- The generated `AppApi` satisfies `ApiShape<A>` and is mutually assignable with `ApiTypes<AppApi>` ([contract.md › API type projection](./contract.md#api-type-projection)).
- **Manifest client:** `createClient<AppApi>(manifest, options)` nests the manifest's route names (`'users.posts.update'` → `api.users.posts.update`) and calls each route's method and full path. The calls are typed `Client<AppApi>`, the same call signatures and [result union](#result-union) as `createClient(appApi)`. The manifest's `status`, `response` and `errors` decide what a 2xx must look like and which code/status pairs are declared ([Result union](#result-union) › Manifest). Without the `AppApi` type argument the client is `never`. `createClient` validates every route (method, path, status, body flag, error entries) and the key-vs-name rule, and a malformed route throws a `[@laratype/client] createClient: "<key>" ...` TypeError; a route name without a `.`, or one that is both an endpoint and a node, throws too.
- **What the FE program loads:** `api.ts` has no contract lib and no schema lib. The FE program with `@laratype/client` also loads `@laratype/contract`, the client's own dependency, for `buildUrl` and its types. It is browser-pure and has no schema lib. `packages/client/__tests__/fe.test.ts` compiles `fixtures/separate-fe` (`types: []`, DOM lib, own tsconfig) and checks with `tsc --listFiles` that it loads 0 server, hono and schema-lib files and no contract file of the app.

### Design (non-binding)
- Measured by the CL1 fixture (`fixtures/separate-fe`, compiled against `packages/*/src`): 2 generated or own files (`api.ts`, `main.ts`), 3 `@laratype/client` files and 10 `@laratype/contract` files, plus the TypeScript libs. S2's 2 + 4 files predate the shared `buildUrl` in `@laratype/contract`. Bundle size is B8's job ([#132](https://github.com/Laratypes/Laratype/issues/132)).
- The same manifest is an opt-in for monorepo FEs that want schema-free bundles.

### Acceptance
[#133 Done when](https://github.com/Laratypes/Laratype/issues/133) · [#109 Done when](https://github.com/Laratypes/Laratype/issues/109) · [#259 Done when](https://github.com/Laratypes/Laratype/issues/259)

---

## Bundle budget

### Status
planned → [#132](https://github.com/Laratypes/Laratype/issues/132) (B8). The rule itself is decided (PM ruling on DOC2, 2026-10-09).

### Design (non-binding)
- **Rule:** the runtime of `@laratype/client` + `@laratype/contract` stays **under 5 kB gzip**. The user-chosen schema library is **excluded**.
- S2's figures are whole-FE-entry costs and must be reported as such:

  | Case | Whole FE entry, min+gzip |
  |---|---|
  | (a) zod 3 | 14.0 KiB |
  | (a) `zod/v4-mini` | 8.3 KiB |
  | (a) zod 4 with `import { z }` | 47.1 KiB |
  | (c) manifest | 0.7 KiB |

- The S2 client runtime itself is about 0.6 KiB gzip.
- B8 also adds a CI check against `node:*` imports, and an FE fixture that type-checks against `dist/`.

### Acceptance
[#132 Done when](https://github.com/Laratypes/Laratype/issues/132)

---

## TanStack Query adapter

### Status
proposed: PR [#436](https://github.com/Laratypes/Laratype/pull/436) @ 9a5beb50 ([#141](https://github.com/Laratypes/Laratype/issues/141), CL5). The issue's "Vue and React adapters" task is met by one options API that `@tanstack/vue-query` and `@tanstack/react-query` both consume: `packages/client-query/__tests__/vue.test.ts` and `react.test.ts` each render a component with a mocked fetch, and `query.test-d.ts` checks that both frameworks infer the data, variables and error types from the options. Wrapper hooks would be a follow-up. `examples/fullstack-vue` ([#136](https://github.com/Laratypes/Laratype/issues/136)) uses it in an app: its users list is one `useQuery` on the generated key, and its create form is one `useMutation` whose typed 422 the component narrows (the example's type-check test asserts both).

### Public API
[`packages/client-query/src/index.ts`](https://github.com/Laratypes/Laratype/blob/9a5beb50/packages/client-query/src/index.ts)

```ts
export const PACKAGE_NAME = "@laratype/client-query" as const

export function createQueryApi<C extends ClientShape<C>>(client: C & CheckClient<C>): QueryTree<C>

export class ClientQueryError<F extends ClientFailureResult = ClientFailureResult> extends Error {
  readonly result: F;                          // narrow result.code / result.unexpected, as a failed call's
  readonly status: F["status"];                // 0 for a network failure or an abort before the headers
  readonly code: F["code"];                    // undefined when the result is unexpected
  constructor(name: string, result: F);
}
export const CLIENT_QUERY_ERROR: unique symbol;   // Symbol.for brand, for an error from another copy
export function isClientQueryError(value: unknown): value is ClientQueryError;
export class ClientQueryApiError extends Error;   // a misuse of createQueryApi, not a failed call

export type QueryKey = readonly unknown[];
export type ClientFailureResult = ClientFailure<EndpointShape> | UnexpectedResult;
export type AnyEndpointCall = (...input: any[]) => Promise<any>;
export type ClientShape<C>;                    // every leaf is an endpoint call, every other value a node
export type QueryKeyOf<F, Segments>;           // ['laratype', ...segments, input?]
export type QueryTree<C, Prefix = []>;         // the client tree, every node with its key prefix
export interface QueryEndpoint<F extends AnyEndpointCall, Segments extends readonly string[]> {
  readonly queryKey: (...input: Parameters<F>) => QueryKeyOf<F, Segments>;
  readonly queryOptions: (...input: Parameters<F>) => ClientQueryOptions<...>;   // `{ error }` without a response schema
  readonly mutationOptions: () => ClientMutationOptions<...>;                     // `{ mutationFn }`
}
export interface ClientQueryContext<Key extends QueryKey = QueryKey> {
  readonly queryKey: Key; readonly signal: AbortSignal; readonly meta?: unknown;
}
export interface ClientQueryOptions<Data, Error, Key extends QueryKey = QueryKey> {
  readonly queryKey: Key;
  readonly queryFn: (context: ClientQueryContext<Key>) => Promise<Data>;
  readonly retry?: boolean | number | ((failureCount: number, error: Error) => boolean);   // TError anchor
}
export interface ClientMutationOptions<Data, Error, Variables> {
  readonly mutationFn: (variables: Variables) => Promise<Data>;
  readonly onError?: (error: Error, variables: Variables, context: unknown) => unknown;   // TError anchor
}
```

```ts
import { createClient } from "@laratype/client"
import { createQueryApi } from "@laratype/client-query"
import { useMutation, useQuery } from "@tanstack/vue-query"   // or "@tanstack/react-query"

const api = createClient(appApi)
const q = createQueryApi(api)

const users = useQuery(q.users.index.queryOptions({ query: { page: 2 } }))
const store = useMutation(q.users.store.mutationOptions())
store.mutate({ body: { name: "Ada", email: "ada@example.com" } })

queryClient.invalidateQueries({ queryKey: q.users.posts.queryKey })
```

### Invariants
- **Wraps a `createClient` client**, from any of its four inputs (the `appApi`, an API node, a contract, the manifest). `createQueryApi` walks the client tree once and mirrors it: a node keeps the client's name and lists its endpoints and child nodes; an endpoint has `queryKey`, `queryOptions` and `mutationOptions`. Nodes have a null prototype and every node and endpoint is frozen, as the client's nodes are. Keys are relative to the client root, so `createQueryApi(createClient(appApi.users))` gets local names.
- **Query keys:** `["laratype", ...nameSegments]` for the root and every node, and `["laratype", ...nameSegments, input]` for an endpoint. `input` is the call input without `signal` and without `undefined` entries, so `queryKey()`, `queryKey({})` and `queryKey({ query: undefined })` are the same key; it is left out when empty. TanStack hashes plain-object keys sorted, so `{ params, query }` order does not matter. Two endpoints of **one** `createQueryApi` tree never collide, since their name segments are part of the key. Keys are unique only within that tree: they do not include the client's `baseUrl`, its `options.headers` or the node it was built from. So two node clients (`createClient(appApi.users)` and `createClient(appApi.users.posts)`), or two full-tree clients for different principals or backends, produce the same key for `index` / `users.index`. A per-call `headers` input goes into the key verbatim, so a token passed per call shows up in the devtools and in any persisted cache: send credentials through `createClient`'s `headers` option, never per call. The key holds a deep copy of that input, taken when the key is built, so mutating the input object afterwards (a Vue `reactive` filter, say) changes neither the key nor a refetch. A node's key prefixes its endpoints' keys, so `queryClient.invalidateQueries({ queryKey: q.users.posts.queryKey })` invalidates a folder.
- **One `QueryClient` per client root and principal.** Never share a `QueryClient` between node clients or between backends. When the principal changes (logout, login as another user), call `queryClient.clear()`, or create a new `QueryClient`, so one user's cached data is never served to the next.
- **Query options:** `{ queryKey, queryFn }` and nothing else: no `retry`, `staleTime` or `gcTime` of its own, so the `QueryClient`'s defaults apply. `queryFn` runs the endpoint and resolves the success data (`ResponseData<E>`, `undefined` only for an endpoint without a response schema, which `queryOptions` refuses). An `ok: false` result throws `ClientQueryError`. `queryFn` calls the endpoint with the deep snapshot the key holds, so the request always agrees with the key even if the caller mutates its input between calls. TanStack's `context.signal` is passed to the call when the input has no signal of its own; a call input's own signal wins. The type declares `retry` only as the position TanStack infers `TError` from (no other field of `UseQueryOptions` carries it): the runtime sets no retry.
- **Mutation options:** `{ mutationFn }`, with the endpoint's call input as the variables, so `mutate(input)` and `mutateAsync(input)` are typed. An endpoint whose input is all optional (no body, no required header) takes `mutate()` without an argument. `mutationFn` resolves the success data and throws `ClientQueryError` on `ok: false`.
- **Typed errors:** a failed result becomes `ClientQueryError`, which holds that exact result variant in `result`, so `error.result.code`, `error.result.error` and `error.result.unexpected` narrow as a failed call does, and `error.status` / `error.code` are shortcuts. `isClientQueryError` checks a `Symbol.for` brand, so an error thrown by another copy of the package is still recognized. A call that *rejects* (a programming error: a missing param, a body JSON cannot carry, no `fetch`) rejects as it is, so the error channel is `ClientQueryError<...> | Error`: guard with `isClientQueryError` before reading `result`, and a predicate typed to the endpoint's failure (as `examples/fullstack-vue` does) keeps its exact body.
- **No response schema**: the endpoint's data is `undefined`, which TanStack refuses at runtime (`Query data cannot be undefined`), so its `queryOptions` is a type-level diagnostic (`{ error }`) instead. `mutationOptions` works for it.
- **Structural types, no TanStack import:** the shipped `.d.ts` imports nothing from `@tanstack/query-core`: `ClientQueryOptions`, `ClientMutationOptions` and `ClientQueryContext` describe the options structurally, so an app keeps the TanStack copy it already has (v5) and pnpm's strict resolution needs no extra install. Vue and React both infer data, variables and error from them (`query.test-d.ts`).
- **Bundle:** the runtime is 0.9 KiB gzip (ESM `dist/index.esm.js`, `@tanstack/*` excluded). It is a separate opt-in package, so it is **outside** the 5 kB budget of `@laratype/client` + `@laratype/contract` ([Bundle budget](#bundle-budget)).
- **Browser-pure:** no `node:*`, no runtime dependency and no runtime import of `@laratype/client` or `@laratype/contract` (both are type-only), as the client.

### Diagnostics
- `[@laratype/client-query] createQueryApi: expected the client from createClient`
- `[@laratype/client-query] createQueryApi: "<name>" is not an endpoint or a node: expected the client from createClient`
- `[@laratype/client-query] createQueryApi: "<name>" is named "queryKey", which a node query key uses`
- `[@laratype/client-query] "<name>" failed with code "<CODE>" (status <status>)` (a declared error; `<name>` is the route name relative to the client root)
- `[@laratype/client-query] "<name>" failed unexpectedly (status <status>)` (a network failure or an abort before the headers: status `0`; an undeclared status or code, or a body that is not JSON)
- Type-level (`packages/client-query/__tests__/query.test-d.ts`):
  - a value that is not a client: `TS2322: Type 'number' is not assignable to type 'never'.`
  - one endpoint call: `TS2345: Argument of type '(input: { params: { user: string | number; }; headers?: HeaderValues | undefined; signal?: AbortSignal | undefined; }) => Promise<ClientResult<EndpointTypes<Endpoint<"get", "/:user", undefined, ... 5 more ..., DefaultCaps>, { ...; }>>>' is not assignable to parameter of type '((input: { params: { user: string | number; }; headers?: HeaderValues | undefined; signal?: AbortSignal | undefined; }) => Promise<ClientResult<EndpointTypes<Endpoint<"get", "/:user", undefined, ... 5 more ..., DefaultCaps>, { ...; }>>>) & { ...; }'.`
  - a missing required param: `TS2741: Property 'user' is missing in type '{}' but required in type '{ user: string | number; }'.`
  - a missing body: `TS2345: Argument of type '{}' is not assignable to parameter of type '{ body: { name: string; }; headers?: HeaderValues | undefined; signal?: AbortSignal | undefined; }'.` (`Property 'body' is missing in type '{}' but required in type '{ body: { name: string; }; headers?: HeaderValues | undefined; signal?: AbortSignal | undefined; }'.`)
  - a missing header: `TS2345: Argument of type '{}' is not assignable to parameter of type '{ headers: { 'x-tenant': string; } & HeaderValues; signal?: AbortSignal | undefined; }'.` (`Property 'headers' is missing in type '{}' but required in type '{ headers: { 'x-tenant': string; } & HeaderValues; signal?: AbortSignal | undefined; }'.`)
  - an unknown input key: `TS2353: Object literal may only specify known properties, and 'nope' does not exist in type '{ params: { user: string | number; }; headers?: HeaderValues | undefined; signal?: AbortSignal | undefined; }'.`
  - `queryOptions` on an endpoint without a response schema: `TS2339: Property 'queryKey' does not exist on type '{ readonly error: "queryOptions: the endpoint has no response schema, so its data is undefined"; }'.`

### Example
[`examples/client/proposed/client-query.ts`](./examples/client/proposed/client-query.ts) is the API in one file.
[`examples/fullstack-vue`](../../examples/fullstack-vue) uses it in an app: `src/api.ts` builds `q` once, the users list
is `useQuery(q.users.index.queryOptions())`, and the create form is `useMutation(q.users.store.mutationOptions())`,
whose `onError` narrows `err.result.code` to the declared `422 VALIDATION_ERROR`.

### Non-goals
- No wrapper hooks: `useQuery(q.users.index.queryOptions(...))` and `useMutation(q.users.store.mutationOptions())` are the
  integration. Adding `./vue` and `./react` entries is a follow-up.
- No TanStack Query v4 coverage: the structural options are tested with `@tanstack/vue-query` and
  `@tanstack/react-query` 5.105.2 only.
- No `@tanstack/query-core` dependency or peer in the shipped types: `ClientQueryOptions`, `ClientMutationOptions` and
  `ClientQueryContext` are structural, so an app keeps the TanStack copy it already has.

### Open questions
- Whether a per-call `headers` input stays in the query key, where a token would reach the devtools and any persisted
  cache: [#141](https://github.com/Laratypes/Laratype/issues/141).

### Acceptance
[#141 Done when](https://github.com/Laratypes/Laratype/issues/141)

---

## Dev-mode response validation

### Status
proposed: PR [#390](https://github.com/Laratypes/Laratype/pull/390) @ da9cbbcc ([#159](https://github.com/Laratypes/Laratype/issues/159), CL6), with the clone note proposed: PR [#425](https://github.com/Laratypes/Laratype/pull/425) @ 3b7c846c ([#326](https://github.com/Laratypes/Laratype/issues/326)). The switch is opt-in; Invariants below say why the client can't detect development by itself.

### Public API
[`packages/client/src/validate.ts` @ da9cbbcc](https://github.com/Laratypes/Laratype/blob/da9cbbccc550ab890de25719518be0397eba4597/packages/client/src/validate.ts), [`packages/client/src/types.ts` @ 3b7c846c](https://github.com/Laratypes/Laratype/blob/3b7c846c/packages/client/src/types.ts)

```ts
export interface ClientOptions<Hd extends HeadersInit = HeadersInit> {
  // baseUrl, fetch, headers, credentials, redirect, onRequest and onResponse: see createClient and Options and hooks
  validateResponses?: boolean;                       // default false; CL6 #159
}
export type ManifestClientOptions<Hd extends HeadersInit = HeadersInit> = Omit<ClientOptions<Hd>, "validateResponses"> & { validateResponses?: false };
export type PathClientOptions<Hd extends HeadersInit = HeadersInit> = Omit<ClientOptions<Hd>, "validateResponses"> & { validateResponses?: false };

export class ResponseValidationError extends Error {
  readonly errors: ErrorBag;                         // dot path -> messages; "" for an issue without a path
  readonly issues: readonly StandardIssue[];         // the Standard Schema issues
}
```

```ts
import { createClient, ResponseValidationError } from '@laratype/client'
import { appApi } from '$api'

const api = createClient(appApi, { validateResponses: import.meta.env.DEV })
const result = await api.users.show({ params: { user: 1 } })
// the guard names a schema mismatch only: a network failure, a non-JSON body or a schema that threw is not one
if (!result.ok && result.unexpected && result.error instanceof ResponseValidationError) {
  // a fixed message: the error can hold response values, so it is not logged or sent to an error tracker
  console.warn('[@laratype/client] the development response check failed: the server response does not match the contract')
}
```

### Invariants
- **Opt-in, off by default; no dev detection.** The client cannot tell a development build from a production one: `process` does not exist in a browser bundle, `import.meta.env` is Vite's and not standard, the package also builds CJS and ESM for Node, and the server's `__PROD__` is not set in a browser. The app wires the option to its bundler's dev flag, `validateResponses: import.meta.env.DEV` (Vite) or `process.env.NODE_ENV !== "production"` on SSR; a production build passes `false` and never runs the check.
- **What is checked:** the parsed JSON body of a body-carrying 2xx whose endpoint has a response schema, with [`validate()`](./contract.md#validation-adapter) from `@laratype/contract` (sync or async). The inputs with schemas are option (a): the `appApi`, an API node and a contract file. A 204/205 or an endpoint without a response schema is skipped, and so is every declared error body: the contract has no schema for those (`ErrorDef` carries the status, the code and the body type only), so a 401/403/404/409/422 answer is classified exactly as it is with the option off.
- **The manifest and the path-style client have no schemas:** `ManifestClientOptions` and `PathClientOptions` make `validateResponses: true` a type error, and `createClient` / `createPathClient` throw the diagnostics below. Neither is a silent no-op: the generated manifest carries no response schemas, and a [path-style call](#path-style-calls) has no contract at runtime.
- **The success keeps the wire value:** only the schema's input side is checked (Standard Schema has no output validation). `data` stays the parsed JSON body, typed `Jsonify<output>` ([Result union](#result-union)), never the schema's output. This assumes the response schema's output is a value its own parse accepts, which holds when output equals input. A transform whose output its parse rejects (`{ raw: string }` → `{ count: number }`, a `z.string().transform()` field) makes a correct server response fail the check with a `ResponseValidationError`: leave `validateResponses` off for such a response schema (see Open questions). A leaf coercion (`z.coerce.date()`) parses the wire string and does not change `data`; a `z.date()` field fails, since the wire carries the ISO string.
- **A mismatch is the unexpected result:** `ok: false`, `unexpected: true`, the HTTP status and `response`, and `error` is a `ResponseValidationError` whose `errors` is the schema's error bag (a null prototype) and whose `issues` are the Standard Schema issues. `code` is `undefined`, so `switch (result.code)`'s `case undefined` already covers it. This mirrors the server, which answers a development mismatch with a 500 instead of sending a value that does not match the contract: the client's loud equivalent is a failed call, since handing out data typed `Jsonify<output>` that does not match is the drift the check exists to catch. A schema that throws or rejects is the same result with the thrown error as `error`.
- **Async:** the body is already read when the check runs, so `onResponse` still precedes it; `toResult` awaits `validate()` before the call settles, so a sync or async schema is complete. A schema whose `~standard.validate` throws or rejects resolves the call as the unexpected result with that error, caught in `checkResponseBody`: a broken schema is reported, not turned into a rejection (a failing hook still rejects the call).
- **The schema gets a clone:** `checkResponseBody` passes a `structuredClone` of the body to the schema, so a validator that writes to its input cannot change `data`. The clone has two costs: a very deep body makes it throw a `RangeError`, which resolves the call as the unexpected result (the clone runs inside the check, so nothing rejects), and a large body takes longer (about 5x on a 20 MB body). It only runs with `validateResponses` on (dev).
- **Live option:** `validateResponses` is read from the options object when each call starts, like every other option.
- **Production cost:** with the option off or `false` the check is never reached: `validate()` is not called and no schema library is touched. The client imports the contract's `validate` regardless (measured +0.47 KiB gzip on the `createClient` runtime); a bundler that folds `import.meta.env.DEV` to `false` never reaches it but the library keeps the branch, since options are read at each call. No schema library is imported by the client: the schemas come with the `appApi` or the contract, which option (a) already ships for client-side form validation.
- **The error can hold response values:** the message is the route name, the issue paths and the schema's own messages; it never reads the body. But an issue can carry the received value (a zod 3 enum's `received`) and an issue message can quote it, so the message, `errors` and `issues` can all hold response values: do not send the `ResponseValidationError` to an error tracker. The server's received-value cut lives in `@laratype/http`, which the client may not import, and duplicating it here is out of this change's scope.

### Diagnostics
- `[@laratype/client] <route name>: the response body does not match the endpoint's response schema (<path>: <messages>; ...)` (a path is `(root)` when the issue has none; the call resolves as the unexpected result)
- The error a schema throws or rejects with: the same unexpected result, as `error` (the check adds no message of its own)
- `[@laratype/client] createClient: validateResponses needs the contract's response schemas; the generated manifest has none (use the appApi, an API node or a contract)`
- `[@laratype/client] createPathClient: validateResponses needs the contract's response schemas; a path-style call has no contract at runtime (use createClient with the appApi, an API node or a contract)`
- Type-level: `validateResponses` that is not a boolean, `validateResponses: true` on the manifest client or the path client, and a `ClientOptions`-typed value passed to either (it may set `validateResponses: true`; declare it `ManifestClientOptions` / `PathClientOptions`, or with `satisfies ClientOptions` so its inferred literal type is kept).

### Example
[`packages/client/__tests__/validate.test.ts`](../../packages/client/__tests__/validate.test.ts)

```ts
import { createClient, ResponseValidationError } from '@laratype/client'

const api = createClient(appApi, { validateResponses: import.meta.env.DEV })
const result = await api.users.store({ body })
if (result.ok) return result.data
if (result.unexpected && result.error instanceof ResponseValidationError) {
  // development: the server broke the contract. The fields are on result.error for a debugger, but the message and
  // issues can hold response values, so a fixed message is what goes to the console or an error tracker.
  throw new Error('[@laratype/client] the server response does not match the contract')
}
```

### Open questions
- Whether a shape-changing response transform (its output differs from its input) should skip the check or have its output validated, since Standard Schema has no output validation: [#159](https://github.com/Laratypes/Laratype/issues/159).

### Acceptance
[#159 Done when](https://github.com/Laratypes/Laratype/issues/159)
