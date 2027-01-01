---
area: di
packages: ["@laratype/core", "sauf", "@laratype/support", "laratype", "@laratype/log", "@laratype/auth"]
issues: [96, 97, 98, 99, 100, 101, 102, 103, 112, 113, 114, 115, 116, 153, 158, 269, 298, 512]
verified-against: Laratype@d9e8df2
last-verified: 2026-10-12
---

# Dependency injection

Constructor injection works without mandatory decorators. A build transform (oxc, before SWC) records each constructor's dependencies as lazy thunks. A container resolves them: concrete classes autowire, and interfaces or primitives go through a typed token. Service providers bind things into the container in two phases (`register()` → `boot()`).

On master: D1 (container, tokens, dependency metadata), D2 (deps registry), D3 (`@Inject` and `@Injectable`), D4 (ServiceProvider v2 and kernel boot), D5a (resolution errors with fix hints), T1 (the DI transform core), T2 (the `laratype:di` Vite plugin in `sauf dev`) and T3 (its snapshot and runtime tests) are merged. D6 (request scope and scope bubbling) is merged @ 43aa6683. `sauf build` runs the transform on app code ([build.md › Plugin chain](./build.md#plugin-chain), [#126](https://github.com/Laratypes/Laratype/issues/126)) @ ad4acc41; the framework package builds run it through the [Bun build plugin](#bun-build-plugin), merged @ a574d16c. The other sections are planned.

Canonical API: the exports of `packages/core/src/index.ts`, `packages/sauf/src/di/index.ts` and `packages/support/src/ServiceProvider.ts` at the SHAs below. Executable spec: `packages/core/__tests__/`, `packages/sauf/__tests__/di/` and `packages/support/__tests__/ServiceProvider.test.ts`.

| Section | Status |
|---|---|
| [Tokens](#tokens) | merged @ cfa85c3 |
| [Container](#container) | merged @ cfa85c3 |
| [Dependency metadata](#dependency-metadata) | merged @ cfa85c3; `DepsLookup.hasOwn?` proposed: PR [#408](https://github.com/Laratypes/Laratype/pull/408) @ 612c5ee7 ([#298](https://github.com/Laratypes/Laratype/issues/298)) |
| [Deps registry](#deps-registry) | merged @ 36ba917; `depsRegistry: Required<DepsLookup>` proposed: PR [#408](https://github.com/Laratypes/Laratype/pull/408) @ 612c5ee7 ([#298](https://github.com/Laratypes/Laratype/issues/298)) |
| [DI transform](#di-transform) | merged @ 8dc389b; tests merged @ d9e8df2; abstract-class flag merged (#101) |
| [ServiceProvider v2 and kernel boot](#serviceprovider-v2-and-kernel-boot) | merged @ 468c2ec |
| [Decorators: @Inject and @Injectable](#decorators-inject-and-injectable) | merged ([#98](https://github.com/Laratypes/Laratype/issues/98)) |
| [Vite plugin `laratype:di`](#vite-plugin-laratypedi) | merged ([#102](https://github.com/Laratypes/Laratype/issues/102)) |
| [Resolution errors with fix hints](#resolution-errors-with-fix-hints) | merged ([#100](https://github.com/Laratypes/Laratype/issues/100)); no-metadata hint merged (PR [#294](https://github.com/Laratypes/Laratype/pull/294) @ 414a336); D10 (`requiredBy`, production/third-party wording, zero-length constructors) proposed: PR [#408](https://github.com/Laratypes/Laratype/pull/408) @ 612c5ee7 ([#298](https://github.com/Laratypes/Laratype/issues/298)); D10 follow-up (the constructor scan skips a heritage class expression) proposed: PR [#440](https://github.com/Laratypes/Laratype/pull/440) @ b71576b6 ([#298](https://github.com/Laratypes/Laratype/issues/298)); an inherited constructor without metadata is refused: proposed: D14 [#512](https://github.com/Laratypes/Laratype/issues/512) @ 49f0fc0c |
| [Request scope and scope bubbling](#request-scope-and-scope-bubbling) | merged @ 43aa6683 (PR [#327](https://github.com/Laratypes/Laratype/pull/327) → [#112](https://github.com/Laratypes/Laratype/issues/112), D6); D10 follow-up (`bubble()` re-checks the scope after its dev warning) proposed: PR [#440](https://github.com/Laratypes/Laratype/pull/440) @ b71576b6 ([#298](https://github.com/Laratypes/Laratype/issues/298)) |
| [Boot-time graph diagnostics](#boot-time-graph-diagnostics) | planned → #113 |
| [Container-backed registries and facades](#container-backed-registries-and-facades) | registries merged @ 714b11ba (PR [#362](https://github.com/Laratypes/Laratype/pull/362) → #114, D7); facades merged @ a6fb351; one app-container lookup (`ContextApi` and http included), label hardening and the class-key warning: PR [#428](https://github.com/Laratypes/Laratype/pull/428) @ 07858359; facade re-set and a warning for fakes dropped at the boot: merged @ 2f2d792d (PR [#409](https://github.com/Laratypes/Laratype/pull/409) → [#318](https://github.com/Laratypes/Laratype/issues/318), D11); the fallback warning quiet in tests and reset on an app container: proposed: PR [#447](https://github.com/Laratypes/Laratype/pull/447) @ 50a94060 (D10 [#298](https://github.com/Laratypes/Laratype/issues/298)); `Hasher` (salted scrypt `make()`, plus `check()` / `needsRehash()` / `isHashed()`): proposed: PR [#346](https://github.com/Laratypes/Laratype/pull/346) @ 74b7e8245a6f86832f6d048bb6a62ed79a33011e; async `makeAsync()` / `checkAsync()`: proposed: PR [#393](https://github.com/Laratypes/Laratype/pull/393) @ 9fcf180c90f14c82afba0b2a143efe0a622ecf1b; `checkAsync()` also backs the dummy check of a login path that would otherwise skip scrypt (an unknown user, or a legacy or unparseable stored hash): proposed: PR [#396](https://github.com/Laratypes/Laratype/pull/396) @ 488eeb65fe1e856ca03e748aa044e5ff6c4cbc2c; dummy-hash key hardening and the one-class-per-format/cost rule proposed: PR [#403](https://github.com/Laratypes/Laratype/pull/403) @ 35fdcc6d3f80c086c9905f30d5c1fa3270136abc; the async `Model` credential cast, `Hash.trusted()` / `TrustedHash` / `isTrustedHash()` and the array/nested `findOneBy()` refusal: proposed: A8 [#350](https://github.com/Laratypes/Laratype/issues/350) in PR [#424](https://github.com/Laratypes/Laratype/pull/424) @ 5265573b |
| [Bun build plugin](#bun-build-plugin) | merged @ a574d16c (PR [#324](https://github.com/Laratypes/Laratype/pull/324) → [#116](https://github.com/Laratypes/Laratype/issues/116), T4); optional peers stay out of the dist and `usesDi()` counts required peers: proposed: PR [#453](https://github.com/Laratypes/Laratype/pull/453) @ 7c858edf (T6 [#328](https://github.com/Laratypes/Laratype/issues/328)) |
| [Method injection](#method-injection) | planned → #158 |
| [Modules](#modules) | planned → #153 |

Area rules (S3 [#86](https://github.com/Laratypes/Laratype/issues/86), [FINDINGS.md](https://github.com/Laratypes/Laratype/blob/bddc5d8c56c18c2bced6594e87c5b757ba3709c3/spikes/v1/s3-di/FINDINGS.md)):
- App code must use `import type` for type-only imports (`verbatimModuleSyntax`). An interface imported as a value fails in different ways: a Node ESM link error, `vite build` "is not exported", or a resolve-time `DiError` in `sauf dev`. The repo-wide migration (B11 [#185](https://github.com/Laratypes/Laratype/issues/185)) is merged @ f66eafd.
- SWC `decoratorMetadata` stays `true` while TypeORM is in use (S5 [#88](https://github.com/Laratypes/Laratype/issues/88)).
- Runtime diagnostics are kept, because in `sauf dev` they are the only signal.

---

## Tokens

### Status
merged @ cfa85c3 (D1 [#96](https://github.com/Laratypes/Laratype/issues/96)).

### Public API
[`token.ts` @ cfa85c3](https://github.com/Laratypes/Laratype/blob/cfa85c316eba81eb077a48a6a1994a7c36e00c7c/packages/core/src/token.ts#L1-L18)

```ts
export class InjectionToken<T = unknown> {
  declare readonly __type: T;          // phantom
  constructor(readonly name: string);
  toString(): string;                  // "InjectionToken(<name>)"
}
export function token<T>(name: string): InjectionToken<T>;
```

### Invariants
- A token is a typed key for values that have no runtime class (interfaces, primitives, config objects). `container.make(TOKEN)` returns `T`.
- Identity is by object, not by name. Two `token('x')` calls give two distinct keys.

### Diagnostics
- Type-only (`container.types.test.ts`): tokens are typed apart (`const n: string = c.make(PORT)` fails when `PORT` is `InjectionToken<number>`).

### Example
[`examples/di/container.ts`](./examples/di/container.ts).

### Non-goals
- No string or symbol keys. Use a token.

### Open questions
- None recorded.

### Acceptance
[#96 Done when](https://github.com/Laratypes/Laratype/issues/96)

---

## Container

### Status
merged @ cfa85c3 (D1 [#96](https://github.com/Laratypes/Laratype/issues/96)).

### Public API
[`container.ts` @ cfa85c3](https://github.com/Laratypes/Laratype/blob/cfa85c316eba81eb077a48a6a1994a7c36e00c7c/packages/core/src/container.ts#L1-L180)

```ts
export type Newable<T = unknown> = new (...args: any[]) => T;
export type AbstractNewable<T = unknown> = abstract new (...args: any[]) => T;
export type Token<T = unknown> = AbstractNewable<T> | InjectionToken<T>;
export type Factory<T> = (container: Container) => T;
export type Concrete<T> = Newable<T> | Factory<T>;      // no `prototype` (arrow fn) = factory; otherwise a class to autowire
export type Scope = 'transient' | 'singleton';
export interface BindOptions { scope?: Scope }
export interface ContainerOptions { deps?: DepsLookup }  // children inherit the parent's lookup
export class DiError extends Error { name: 'DiError' }

export class Container {
  constructor(options?: ContainerOptions, parent?: Container);
  bind<T>(token: Newable<T>, concrete?: undefined, options?: BindOptions): this;
  bind<T>(token: Token<T>, concrete: NoInfer<Concrete<T>>, options?: BindOptions): this;
  singleton<T>(token: Newable<T>): this;
  singleton<T>(token: Token<T>, concrete: NoInfer<Concrete<T>>): this;
  transient<T>(token: Newable<T>): this;
  transient<T>(token: Token<T>, concrete: NoInfer<Concrete<T>>): this;
  instance<T>(token: Token<T>, value: NoInfer<T>): this;
  has(token: Token): boolean;
  make<T>(token: Token<T>): T;
  createChild(options?: ContainerOptions): Container;
}
```

### Invariants
- **Scopes in D1:** `transient` and `singleton`. `bind()` is transient unless `{ scope: 'singleton' }` is passed. The `request` scope is merged @ 43aa6683 in [Request scope and scope bubbling](#request-scope-and-scope-bubbling) ([#112](https://github.com/Laratypes/Laratype/issues/112), D6). Final scope names: `singleton | request | transient`.
- **Autowire:** `make(Cls)` with no binding builds the class from the deps lookup, so unregistered concrete classes need no registration. Autowired classes are **transient**, Laravel-style ([#112](https://github.com/Laratypes/Laratype/issues/112)). A singleton needs an explicit binding or `@Injectable({ scope })` ([#98](https://github.com/Laratypes/Laratype/issues/98)).
- **Resolution order:** look up the binding through the parent chain. If none is found and the key is a class, autowire it. Otherwise throw.
- **Singletons** are built by the container that **owns** the binding, so a child's overrides never leak into a shared instance. The first result is cached. Rebinding replaces both the binding and its cached instance.
- **Children** (`createChild`) see the parent's bindings, and their own bindings shadow them without touching the parent. Transient parent bindings and autowired classes resolve with the child's overrides.
- **Self-binding:** `bind(Cls)` / `singleton(Cls)` without a concrete binds the class to itself. Tokens and abstract classes cannot self-bind (type error, plus a runtime `DiError` for tokens).
- **`has()`** counts explicit bindings only (searching up the chain). Autowirable classes don't count ([#112](https://github.com/Laratypes/Laratype/issues/112)).
- **Cycles:** the keys being resolved are tracked across the whole container tree, factories included. A cycle throws, and the container recovers for later resolutions.
- **Constructor params** come from the `DepsLookup` (see [Dependency metadata](#dependency-metadata)). A slot listed in `meta.optional` resolves to `undefined` when it is unresolved, or when its thunk returns `undefined`, so a JS default applies. Without metadata, only classes with no constructor params can be built; a rest-only constructor counts as no params, and a class whose params all have defaults is detected from its source and fails closed ([Resolution errors with fix hints](#resolution-errors-with-fix-hints)).
- **Inherited metadata stops at a longer constructor:** when the entry that applies to a class was declared on an ancestor and the class declares more params than the entry has slots (`cls.length > entry.slots.length`), the class counts as having no metadata and `make()` throws `Cannot autowire`. That is a subclass with its own constructor that no transform has seen (a class outside the app, or one built without the transform), for example an app controller extending a framework class that carries its own `[]` entry. A subclass without its own constructor (`cls.length === 0`) keeps inheriting. An inherited entry with no slots also fails closed for a subclass whose params all have defaults, which `cls.length` cannot see; an inherited entry with slots still applies positionally to such a subclass (known limit, [Resolution errors with fix hints](#resolution-errors-with-fix-hints)).
- `optional` only covers an unresolved slot or a thunk returning `undefined`. If the thunk returns a key that fails to resolve (for example an unbound token), `make()` still throws.
- **Inherited constructor without metadata (D14 [#512](https://github.com/Laratypes/Laratype/issues/512)):** a class without a constructor of its own needs the metadata of the constructor it inherits; without it the container answers `Cannot autowire`. When the entry is inherited or missing, `make()` walks up from the class while a class has no constructor of its own, and refuses at the first parent that takes params and has no metadata, naming it. It applies to parents written as a class, and a parent's params count as the class's own do, so a parent whose params all have defaults is refused, as that parent itself is. A class has no constructor of its own when its body has no `constructor` member, or when that constructor takes no params or one rest param and every `super(...)` call in it only passes them on (`super(...arguments)`, or `super(...args)` for the rest `args`), as a compiler writes for a class with fields. Any other constructor is its own, and so is one in a source that cannot be read with certainty: the class is then built. Two ways out: bind the class with a factory, or give it its own constructor that calls `super(...)` with the values it wants. A lookup without `hasOwn` that returns an entry for the class is authoritative.
- Abstract classes are guarded at the type level only in D1. The runtime guard is decided ([#112](https://github.com/Laratypes/Laratype/issues/112)): the [DI transform](#di-transform) flags every `abstract` class, and resolving a flagged class without a binding throws `No binding for abstract class <C>.` instead of autowiring it. The flag is read from the class itself only (`isAbstract()`), never inherited. The flag ([#101](https://github.com/Laratypes/Laratype/issues/101)) and the error ([#100](https://github.com/Laratypes/Laratype/issues/100)) are merged.

### Diagnostics
`DiError` messages (exact text; `<C>` is the class name or `<anonymous class>`, tokens print as `InjectionToken(<name>)`). A name stays on one line: control and format characters (`\p{Cc}` and `\p{Cf}`, the bidi controls included) are escaped as `\uXXXX`, backslashes as `\\`, a class whose `name` cannot be read or is not a string (a `static name()` method) prints `<anonymous class>`, and a non-class key that cannot be stringified prints `<unprintable key>`. `DiError` names escape every `\p{Cf}`:
- `No binding for <key>.`
- `No binding for abstract class <C>.`
- `Cannot bind <key> to itself: only a class can be self-bound.`
- `Cannot autowire <C>: its constructor takes <n> param(s) but no dependency metadata was found.`
- `Cannot resolve <C> constructor param #<i> \`<name>\`: type \`<TypeText>\` has no runtime value.`
- `Cannot resolve <C> constructor param #<i> \`<name>\`: its type resolved to undefined at runtime.`
- `Circular dependency: A -> B -> A`

The `` `<name>` `` part appears only when `meta.params` has a name. Each message above is the first sentence of the thrown text: resolution errors append a fix hint, listed under [Resolution errors with fix hints](#resolution-errors-with-fix-hints). `Cannot autowire <C>` also covers an entry inherited from an ancestor with fewer slots than `C`'s own constructor params, and an inherited constructor without metadata ([Container](#container)).

Type-only (`container.types.test.ts`): binding an unrelated class, a factory with the wrong return type, `instance()` with the wrong value type, self-binding an abstract class or a token.

### Example
[`examples/di/container.ts`](./examples/di/container.ts)

### Non-goals
- No decorators in D1 (see [#98](https://github.com/Laratypes/Laratype/issues/98)).
- No async factories or async resolution.
- No eager boot-time validation (see [#113](https://github.com/Laratypes/Laratype/issues/113)).

### Open questions
- Resolved: autowired classes default to transient, `has()` counts explicit bindings only, and abstract classes get a runtime guard through a transform flag ([#112](https://github.com/Laratypes/Laratype/issues/112)).
- **Interim behaviour:**
  - The container detects `@Inject`-vs-thunk conflicts (S3 condition 3) through the runtime decorator records ([Decorators](#decorators-inject-and-injectable)), with a fix hint ([Resolution errors with fix hints](#resolution-errors-with-fix-hints)).

### Acceptance
[#96 Done when](https://github.com/Laratypes/Laratype/issues/96)

---

## Dependency metadata

### Status
merged @ cfa85c3 (D1 [#96](https://github.com/Laratypes/Laratype/issues/96)). `DepsLookup.hasOwn?` proposed: PR [#408](https://github.com/Laratypes/Laratype/pull/408) @ 612c5ee7 (D10 [#298](https://github.com/Laratypes/Laratype/issues/298)).

### Public API
[`deps.ts` @ cfa85c3](https://github.com/Laratypes/Laratype/blob/cfa85c316eba81eb077a48a6a1994a7c36e00c7c/packages/core/src/deps.ts#L1-L36) · [`hasOwn?` @ 612c5ee7](https://github.com/Laratypes/Laratype/blob/612c5ee73be0dee1f8b1a367f966915b0d1bcea1/packages/core/src/deps.ts#L37-L37)

```ts
export interface UnresolvedSlot { unresolved: string; index: number }
export type DepSlot = (() => unknown) | UnresolvedSlot;   // lazy thunk to the key, or a marker for a type with no runtime value
export interface DepsMeta { params: string[]; optional?: number[]; abstract?: true }  // abstract: see isAbstract()
export interface DepsEntry { slots: DepSlot[]; meta?: DepsMeta }
export interface DepsLookup {
  get(cls: Function): DepsEntry | undefined;              // a Map/WeakMap satisfies this part
  hasOwn?(cls: Function): boolean;                        // whether get(cls) is cls's own entry, not an ancestor's
}
export const noDeps: DepsLookup;                          // default: no metadata
```

### Invariants
- There is one slot per constructor param and slots are never skipped, so `slots[i]` is param `i`. A trailing rest param gets no slot.
- Thunks are evaluated only at resolve time. That is why circular module imports work without `forwardRef`.
- `DepsLookup.get(cls)` returns the entry that applies to `cls`: its own entry, or the nearest ancestor's while `cls` declares no more params than that entry has slots (`cls.length <= entry.slots.length`; a subclass without its own constructor has `cls.length === 0`). A class with its own constructor and more params than the inherited entry has slots has no applicable entry, so the container throws `Cannot autowire` instead of building it with the ancestor's arguments ([Container](#container)). A constructor whose params all have defaults also has `cls.length === 0`, so an entry with slots cannot see its params; the container's source check covers the 0-slot case ([Resolution errors with fix hints](#resolution-errors-with-fix-hints)).
- `DepsLookup.hasOwn?(cls)` is the optional ownership signal for that source check: `false` says `get(cls)` returned an inherited entry, so the zero-length-constructor check applies; `true` says it is the class's own entry, and an omitted method makes every entry the lookup returns authoritative. `depsRegistry.hasOwn(cls)` is `getDeps(cls)?.owner === cls`; a `Map`/`WeakMap` lookup without the method is not second-guessed.
- `new Container()` without `deps` uses `noDeps`. Production code passes `{ deps: depsRegistry }` (see [Deps registry](#deps-registry)).

### Diagnostics
See [Container](#container): unresolved slots and thunks that return `undefined`.

### Example
[`examples/di/container.ts`](./examples/di/container.ts)

### Non-goals
- No metadata for methods (see [#158](https://github.com/Laratypes/Laratype/issues/158)).

### Open questions
- None recorded.

### Acceptance
[#96 Done when](https://github.com/Laratypes/Laratype/issues/96)

---

## Deps registry

### Status
merged @ 36ba917 (D2 [#97](https://github.com/Laratypes/Laratype/issues/97)). `depsRegistry: Required<DepsLookup>` (the required `hasOwn`) proposed: PR [#408](https://github.com/Laratypes/Laratype/pull/408) @ 612c5ee7 (D10 [#298](https://github.com/Laratypes/Laratype/issues/298)).

### Public API
[`registry.ts` @ 36ba917](https://github.com/Laratypes/Laratype/blob/36ba91736f5364f5f13c5cb662f70f8006329228/packages/core/src/registry.ts#L1-L64) · [`depsRegistry` @ 612c5ee7](https://github.com/Laratypes/Laratype/blob/612c5ee73be0dee1f8b1a367f966915b0d1bcea1/packages/core/src/registry.ts#L83-L83)

```ts
export function __laratype_deps<T extends Function>(cls: T, slots: DepSlot[] | null, meta?: DepsMeta): T;  // returns cls unchanged
export function hasOwnDeps(cls: Function): boolean;
export function isAbstract(cls: Function): boolean;  // own flag only, never inherited
export function getDeps(cls: Function): { owner: Function; entry: DepsEntry } | undefined;
export const depsRegistry: Required<DepsLookup>;  // hasOwn is present; new Container({ deps: depsRegistry })
```

### Invariants
- `__laratype_deps` is the call the [DI transform](#di-transform) emits. It stores the entry as an **own, non-enumerable, configurable** property under `Symbol.for('laratype.di.deps')`:
  - `configurable`, so an HMR re-run can register the class again;
  - `Symbol.for`, so two copies of `@laratype/core` in one bundle agree on the key.
- `meta.abstract` also sets an own flag under `Symbol.for('laratype.di.abstract')`, read by `isAbstract()`. With `slots: null` only the flag is stored, and no deps entry ([DI transform › Abstract classes](#di-transform)).
- `getDeps` walks from `cls` up the prototype chain. At each class it uses, in order:
  1. its own registered entry;
  2. otherwise its own `design:paramtypes`, for third-party decorated classes, only when `reflect-metadata` is loaded;
  3. otherwise it moves to the parent.

  So a class with its own constructor uses only its own params, and a class without one inherits the nearest ancestor's. An entry found on an ancestor is returned only while `cls.length <= entry.slots.length`; with a longer constructor `getDeps` returns `undefined`, the [fail-closed rule](#container).
- In the `design:paramtypes` fallback, `undefined`, `Object`, `String`, `Number`, `Boolean`, `Symbol`, `BigInt`, `Function`, `Array` and `Promise` become `{ unresolved }` slots (interfaces erase to `Object`). That entry has `meta.params = []`.
- `virtual:laratype/di` (the transform's helper import) maps to `@laratype/core` through the [Vite plugin `laratype:di`](#vite-plugin-laratypedi), merged ([#102](https://github.com/Laratypes/Laratype/issues/102)).
- `depsRegistry` is typed `Required<DepsLookup>`, so `depsRegistry.hasOwn(cls)` compiles without optional chaining.
- `reflect-metadata` is a devDependency of `@laratype/core` (tests only). The package never imports it.

### Diagnostics
None of its own. Resolution errors come from the [Container](#container).

### Example
[`examples/di/container.ts`](./examples/di/container.ts) calls `__laratype_deps` by hand to show what the transform emits.

### Non-goals
- No `@Inject` override records (see [#98](https://github.com/Laratypes/Laratype/issues/98)).

### Open questions
- None recorded.

### Acceptance
[#97 Done when](https://github.com/Laratypes/Laratype/issues/97)

---

## DI transform

### Status
merged @ 8dc389b (T1 [#101](https://github.com/Laratypes/Laratype/issues/101)). Snapshot and runtime tests merged @ d9e8df2 (T3 [#103](https://github.com/Laratypes/Laratype/issues/103)). The abstract-class flag is merged ([#101](https://github.com/Laratypes/Laratype/issues/101)). Wired into `sauf dev` by the [Vite plugin `laratype:di`](#vite-plugin-laratypedi), merged ([#102](https://github.com/Laratypes/Laratype/issues/102)). `sauf build` runs the same transform on the sources it re-emits ([build.md › Plugin chain](./build.md#plugin-chain), B2 [#126](https://github.com/Laratypes/Laratype/issues/126)) @ ad4acc41. The framework package builds run it through the [Bun build plugin](#bun-build-plugin), merged @ a574d16c ([#116](https://github.com/Laratypes/Laratype/issues/116)); the optional-peer rule (`optionalPeers`): proposed: PR [#453](https://github.com/Laratypes/Laratype/pull/453) @ 7c858edf (T6 [#328](https://github.com/Laratypes/Laratype/issues/328)).

### Public API
[`transform.ts` @ 7c858edf](https://github.com/Laratypes/Laratype/blob/7c858edf1413dd5bdd135c0154501b8e870facb1/packages/sauf/src/di/transform.ts#L1-L103)

```ts
export const DI_HELPER = '__laratype_deps';
export const DI_VIRTUAL_ID = 'virtual:laratype/di';
export const DI_DEFAULT_CLASS_NAME = '__laratype_default';
export interface DiTransformOptions {
  helperId?: string;        // module the helper is imported from; default 'virtual:laratype/di'
  injectNames?: string[];   // extra local names of the @Inject decorator
  optionalPeers?: readonly string[];   // peers the consumer may not install: a type imported from one gets no thunk
}
export interface DiTransformResult { code: string; map: SourceMap }   // magic-string SourceMap
export function transformDi(code: string, id: string, options?: DiTransformOptions): DiTransformResult | null;
```

Emitted shape (canonical):

```ts
import { __laratype_deps } from "virtual:laratype/di";
export class Notifier {
  constructor(@Inject(MAILER) private mailer: Mailer, public name: string, public clock: Clock = new Clock()) {}
}
__laratype_deps(Notifier, [() => MAILER, { unresolved: "string", index: 1 }, () => Clock],
  { params: ["mailer", "name", "clock"], optional: [2] });
```

### Invariants
- **Which classes:** every class with an **own constructor implementation** emits a call. A class with no own constructor emits nothing, so the runtime walks to the parent. An explicit `constructor() {}` emits `[]`. `constructor(...args) { super(...args) }` (first param is a rest) counts as no own constructor. `declare class` and overload signatures are skipped.
- **Abstract classes** (decided on [#112](https://github.com/Laratypes/Laratype/issues/112)): every `abstract` class is flagged with `abstract: true` in its meta.
  - With an own constructor, the flag is added to the normal call: `__laratype_deps(Port, [() => Clock], { params: ["clock"], abstract: true })`.
  - Without one (or with a rest pass-through), the call is flag-only: `__laratype_deps(Mid, null, { params: [], abstract: true })`. `null` slots register no deps entry, so a subclass still inherits the nearest ancestor's constructor deps.
  - The flag is stored apart from the deps entry and read with `isAbstract(cls)`, which checks the class itself only. It is never inherited. The container uses it for the runtime guard ([Container](#container)).
- **Returns `null`** when the file contains neither `constructor` nor `abstract` (a fast pre-check), when nothing is emitted, or on a syntax error, which SWC then reports.
- **Slots,** one per param, never skipped (a trailing rest gets none):

  | Param type | Slot |
  |---|---|
  | `@Inject(TOKEN)` (direct, aliased `Inject as X`, `ns.Inject`, or `injectNames`) | `() => TOKEN` (the type is ignored) |
  | Local class, value-imported name | `() => Name` |
  | Value-imported name from an optional peer (`optionalPeers`) | `{ unresolved: "Name", index }`: a thunk would make the dist import a package the consumer may not have installed |
  | `ns.Foo` where `ns` is a runtime value (`import * as ns`, TS namespace) | `() => ns.Foo` |
  | Generic `Repo<User>` | `() => Repo` (type args erased, so `Repo<User>` and `Repo<Post>` collide on one key; use a token to separate them) |
  | `Foo \| undefined`, `Foo \| null` | `() => Foo`, index added to `optional` |
  | `import type` / `{ type X }`, interface, type alias, type param, local enum, primitive, other union, array, function type, literal, `typeof x`, unbound global (`Date`, `Map`, `Promise`), ambient class, missing annotation | `{ unresolved: "<type text>", index }` (`"unknown"` when there is no annotation) |

- **`optional`** lists the indices of `?` params, params with a default, and nullable unions. A resolvable class type is still injected, so its JS default is ignored. Only an unresolved slot (or a thunk that returns `undefined`) falls back to `undefined`, which lets the default apply. An *imported* enum can't be told apart from a class, so it becomes a thunk. `meta.params` holds the param names (`#<i>` for destructured params).
- **Placement, class declarations:** the call is a statement placed **after** the class, on the class's closing line. Under SWC legacy decorators it therefore runs after `X = _ts_decorate(...)` and registers the final binding. An anonymous `export default class {}` gets the binding name `__laratype_default`, so its `.name` changes from `"default"`. If the file already has an identifier with that name, the binding is aliased `__laratype_default_1`, `_2`, and so on.
- **Placement, class expressions:** the expression is wrapped in place, `__laratype_deps(class { ... }, [slots], meta)`. Where NamedEvaluation would name the class, the wrap keeps the name: `const Expr = __laratype_deps({ ["Expr"]: class { ... } }["Expr"], [slots], meta)`. The key is computed, so a name of `__proto__` defines a property instead of setting the prototype. A class written as the value of `{ __proto__: class {} }` keeps the empty name, as in plain JS. That covers `const X = class {}`, assignments (`=`, `||=`, `&&=`, `??=`), object properties, static fields, defaults, casts and `export default`. A class expression passed as a call argument keeps its empty name, as before. See the T3 snapshot [`__snapshots__/class-expression/main.ts` @ 3aadec9](https://github.com/Laratypes/Laratype/blob/3aadec97eb5c5d05c8b09aa2b53e0303d8b55b26/packages/sauf/__tests__/di/__snapshots__/class-expression/main.ts).
- **Lines:** the transform adds no line break of its own: the import and the calls go on existing lines (the example above is wrapped for reading), so a map that tsc or SWC builds from the output keeps the source's line numbers. An `@Inject(...)` token or a qualified type name written over several lines is copied as written, with its line breaks, and the lines after it shift.
- **Helper import:** added once, after directives and any hashbang. If the file already has an identifier named `__laratype_deps`, the helper is aliased `__laratype_deps_1`, `_2`, and so on (only identifiers count, not strings or comments).
- **Scope model:** resolution honours declaration merging, class type params, function and block scopes, hoisted `var`, namespaces, and nested shadowing. A type name whose runtime value is shadowed at a different depth becomes unresolved.
- **Source maps:** the transform returns a magic-string map (`hires: 'boundary'`) with correct UTF-16 offsets for non-ASCII source. The transform doesn't chain maps itself. The T3 test pipeline (`__tests__/di/support/pipeline.ts`) chains it into SWC via `inputSourceMap`. In `sauf dev`, the [Vite plugin](#vite-plugin-laratypedi) returns it and Vite composes it with SWC's.
- **Cost** (S3): about 0.3 ms warm for 43 files with the pre-check.

### Diagnostics
The transform never throws on user code. Resolve-time failures surface as [Container](#container) `DiError`s.

### Example
Output snapshots: `packages/sauf/__tests__/di/` (`bun run test:di`). CI runs them since b560fc9.

### Non-goals
- No type checker. Decisions are purely syntactic, so inferred or aliased types that need checking are `{ unresolved }`.
- No `importStrategy: 'namespace'` (dropped from the S3 spike; `verbatimModuleSyntax` covers the case).
- No method params (see [#158](https://github.com/Laratypes/Laratype/issues/158)).

### Open questions
- None recorded.

### Acceptance
[#101 Done when](https://github.com/Laratypes/Laratype/issues/101) · [#103 Done when](https://github.com/Laratypes/Laratype/issues/103)

---

## ServiceProvider v2 and kernel boot

### Status
merged @ 468c2ec (D4 [#99](https://github.com/Laratypes/Laratype/issues/99)).

### Public API
[`ServiceProvider.ts` @ 468c2ec](https://github.com/Laratypes/Laratype/blob/468c2ec5b2ba51e92d52ebcd25c41128ea39067c/packages/support/src/ServiceProvider.ts#L1-L86) · [`serve.ts` @ 468c2ec](https://github.com/Laratypes/Laratype/blob/468c2ec5b2ba51e92d52ebcd25c41128ea39067c/packages/laratype/src/serve.ts)

```ts
// @laratype/support
export enum ServiceProviderType {
  CORE_PROVIDER = "core_provider",
  APP_PROVIDER = "app_provider",
  ROUTE_PROVIDER = "route_provider",
}
export const HTTP_APP: InjectionToken<Hono>;              // bound by Serve.getContainer(), before any provider runs
export class ServiceProvider {
  static type: ServiceProviderType;                        // ServiceProviderType.CORE_PROVIDER
  readonly app: Container;
  constructor(app: Container);
  register(): void | Promise<void>;                        // bindings only
  boot(): void | Promise<void>;                            // all bindings available
  down(): Promise<void>;
}
export class AppServiceProvider extends ServiceProvider {
  static type: ServiceProviderType;                        // ServiceProviderType.APP_PROVIDER
  apps: Hono;                                              // = app.make(HTTP_APP)
  bindings: [];                                            // unused 0.5 leftover
}
export abstract class RouteAppServiceProvider extends AppServiceProvider {
  static type: ServiceProviderType;                        // ServiceProviderType.ROUTE_PROVIDER
  abstract routes(): Array<Record<string, any>>;
}
export function bootProviders(app: Container, Providers: Array<typeof ServiceProvider>): Promise<Array<() => Promise<void>>>;

// laratype: `Serve` is the default export of serve.ts, re-exported by name
export { default as Serve } from "./serve";   // class Serve { static getContainer(): Container; /* abridged */ }
export { bootProviders } from "@laratype/support";
```

### Invariants
- **Two phases:** `bootProviders` instantiates every provider with the container, awaits `register()` on all of them in order, then awaits `boot()` on all of them in order. It returns the `down()` cleanups in **reverse** order.
- Providers receive the **container**, not the Hono app. Code that needs the app resolves `HTTP_APP` (`AppServiceProvider.apps` does this in its constructor).
- `Serve.getContainer()` lazily creates one container per process, `new Container({ deps: depsRegistry })` ([#102](https://github.com/Laratypes/Laratype/issues/102)), and binds `HTTP_APP` to `Serve.getInstance()`. `Serve.down()` resets both. Both the HTTP kernel and `sauf` commands boot providers through `bootProviders`.
- `HTTP_APP` is a plain module-level `token<Hono>("http.app")`: the `@laratype` packages are externals of the package builds, so every bundle gets the same token (B13 [#188](https://github.com/Laratypes/Laratype/issues/188)).
- `AppServiceProvider` binds `ModelBindingRegistry` in the app container, `RouteAppServiceProvider.boot()` binds `RouteRegistry` with the routes `routes()` returns, and `RequestKernel.register()` (before the app providers register) clears that registry's route bindings while keeping the models `DatabaseServiceProvider` put there (D7 [#114](https://github.com/Laratypes/Laratype/issues/114)). `AppServiceProvider.bindings` is an unused 0.5 leftover.

### Diagnostics
None of its own. Errors thrown in `register()` or `boot()` propagate and abort the boot.

### Example
[`examples/di/provider.ts`](./examples/di/provider.ts).

### Non-goals
- No `defineModule`. Modules are K2 [#153](https://github.com/Laratypes/Laratype/issues/153), see [Modules](#modules).
- No deferred providers.

### Open questions
- Resolved: `Serve.getContainer()` passes `{ deps: depsRegistry }`, so the kernel autowires classes with constructor deps ([#102 comment](https://github.com/Laratypes/Laratype/issues/102#issuecomment-6084336635)).

### Acceptance
[#99 Done when](https://github.com/Laratypes/Laratype/issues/99)

---

## Decorators: @Inject and @Injectable

### Status
merged ([#98](https://github.com/Laratypes/Laratype/issues/98)).

### Public API
[`decorators.ts`](../../packages/core/src/decorators.ts)

```ts
export interface InjectableOptions { scope?: Scope }   // default 'transient'
export function Inject<T>(token: Token<T>):
  (target: object, propertyKey: string | symbol | undefined, parameterIndex: number) => void;   // constructor param decorator
export function Injectable(options?: InjectableOptions): (target: Function) => void;           // class decorator
```

### Invariants
- **Legacy decorators only:** both are TypeScript `experimentalDecorators`. They work with the SWC config in `packages/sauf/src/plugins.ts` (`legacyDecorator: true`), with `decoratorMetadata` on or off.
- **`@Inject(token)`** marks a constructor param that has no runtime class (an interface, a primitive, or a generic that needs its own key). The [DI transform](#di-transform) reads it syntactically and emits `() => TOKEN`. At runtime the decorator also records `index → token` as an own, non-enumerable, configurable property of the class, under `Symbol.for('laratype.di.inject')`.
- **How the container uses the record**, for the class that owns the constructor (`getDeps(cls).owner`, so a class without its own constructor uses its parent's records):
  - An `{ unresolved }` slot, or a thunk that returns `undefined`, resolves the record's token. This covers a wrapper decorator (`const InjectMailer = () => Inject(MAILER)`), which the transform can't see.
  - A thunk that returns a different key throws the conflict error below.
  - The record takes precedence over `optional`, so an unbound token still throws `No binding for <key>.`
- **`@Injectable({ scope })`** is optional and is needed only for a non-default lifetime. The scope belongs to the class itself and is not inherited by subclasses.
  - An autowired class (no binding) with `scope: 'singleton'` is built once per container tree. The root container builds and caches it, so a child's overrides never leak into it, and `has()` stays `false`.
  - `bind(Cls)` and `bind(TOKEN, Cls)` without a `scope` option use the class's scope. An explicit `scope`, `singleton()` or `transient()` wins.
  - `@Injectable()` without a scope changes nothing: the class stays transient.

### Diagnostics
`DiError` messages (exact text):
- `Conflicting metadata for <C> constructor param #<i> \`<name>\`: transform says <A>, @Inject says <B>.` followed by a fix hint ([Resolution errors with fix hints](#resolution-errors-with-fix-hints)).
- `@Inject() is only supported on constructor parameters (found on \`<method>\`).` This is thrown when the class is defined. Method injection is planned → [#158](https://github.com/Laratypes/Laratype/issues/158).

Type-only (`decorators.test.ts`): `Inject('name')` (a string key is not a token) and an unknown scope (`Injectable({ scope: 'session' })`). `Injectable({ scope: 'request' })` is accepted since D6 ([Request scope and scope bubbling](#request-scope-and-scope-bubbling), merged @ 43aa6683).

### Example
[`examples/di/decorators.ts`](./examples/di/decorators.ts). SWC pipeline fixture: `packages/sauf/__tests__/di/fixtures/inject-core/`.

### Non-goals
- No TC39 (stage 3) decorators: they have no parameter decorators.
- The `request` scope is specified in [Request scope and scope bubbling](#request-scope-and-scope-bubbling) (merged @ 43aa6683, [#112](https://github.com/Laratypes/Laratype/issues/112)).

### Open questions
- Resolved: both are exported from `@laratype/core`, and the T1 fixture `inject-core` imports them from there ([#98 comment](https://github.com/Laratypes/Laratype/issues/98#issuecomment-6084336050)).

### Acceptance
[#98 Done when](https://github.com/Laratypes/Laratype/issues/98)

---

## Vite plugin `laratype:di`

### Status
merged ([#102](https://github.com/Laratypes/Laratype/issues/102)) (T2).

### Public API
[`packages/sauf/src/di/plugin.ts`](../../packages/sauf/src/di/plugin.ts)

```ts
export const DI_PLUGIN_NAME = 'laratype:di';
export const DI_RUNTIME_ID = '@laratype/core';                   // what `virtual:laratype/di` resolves to
export function laratypeDi(options?: DiTransformOptions): Plugin;  // Vite plugin; `options` go to `transformDi`
```

### Invariants
- **Order:** `enforce: 'pre'`, listed before `RollupPluginSwc` in `packages/sauf/src/plugins.ts`, so `transformDi` reads the TypeScript param types before SWC erases them.
- **Which files:** app `.ts`, `.tsx`, `.mts` and `.cts` files under the Vite root, with any query stripped. It skips `node_modules`, `.d.ts` files, virtual ids (`\0…`, `virtual:…`) and files outside the root. In the monorepo, `sauf dev` loads the framework packages from their `src`, outside the app root, so they are not transformed and `@laratype/core` never imports itself.
- **Virtual module:** `virtual:laratype/di` resolves to `@laratype/core`, first from the importing file, then through `laratype` when the app does not depend on `@laratype/core` itself. The resolution goes through the rest of the plugin chain, so in dev it is the same `src` module as a direct `@laratype/core` import.
- **Source maps:** the plugin returns the transform's map, and Vite composes it with SWC's, so positions point at the original source.
- **HMR restart:** the plugin keeps no per-server state except the root, which it reads in `configResolved`. On a `--hmr` restart, `dev.ts` reboots the app on the same server and Vite transforms changed files again. `__laratype_deps` registrations are configurable, so a re-run class registers again.
- **Kernel container:** `Serve.getContainer()` creates `new Container({ deps: depsRegistry })` ([#102 comment](https://github.com/Laratypes/Laratype/issues/102#issuecomment-6084336635)), so the kernel autowires classes with constructor deps through the generated metadata.
- **Controllers, middleware and policies:** the router resolves controllers with `Request.container().make()`, for `Route.api` and 0.5 routes (merged, H2a [#105](https://github.com/Laratypes/Laratype/issues/105); [http.md › Controller resolution](./http.md#controller-resolution)), and the request pipeline resolves every middleware and the 0.5 `can()` policy the same way (proposed: PR [#351](https://github.com/Laratypes/Laratype/pull/351) @ 9e9f4c4 (H21 [#269](https://github.com/Laratypes/Laratype/issues/269)); [http.md › Middleware and policy resolution](./http.md#middleware-and-policy-resolution)). `examples/basic` resolves its `GreetingController` from the request container through the `/api/greeting` contract route (no ad-hoc `RouteServiceProvider.boot()` route).

### Diagnostics
None of its own. The transform never throws on user code, and resolve-time failures are [Container](#container) `DiError`s.

### Example
`examples/basic`: `GreetingService` is injected into `GreetingController`'s constructor with no decorator, and `GET /api/greeting` resolves the controller from the kernel container. Test: `packages/sauf/__tests__/di/plugin.test.ts` (DI transform → SWC through Vite SSR).

### Non-goals
- `sauf build` does not load the Vite plugin: it runs the same transform and file rule on the sources it re-emits ([build.md › Plugin chain](./build.md#plugin-chain)).

### Open questions
- None recorded.

### Acceptance
[#102 Done when](https://github.com/Laratypes/Laratype/issues/102)

---

## Resolution errors with fix hints

### Status
merged ([#100](https://github.com/Laratypes/Laratype/issues/100)). The `Cannot autowire` hint (D9 [#270](https://github.com/Laratypes/Laratype/issues/270)) is merged (PR [#294](https://github.com/Laratypes/Laratype/pull/294) @ 414a336). D10 [#298](https://github.com/Laratypes/Laratype/issues/298) (`requiredBy`, the production and third-party wordings and zero-length constructors) proposed: PR [#408](https://github.com/Laratypes/Laratype/pull/408) @ 612c5ee7. The D10 follow-up (the constructor scan skips a heritage class expression) proposed: PR [#440](https://github.com/Laratypes/Laratype/pull/440) @ b71576b6. An inherited constructor without metadata is refused: proposed: D14 [#512](https://github.com/Laratypes/Laratype/issues/512) @ 49f0fc0c.

### Public API
None of its own: the messages of the `DiError`s that `Container.make()` throws. The table is `errors` in [`container.ts`](../../packages/core/src/container.ts).

### Invariants
- Each message starts with the base sentence listed in the Diagnostics of [Container](#container) or [Decorators](#decorators-inject-and-injectable), unchanged, so a match on the base sentence keeps working. The hint follows it.
- A param is named as `<C> constructor param #<i>`, plus `` `<name>` `` when `meta.params` has a name.
- `No binding for …` adds `Required by <param>.` when a constructor param asked for the key (the nearest requester in a nested graph). This covers the key from a transform thunk and the token from an `@Inject` record. A key passed to `make()` directly has no `Required by` part.
- `Cannot autowire …` adds `Required by <param>.` the same way, when a constructor param asked for the class, directly or through a binding.
- **Hint environment:** the dev hint keeps the plugin fix for app code but names the factory binding first, because the plugin only compiles files under the Vite root and cannot help a class outside the app (a third-party class). The production hint names only the factory: `sauf build` adds the metadata to app classes, so a missing entry is a class it did not see. Production is `__PROD__` when it is set, else `NODE_ENV=production`: the same check as the fallback-container warning and scope bubbling, read without importing http.
- **Zero-length constructors:** a class whose params all have defaults has `cls.length === 0`, so the length alone cannot tell it from `constructor()`. When its constructor is the class's first member, `build()` reads the source, counts the non-rest params and throws `Cannot autowire` with that count instead of calling `new cls()`; with a constructor that is not first, it falls back to `cls.length`. The reader skips JS whitespace (NBSP, `\v`, `\f`, U+2028/U+2029 and the BOM included), comments, strings, regex literals in operator position (`=`, `(`, `,`, `[`, a keyword such as `return` or `throw`, ...) and a balanced heritage expression before the class body, so a default like `/,/`, `/[(]/` or `/a\/b/` counts once, `4 / 2` stays a division, and `extends mixin({ constructor() {} })` does not mistake the object's constructor for the class body; when it cannot parse the list, a non-empty one reports one param rather than failing open, and a scan count below a non-negative integer `cls.length` is raised to it, while a non-numeric, NaN, negative or fractional static `length` is ignored and the source scan decides. This makes a class that used to be built with its defaults fail closed (`constructor(port = 5432)`), so a default meant as the value needs a factory binding. A rest-only constructor counts as no params (the transform treats a first rest param as no own constructor), and a class with a field before its constructor, a quoted `'constructor'(...)` key, or a source that cannot be read (a Proxy, a native class), is still built with `new cls()`: a known limit. A heritage class expression is skipped as a whole and then the subclass's own leading constructor is read, so `class B extends class { constructor() {} } { constructor(dep) { super() } }` fails closed with `takes 1 param(s)` instead of being built with an undefined argument. When the subclass has no constructor of its own, that parent's leading constructor is counted instead (through a chain of inline heritage classes), so `class A extends class { constructor(dep) {} } {}` and `class A extends class { constructor(x = 1) {} } {}` both fail closed with `takes 1 param(s)` instead of being built with an undefined argument or the parent's default (the all-default rule). Only a class expression that is the first token after `extends` is treated as the heritage class: a `class` inside a longer name (`Éclass`, `classÉ`), a property name (`obj. class`) or a private name (`#class`) is not read as one, and the scan does not read a class name such as `Myextends` as the keyword. A line comment immediately before a regex, and a regex whose pattern ends in `*/`, can make the count inexact (the list still fails closed). An `await` parameter name in a non-async constructor (`constructor(await = 1, b = await / 2)`) is read as the keyword, so the list reports one param (pre-existing limit). An `of` used as a parameter or variable before `/` in a constructor default (`of / 2`, `f(of / 2)`) is read as the for-of keyword, so the message's param count can be low (the container still refuses the class, known limit). An inherited entry with no slots also fails closed this way; an inherited entry with slots still applies positionally to an all-default constructor (known limit). A custom `DepsLookup`'s entry is authoritative unless its `hasOwn?(cls)` reports it inherited ([Dependency metadata](#dependency-metadata)).
- **Inherited constructor:** for a parent without metadata ([Container](#container)) the first sentence is followed by `It inherits the constructor of <Parent>.`, and the hint by `Or give <C> its own constructor that calls super(...) with the values it wants.`
- **Abstract classes:** a class flagged by the [DI transform](#di-transform) (`isAbstract(cls)`) with no binding throws instead of autowiring. The check reads the class's own flag, so a concrete subclass of an abstract class autowires normally, with the deps it inherits. A binding for the abstract class (`container.bind(Port, SmtpPort)`) resolves as usual.

### Diagnostics
`DiError` messages (exact text; `<P>` is `<C> constructor param #<i>` with its optional `` `<name>` ``, and `[Required by <P>.]` appears only when a param asked for the key):
- `No binding for <key>. [Required by <P>.] Fix: bind it in a service provider \`register()\`, e.g. \`container.bind(token, factory)\` or \`container.instance(token, value)\`.`
- `No binding for abstract class <C>. [Required by <P>.] Fix: bind it to a concrete class in a service provider \`register()\`, e.g. \`container.bind(<C>, Impl)\`.`
- `Cannot resolve <P>: type \`<TypeText>\` has no runtime value. Fix: add @Inject(token) to the parameter, or import the class as a value (not \`import type\`).`
- `Cannot resolve <P>: its type resolved to undefined at runtime. It is probably an interface/type imported without \`import type\`, or a circular import evaluated too early. Fix: use \`import type\` + @Inject(token), or import the class as a value.`
- `Conflicting metadata for <P>: transform says <A>, @Inject says <B>. Fix: use @Inject from @laratype/core directly (aliases/wrappers are invisible to the build transform).`
- `Cannot autowire <C>: its constructor takes <n> param(s) but no dependency metadata was found. [Required by <P>.] Fix: bind it with a factory in a service provider \`register()\` of the app container (the only fix for a class outside the app, such as a third-party class); for app code, the laratype:di plugin compiles it under \`sauf dev\`.`
- `Cannot autowire <C>: its constructor takes <n> param(s) but no dependency metadata was found. [Required by <P>.] Fix: bind it with a factory in a service provider \`register()\` of the app container; \`sauf build\` adds the metadata to app classes only, after \`tsc\`.` The first form is dev; the second is production (`__PROD__` true, or `NODE_ENV=production` when `__PROD__` is unset).

For a constructor inherited from a parent without metadata, either form reads `Cannot autowire <C>: its constructor takes <n> param(s) but no dependency metadata was found. It inherits the constructor of <Parent>. [Required by <P>.] <hint> Or give <C> its own constructor that calls super(...) with the values it wants.`

Every `make()` gets one of the two forms, for named and anonymous classes ([#270](https://github.com/Laratypes/Laratype/issues/270)). `<C>` is the class name or `<anonymous class>`, escaped onto one line as above. A class whose constructor is its first member reports the non-rest count read from its source; otherwise the count is a non-negative integer `cls.length`, or 0 when that static length is non-numeric, NaN, negative or fractional, so an all-default constructor is then built with `new cls()` and a partly defaulted one undercounts (known limit).

`Cannot bind …`, `Circular dependency: …` and the `@Inject()` placement error keep their base text.

Snapshot tests: [`packages/core/__tests__/errors.test.ts`](../../packages/core/__tests__/errors.test.ts) covers the D9 messages, D10's `requiredBy`, both hint forms, hostile class names and the zero-length constructors, a heritage class expression included.

### Example
See the snapshots in [`errors.test.ts`](../../packages/core/__tests__/errors.test.ts).

### Non-goals
- No eager validation of the whole graph at boot (see [Boot-time graph diagnostics](#boot-time-graph-diagnostics)).

### Open questions
- Resolved: the abstract-class guard reads the transform's own-class flag, never an inherited one ([#112](https://github.com/Laratypes/Laratype/issues/112)).

### Acceptance
[#100 Done when](https://github.com/Laratypes/Laratype/issues/100)

---

## Request scope and scope bubbling

### Status
merged @ 43aa6683 (PR [#327](https://github.com/Laratypes/Laratype/pull/327) → [#112](https://github.com/Laratypes/Laratype/issues/112), D6). The D10 follow-up (`bubble()` re-checks the scope after its dev warning) proposed: PR [#440](https://github.com/Laratypes/Laratype/pull/440) @ b71576b6.

### Public API
[`container.ts` @ 3b2d2fe](https://github.com/Laratypes/Laratype/blob/3b2d2fe506b4127f5c6edc7f09a4aa155c3450cf/packages/core/src/container.ts#L21-L22) (`Scope`), [`scoped()`](https://github.com/Laratypes/Laratype/blob/3b2d2fe506b4127f5c6edc7f09a4aa155c3450cf/packages/core/src/container.ts#L176-L181), [`createRequestScope()` and `dispose()`](https://github.com/Laratypes/Laratype/blob/3b2d2fe506b4127f5c6edc7f09a4aa155c3450cf/packages/core/src/container.ts#L235-L273) · [`Request.ts` @ 3b2d2fe](https://github.com/Laratypes/Laratype/blob/3b2d2fe506b4127f5c6edc7f09a4aa155c3450cf/packages/http/src/request/Request.ts#L356-L370) (`RequestKernel.boot()`) · [`settled()`](https://github.com/Laratypes/Laratype/blob/3b2d2fe506b4127f5c6edc7f09a4aa155c3450cf/packages/http/src/request/Request.ts#L372-L380) (`@internal`, tests only)

```ts
export type Scope = 'transient' | 'request' | 'singleton';
export interface InjectableOptions { scope?: Scope }   // @Injectable({ scope: 'request' }) is accepted

export class Container {
  // ...the D1 API (see Container), plus:
  scoped<T>(token: Newable<T>): this;                              // = bind(token, undefined, { scope: 'request' })
  scoped<T>(token: Token<T>, concrete: NoInfer<Concrete<T>>): this;
  createRequestScope(options?: ContainerOptions): Container;      // a child container for one request
  dispose(): Promise<void>;                                        // request scopes only
}
```

### Invariants
- **Request scope:** `createRequestScope()` returns a child container that also holds a per-request cache. Like `createChild()`, it sees the parent's bindings and its own bindings shadow them. A child of a request scope shares its cache. A request scope can start another one; the inner one has its own cache, and neither disposes the other's values.
- **Request-scoped keys** are `scoped()` bindings, `bind(..., { scope: 'request' })` bindings, bindings whose class has `@Injectable({ scope: 'request' })`, and unbound classes with `@Injectable({ scope: 'request' })` (autowired; `has()` stays `false`). Each is built once per request scope and cached there until `dispose()`:
  - The **request scope builds it**, so the scope's own bindings apply: `scope.instance(REQUEST_ID, id)` reaches a request-scoped class or factory bound on the app container. A factory receives the request scope.
  - The current request scope is the nearest one up the chain of the container `make()` was called on. A singleton's owner builds it above the request scope, so a request-scoped key it needs resolves in the request scope of the `make()` in progress. Resolution is synchronous, so concurrent requests never mix.
  - With no request scope, resolving a request-scoped key throws (see Diagnostics).
- `transient` and `singleton` keep their lifetimes inside a request scope. A transient that depends on a request-scoped key gets the request's value and needs no bubbling. `instance()` values never bubble. A class registered with `instance()` on a request scope is invisible to a container above it: a root singleton autowires a new blank instance and keeps it, so per-request identity must be a token (fails closed) or a `scoped()` binding (bubbles), never `instance()` on a class. In dev a root autowire that shadows one prints one warning per class per process.
- **Scope bubbling:** a singleton (a binding, or an autowired `@Injectable({ scope: 'singleton' })` class) that resolves a request-scoped key while it is built, directly or through transients or other singletons, becomes request-scoped for that key:
  - It is not cached as a singleton. Its first value is cached in the current request scope, and from then on it is built once per request scope.
  - It is still built by the container that owns its binding (the root for an autowired class), so a request scope's overrides of its other dependencies don't apply. A child of the request scope cannot override them either: `child.instance(TENANT)` is ignored, because the nearest request scope builds the value.
  - Outside a request scope it then throws like any request-scoped key.
  - In dev the container prints one `console.warn` per key per process. Copies of `@laratype/core` share the set through `Symbol.for('laratype.di.bubbleWarned')`. It is silent when `globalThis.__PROD__` is `true`, or when `__PROD__` is unset and `NODE_ENV` is `production`: the same check as the facade fallback warning.
- **`dispose()`** ends a request scope. It drops the cached values and calls `[Symbol.asyncDispose]()` (awaited), or else `[Symbol.dispose]()`, on each one that has it, newest first. A value cached under two keys (a factory that returns another request-scoped value) is disposed once, where it was first built. It runs every disposer that settles, then rethrows the failures as one `AggregateError`: a disposer that rejects doesn't stop the ones after it, but they run one at a time, so a disposer that never settles leaves the older values undisposed and the promise pending.
  - It never disposes a transient, a plain singleton or an `instance()` value; a singleton that bubbled is a request-scoped value, so it is disposed. It doesn't call a dispose method under another name (`dispose()`, `close()`).
  - A second `dispose()` does nothing. Once it has started, `make()` on that request scope, or on a plain child container of one (`createChild()`), throws `Request scope already disposed.` for every key, singletons and transients (and `instance()` values) included: the scope is spent, so nothing resolves through it. A nested request scope started before the disposal has its own cache, so it keeps resolving the keys whose resolution doesn't reach the disposed scope's cache; one that does throws the same error rather than filling a cache nothing disposes, such as a singleton the outer scope owns (`outer.singleton(Svc)`, `Svc` needing a request-scoped `Db`) built through a nested scope. A factory that starts the disposal while it builds throws too, instead of caching its value after the cache was cleared, and the value it built is never disposed (the disposal snapshot was taken before it existed): it leaks. A dev `console.warn` adapter that disposes the scope from inside the bubbling warning makes `bubble()` throw the same error instead of caching the singleton in the spent scope. A disposed scope can't start a new one with `createRequestScope()`.
- **HTTP:** the middleware of `RequestKernel.boot()` creates one request scope of the app container per request and puts it on the request: `ContextApi.getContainer()` and `RequestKernel.container()` return it, and controllers are resolved from it. It **starts** the scope's `dispose()` when the handler settles: after its response, or after it throws and the app's error handler has built the error response (that handler runs outside the request store). The middleware never awaits it, so a slow disposer does not delay the response and one that never settles does not hang the request. A failed disposal is logged once with `console.error` and never changes the response, and the rejection is handled on the promise that runs it, so it is never an unhandled rejection. Routes served without `RequestKernel` resolve from the app container (`ContextApi.getContainer()`): the app container when one is set, else the shared autowire-only fallback, which has no request scope.
  - A request-scoped value may briefly outlive the response. Work started inside the request and not awaited (a `setTimeout`, an unawaited promise) still reads that scope: `ContextApi.getContainer()` and `Request.container()` return it, not the root app container they returned before D6. Once the disposal has started, `make()` on it throws `Request scope already disposed.` for every key, singletons and transients (and `instance()` values) included, so such a call fails instead of resolving from the app container.
  - A streamed body must not use request-scoped values: the disposal may run while the body is still being read.
- `@laratype/core` imports no `node:*` module: the request scope is an object its caller owns. `@laratype/http` keeps it in the AsyncLocalStorage store of `ContextApi`.

### Diagnostics
`DiError` messages (exact text; `[Required by <P>.]` as in [Resolution errors with fix hints](#resolution-errors-with-fix-hints)):
- `Cannot resolve <key>: it is request-scoped but no request scope is active. [Required by <P>.] Fix: resolve it inside a request (from the container of \`createRequestScope()\`), or make it transient.`
- `Request scope already disposed.`
- `Only a request scope can be disposed.` The promise of `dispose()` rejects with it on a container that `createRequestScope()` did not return.

Other messages:
- `AggregateError`: `Failed to dispose <n> request-scoped value(s).`, with the disposers' errors in `errors`, newest value first.
- Dev warning (`console.warn`): `[@laratype/core] <C> is a singleton but depends on request-scoped <D>, so it is resolved once per request. Make <C> request-scoped (or transient) to silence this.` `<D>` is the first request-scoped key reached while `<C>` was built.
- Dev warning (`console.warn`): `[@laratype/core] <C> is bound in the active request scope, but a container above it autowired a new instance, so the request's value is ignored. Per-request identity must be a token or a scoped() binding, not instance() on a class.` Printed when a container above the active request scope autowires a class that scope binds itself; once per class per process (`Symbol.for('laratype.di.requestScopeBindingWarned')`), silent in production, and `<C>` is escaped like every name above.
- `console.error` from `RequestKernel`: `[@laratype/http] <METHOD> <path>: disposing the request scope failed`, followed by the `AggregateError`. It is logged once the response is resolved: the disposal is not awaited, so it never turns the request into a 500. Hono decodes the path, so control characters, C1 controls, U+200E/U+200F/U+061C, U+2028/U+2029 and the bidi controls (U+202A–U+202E, U+2066–U+2069) in it are escaped as `\uXXXX`, and a backslash as `\\` (`%0A` logs as `\u000a`, a literal `%5Cu000a` as `\\u000a`); a path without them logs unchanged, so a decoded newline cannot break or forge a line in the log, and the escape of a literal `\uXXXX` in the path stays distinct from the character it names (CWE-117).

Type-only (`container.types.test.ts`, `decorators.test.ts`): `scoped()` rejects what `singleton()` rejects (a wrong concrete type, self-binding an abstract class or a token), and an unknown scope name is a type error. `RequestKernel.settled()` (`@internal`) is typed `() => Promise<void>`.

### Example
[`examples/di/proposed/request-scope.ts`](./examples/di/proposed/request-scope.ts). Tests: [`packages/core/__tests__/requestScope.test.ts`](../../packages/core/__tests__/requestScope.test.ts) and [`packages/http/__tests__/routing/requestScope.test.ts`](../../packages/http/__tests__/routing/requestScope.test.ts) (parallel requests through Hono; the slow and failing disposers are awaited through the kernel's internal `settled()` hook instead of timing, a disposer that never settles stays pending on purpose and is proven not to hang the response, `make()` on a disposed scope is covered for a request-scoped key, a singleton, a transient and an autowired class, a nested request scope is pinned as still resolving the keys that bypass the outer cache after its disposal while a key it would get through that disposed scope throws, a factory that starts the disposal while it builds is pinned as throwing instead of caching and its orphan value is pinned as not disposed, a build that disposes the scope is pinned as throwing from `bubble()`, a warning adapter that disposes the scope inside the bubble warning is pinned as throwing instead of caching there, the dispose symbols are read lazily, a root autowire that shadows a class-key `instance()` warns once and keeps the blank instance, and the logged path is pinned for a decoded newline, a literal `\u000a`, a C1 control, U+2028, LRM/RLM/ALM and both bidi ranges).

### Non-goals
- No async factories or async resolution (as in [Container](#container)).
- No boot-time check for singleton → request dependencies: bubbling handles them when they resolve. Eager validation is [Boot-time graph diagnostics](#boot-time-graph-diagnostics).
- Request-scoped values are disposed once the handler's response is resolved, without delaying it, so a streamed body must not use them: the scope may be disposed while the body is still being read.

### Open questions
- Resolved: autowired classes stay transient, `has()` counts explicit bindings only, and abstract classes get the transform-flag guard ([#112](https://github.com/Laratypes/Laratype/issues/112); see [Container](#container)).

### Acceptance
[#112 Done when](https://github.com/Laratypes/Laratype/issues/112)

---

## Boot-time graph diagnostics

### Status
planned → [#113](https://github.com/Laratypes/Laratype/issues/113) (D5b).

### Design (non-binding)
Eager graph validation at boot, used by the `sauf build` verify step (B5 [#129](https://github.com/Laratypes/Laratype/issues/129)). It covers instance cycles with the token chain printed, singleton → request scope violations, and warnings for unused bindings.

### Acceptance
[#113 Done when](https://github.com/Laratypes/Laratype/issues/113)

---

## Container-backed registries and facades

### Status
- Registries: merged @ 714b11ba (PR [#362](https://github.com/Laratypes/Laratype/pull/362) → [#114](https://github.com/Laratypes/Laratype/issues/114), D7).
- Facades: merged @ a6fb351 (D8 [#115](https://github.com/Laratypes/Laratype/issues/115)). A4 [#151](https://github.com/Laratypes/Laratype/issues/151) then moved the `Auth` accessor onto the guards: it is `AuthService`, and `AuthManager` is the guard manager bound in the app container ([auth.md › Guards in the container](./auth.md#guards-in-the-container)).
- One app-container lookup (`appContainer()` / `peekAppContainer()`), used by facades, `ContextApi.getContainer()` and http's `Request.container()`; the facade application re-set rule; the label hardening (`<anonymous class>`, 100-character cap) and a dev warning for fakes dropped at the boot: facade re-set and the fakes warning merged @ 2f2d792d (PR [#409](https://github.com/Laratypes/Laratype/pull/409) → D11 [#318](https://github.com/Laratypes/Laratype/issues/318)); the shared lookup and labels: PR [#428](https://github.com/Laratypes/Laratype/pull/428) @ 07858359.
- Fallback warning quiet in tests (`NODE_ENV=test` / `VITEST`) and reset when an app container is set: proposed: PR [#447](https://github.com/Laratypes/Laratype/pull/447) @ 50a94060 (D10 [#298](https://github.com/Laratypes/Laratype/issues/298)).
- `Hasher` (`@laratype/support`): `make()` moves to salted scrypt and gains `check()`, `needsRehash()` and `isHashed()`: proposed: PR [#346](https://github.com/Laratypes/Laratype/pull/346) @ 74b7e8245a6f86832f6d048bb6a62ed79a33011e. `makeAsync()` and `checkAsync()` (scrypt off the event loop): proposed: PR [#393](https://github.com/Laratypes/Laratype/pull/393) @ 9fcf180c90f14c82afba0b2a143efe0a622ecf1b. `checkAsync()` also backs the dummy check of a login path that would otherwise skip scrypt (an unknown user, or a legacy or unparseable stored hash), so every login that reaches a password check costs at least one derivation. The login builds the dummy hash once per `Hasher` class (the cache key is the class, so a transient `bind(Hasher, CustomHasher)` shares one build; another class builds its own, at that class's algorithm and cost). The key is the class alone: two instances of one class that use different formats or costs share the first instance's dummy, so a format check that rejects the other format before deriving skips the padding. Expose one class per format and cost; a change that keeps the class keeps the old dummy until the process restarts. A Hasher with no class of its own (an object literal, a null-prototype object, or one whose `constructor` read throws) is keyed by its instance, so two object-literal Hashers never share a dummy; a transient factory that returns a new object-literal Hasher on each resolve therefore builds a new dummy on every request. The same holds for a Hasher class whose `constructor` read throws when it is bound transient: each request builds a new dummy, so an unknown user costs two derivations (the dummy `make` and its `check`) against one for a known user, a timing difference that can reveal accounts. Bind such a Hasher, or a literal factory, as a singleton. That padding is best effort: a password that is not a string, fields with no lookup value left, a lookup value that is not a string, a boolean or a finite number, or a rejected dummy build pay no derivation ([auth.md › Guards in the container](./auth.md#guards-in-the-container)): proposed: PR [#396](https://github.com/Laratypes/Laratype/pull/396) @ 488eeb65fe1e856ca03e748aa044e5ff6c4cbc2c. The dummy-hash key hardening (a throwing `constructor` read falls back to the instance key): proposed: PR [#403](https://github.com/Laratypes/Laratype/pull/403) @ 35fdcc6d3f80c086c9905f30d5c1fa3270136abc. The async `Model` credential cast, `Hash.trusted()` / `TrustedHash` / `isTrustedHash()` and the array/nested `findOneBy()` refusal: proposed: A8 [#350](https://github.com/Laratypes/Laratype/issues/350) in PR [#424](https://github.com/Laratypes/Laratype/pull/424) @ 5265573b.

### Design (non-binding)
- **D7:** `RouteRegistry`, `ModelBindingRegistry` and `DataSource` replace the 0.5 registries. `RouteRegistry` holds the route entries `RouteAppServiceProvider.boot()` binds. `ModelBindingRegistry` holds the 0.5 `Route.model` / `Route.bind` entries, the camelCase param → model name map and the app's model classes by name — and, since H14 [#163](https://github.com/Laratypes/Laratype/issues/163), the internal `routeModels` field (path param → model class) of the v1 implicit binding; `AppServiceProvider` binds it and `DatabaseServiceProvider` fills the models, the 0.5 map and `routeModels` when it loads the manifest's models. `DataSource` is the initialized TypeORM connection `DatabaseServiceProvider.boot()` binds; the 0.5 `DS` proxy reads it from the facade application (deprecated import). `RouteRegistry.current()` resolves the registry from the facade application, and `ModelBindingRegistry.current()` from the current request's container first; either binds an empty one there when it is missing (a bare Hono app, or a command booted without route providers and a database). `Route.model()` / `Route.bind()` throw when the container they would write has no `HTTP_APP` binding.
- Still on `globalThis`: `__laratype_config` and `__laratype_configs` (K1 [#152](https://github.com/Laratypes/Laratype/issues/152)), `__laratype_manifest` (the build manifest, [build.md](./build.md)) and `__laratype_env_file` (`EnvLoadServiceProvider`).

### Public API
[`facade.ts` @ 2f2d792d](https://github.com/Laratypes/Laratype/blob/2f2d792da15252de22e00b5879aa5918618e095d/packages/core/src/facade.ts) · [`container.ts` @ a6fb351](https://github.com/Laratypes/Laratype/blob/a6fb35126870a994c63c326c19615562028ef31e/packages/core/src/container.ts) · [`Hash.ts` @ 997d91adaad61d25256bc8c059de046922d8e91e](https://github.com/Laratypes/Laratype/blob/997d91adaad61d25256bc8c059de046922d8e91e/packages/support/src/security/Hash.ts) (PR [#424](https://github.com/Laratypes/Laratype/pull/424)) · [`Log.ts` @ a6fb351](https://github.com/Laratypes/Laratype/blob/a6fb35126870a994c63c326c19615562028ef31e/packages/log/src/support/Log.ts) · [`Auth.ts` @ ea7ab23](https://github.com/Laratypes/Laratype/blob/ea7ab23091a211129d1c95822eac5275eb66f74b/packages/auth/src/support/Auth.ts) (A4 PR #330) · [`RouteRegistry.ts` @ 714b11ba](https://github.com/Laratypes/Laratype/blob/714b11ba60f471735d3d3777b1f7409bbcfcdcfe/packages/support/src/registries/RouteRegistry.ts) · [`ModelBindingRegistry.ts` @ 714b11ba](https://github.com/Laratypes/Laratype/blob/714b11ba60f471735d3d3777b1f7409bbcfcdcfe/packages/support/src/registries/ModelBindingRegistry.ts) · [`serve.ts` @ cef74df9](https://github.com/Laratypes/Laratype/blob/cef74df9e7bc621884f9087e62cecde334ce9ccd/packages/laratype/src/serve.ts)

```ts
// @laratype/core
export interface FacadeClass<T> { readonly accessor: Token<T> }
export abstract class Facade {
  static readonly accessor: Token<object>;                          // set by each facade
  static setFacadeApplication(app: Container | undefined): void;
  static hasFacadeApplication(): boolean;                           // false while facades use the fallback container
  static getFacadeApplication(): Container;
  static fake<T>(this: FacadeClass<T>, fake: NoInfer<T>): () => void;
  protected static root<T>(this: FacadeClass<T>): T;
}
export function appContainer(): Container;                          // the app container, else the shared autowire-only fallback
export function peekAppContainer(): Container | undefined;         // ...without creating the fallback
export class Container {
  // ...the Container section's API, plus:
  swap<T>(token: Token<T>, value: NoInfer<T>): () => void;
}

// @laratype/support
export class Hasher {
  make(value: string): string;                                       // salted scrypt: $scrypt$N=16384,r=8,p=1$<salt>$<key> (base64)
  makeAsync(value: string): Promise<string>;                         // make() on the libuv pool; an overridden make() runs in its place
  check(value: string, hashed: string): boolean;                     // a make() hash, or a 0.5 sha256 hash
  checkAsync(value: string, hashed: string): Promise<boolean>;       // check() on the libuv pool; an overridden check() runs in its place
  needsRehash(hashed: string): boolean;                              // true unless make() wrote the hash
  isHashed(value: string): boolean;                                  // a hash make() wrote
  trusted(hashed: string): TrustedHash;                              // a seed/migration hash Model stores as-is; the accepted formats are isHashed()'s
}
export interface TrustedHash { readonly hash: string; /* Symbol.for('laratype.hash.trusted') brand */ }
export function isTrustedHash(value: unknown): value is TrustedHash;
export class Hash extends Facade { static readonly accessor: typeof Hasher; /* the same methods, static */ }
export class RouteRegistry {
  constructor(routes?: Array<Record<string, any>>);
  routes: Array<Record<string, any>>;                               // bound by RouteAppServiceProvider.boot()
  static current(): RouteRegistry;
}
export class ModelBindingRegistry {
  bindings: Record<string, any>;                                    // param → model class or (value) => model
  paramModelMap: Record<string, string>;                            // camelCase param → model name (0.5)
  models: Record<string, any>;                                      // model name → the app's model classes
  routeModels: Record<string, any>;                                 // @internal v1 implicit: path param → class (H14)
  static current(): ModelBindingRegistry;
  static container(): Container;                                    // current()'s container: the request's, else the facade application
}

// @laratype/log
export class LogManager {
  getLogger(): Logger;                                               // the 0.5 winston-backed Logger
  format(): any;
  info(message: any): void;
  error(message: any): void;
  warn(message: any): void;
  debug(message: any): void;
  emergency(message: any): void;
  alert(message: any): void;
  critical(message: any): void;
}
export class Log extends Facade { static readonly accessor: typeof LogManager; /* the same methods, static */ }

// @laratype/auth
export class AuthService {
  attempt<T extends Model>(user: T): Promise<false | Authenticated<T>>;
  user<T extends Model>(): Authenticated<T> | null;
  id<A>(): A;                                                        // throws "Method not implemented." as in 0.5
  isAuthenticated(): boolean;                                        // idem
  check(): boolean;                                                  // idem
  login<T extends Model>(user: T): Authenticated<T>;
  guard<T extends Model>(guardName: string): Authenticate<T>;
  logout(): Promise<void>;                                           // idem
}
export class Auth extends Facade { static readonly accessor: typeof AuthService; /* the same methods, static; attempt() stays an instance method as in 0.5 */ }
```

`AuthService` is stateless: it builds the per-guard handle of a call, and that handle resolves `@laratype/auth`'s `AuthManager` (the guards, bound in the app container by `PassportServiceProvider`, [auth.md › Guards in the container](./auth.md#guards-in-the-container)) from the current request's container. So `Auth.fake()` replaces the 0.5 methods, not the guards.

`appContainer()` is the one app-container lookup: the container `setFacadeApplication()` set, else the shared fallback. `ContextApi.getContainer()` returns the request store's container when a request serves the call, else `appContainer()`, so it always returns a container; http's `Request.container()` delegates to it. To tell whether code runs inside a request, read the request store (`ContextApi.getRequestStore().getStore()`), not `getContainer()`: outside a request the latter is the app container (D11 [#318](https://github.com/Laratypes/Laratype/issues/318)).

### Invariants
- A facade's static method resolves `accessor` from the facade application **on every call** and forwards to it. Facades cache nothing, so a binding change or a swap applies to the next call.
- `Hash`, `Log` and `Auth` call `<Facade>.root()`, not `this.root()`, so a detached call (`values.map(Hash.make)`) works as in 0.5.
- The facade application is the container set by `setFacadeApplication()`, else the shared fallback of `appContainer()`: one autowire-only container (`new Container({ deps: depsRegistry })`) shared by every facade and by `ContextApi.getContainer()` outside a request. Creating the fallback prints one `console.warn` in dev, once until an app container is set (`globalThis.__PROD__`, or `NODE_ENV=production` when `__PROD__` is unset); it ignores app bindings and shares the singletons it autowires. It is silent in a test run (`NODE_ENV=test`, or any non-empty `VITEST`) and does not set the once flag then; `setFacadeApplication(app)` resets the flag, so the fallback after it (a `sauf dev` restart included) warns again, while `setFacadeApplication(undefined)` alone does not. `Serve.getContainer()` sets its container as the facade application on every call (when the current one is not already its container), so once Serve is in use, Serve's container is the facade application: a facade application a test `afterEach` cleared, or a bare boot set, is replaced by the next call. `Serve.down()` unsets it when `peekAppContainer()` is still that container, without allocating a fallback. `ContextApi.getContainer()` is the request store's container inside a request, else the app container, and http's `Request.container()` delegates to it; to tell "inside a request", read the request store, not the container (D11 [#318](https://github.com/Laratypes/Laratype/issues/318)). A facade always resolves from the facade application (the root container), never from the request scope: a request-scoped accessor, or a singleton that bubbled, throws no-request-scope when a facade is called from handler code (the scope is only visible while its `make()` runs); resolve such a service from `Request.container()` / `ContextApi.getContainer()` instead (D12 [#337](https://github.com/Laratypes/Laratype/issues/337)). The state sits on `globalThis` under `Symbol.for('laratype.di.facade')`, so two copies of `@laratype/core` agree. `Facade.hasFacadeApplication()` reports whether `setFacadeApplication()` set one.
- **Booted app for the registries:** `bootProviders()` makes its container the facade application when none is set, so a bare boot's `Route.model()` / `Route.bind()` writes the registry the request path reads. That holds only while Serve is not in use: `Serve.getContainer()` makes Serve's container the facade application on every call, replacing a bare boot's. A failed boot unsets the facade application when this boot still owns it (`peekAppContainer() === app`). `Route.model()` / `Route.bind()` throw when the container `ModelBindingRegistry.current()` resolves from has no `HTTP_APP` binding, so a binder is never silently dropped for the implicit primary-key lookup; registry reads stay lenient (`route:list` reads the routes `RouteAppServiceProvider` bound, and a bare Hono app gets an empty `RouteRegistry`).
- The accessors of `Hash`, `Log` and `Auth` are concrete classes, so they autowire when unbound and the 0.5 call sites (`Hash.make()`, `Log.error()`, `Auth.user()`, `Auth.guard()`) keep their signatures: `AuthService` keeps the 0.5 methods and delegates `attempt()` to the guard, while `Hash.make()` returns a salted scrypt hash instead of 0.5's sha256 string (see the invariant below). `LogManager` keeps the 0.5 static logger cache, so the log file transport is created once per process, whatever the container.
- A provider replaces an implementation with `app.bind(Hasher, Impl)` (or `LogManager`, `AuthService`).
- A custom `Hasher` (another format) must override `make()`, `check()`, `needsRehash()` and `isHashed()` together: the last three only understand the scrypt format `make()` writes, so overriding `make()` alone breaks every login. The base `makeAsync()` and `checkAsync()` delegate to an overridden `make()` / `check()`, so a custom format that overrides the four sync methods keeps working on the login path; the fallback runs wherever that override runs it, and a format that wants its own derivation off the event loop overrides `makeAsync()` / `checkAsync()` too. `trusted()` accepts the format `isHashed()` accepts (plus the 0.5 sha256 hash when `isHashed()` is the base implementation), so a custom Hasher that overrides `isHashed()` keeps the trusted path; a format that does not can override `trusted()`.
- **Async verification:** `makeAsync()` and `checkAsync()` run the base scrypt derivation through `crypto.scrypt` (the libuv thread pool) with the same format, cost and length checks as `make()` and `check()`, and the same 0.5 sha256 support. Each pair accepts hashes the other wrote, so a `Model` write and the login can mix, and a malformed or wrong password is `false`, never a throw.
- `Hasher.make()` salts every hash (scrypt, a random 16-byte salt), so a password hash can't be matched in a query: the auth login looks the user up by its other fields, then calls `Hash.checkAsync()`, and `Model.findOneBy()` refuses the model's credential column ([database.md › Model](./database.md#model)). `check()` and `checkAsync()` also accept a 0.5 sha256 hash, and a successful login replaces it (`needsRehash()`, with `makeAsync()`) only when the update still matches the hash it checked. `Model.save()` / `update()` / `updateFor()` hash every value in the model's `static passwordField` (`password` by default) with `Hash.makeAsync()`, even a string in a hash format, so request input never chooses the stored hash; `Hash.trusted()` (a frozen `TrustedHash`; `isTrustedHash()` checks its own `Symbol.for` brand) is the only way to store a pre-hashed value, for a seeder or a 0.5 import. The cast rejects a non-string credential, or a `TrustedHash` at another key, before any repository call, and `findOneBy()` refuses the credential column in an object, an array of objects or a nested where. `check()` and `checkAsync()` refuse a stored hash at another cost, or with a shorter salt or key, without running scrypt.
- **`app.swap(token, value)`** binds `value` as an instance in that container (its children see it, its parent does not) and returns a restore function. Restore puts back the container's own previous binding, cached singleton included, or removes the binding when there was none. It does nothing when the token was bound again after the swap. Restore functions run in reverse order.
- **`Facade.fake(value)`** is `getFacadeApplication().swap(accessor, value)`, typed by the facade's accessor. A fake made after the facade application is set lives there. A fake made before it lives in the shared fallback; `setFacadeApplication(app)` replaces that fallback, so **every swap still active on it then — a `Facade.fake()` / `getFacadeApplication().swap()` made before the boot and not restored — is dropped**, and its restore function becomes a no-op that changes nothing in the app. The drop prints one `[@laratype/core]` dev warning per process (silent in production) naming the tokens, escaped onto one line: ``[@laratype/core] setFacadeApplication() dropped the shared fallback with unrestored fakes: <tokens>. Make the fake after the boot (for example in beforeEach after Serve.bootProvider()), or restore it before the boot.`` Fake after the boot (for example in `beforeEach` after `Serve.bootProvider()`) or restore the fake before it.
- A swap changes what the next `make()` returns. A singleton that resolved the token earlier, or while it was swapped, keeps the instance it got.
- **Two copies of a package:** the facade state is shared through `Symbol.for`, but an accessor is a per-copy class, so a binding made against another copy of `Hasher` (ESM vs CJS dist) is ignored: the same class-identity limit as the container.
- `Mail` has no implementation on master (`packages/mail` holds only `package.json`), so its facade comes with ML1 [#170](https://github.com/Laratypes/Laratype/issues/170) on this base.

### Diagnostics
- Resolving an unbound token accessor throws the container's `No binding for InjectionToken(<name>).` ([Container](#container)).
- `DiError`: `Facade <C> has no accessor.` when a facade class does not set `accessor`.
- `TypeError`: `[@laratype/support] Hash.trusted() takes a hash this Hasher's check() can verify. Pass a plain password to Hash.make() or Model.save() instead.` — a plain password, a foreign-cost scrypt hash or a format the bound Hasher cannot check; a non-string throws `Hash.trusted() takes a password hash, got <type>.`
- Dev warning, once until an app container is set: `[@laratype/core] No app container: facades and controllers use a shared autowire-only container, so app bindings do not apply and the singletons it autowires are shared for the process. Call Serve.getContainer() or setFacadeApplication() to use the app container.` — printed when `appContainer()` creates the fallback, silent in production and in a test run (`NODE_ENV=test`, or any non-empty `VITEST`, so `VITEST=false` counts), without setting the once flag then; `setFacadeApplication(app)` resets the flag, so the fallback after it (a `sauf dev` restart included) warns again, while `setFacadeApplication(undefined)` alone does not. After it prints, `appContainer()` returns an app container the warning adapter set meanwhile, if any.
- Dev warning, once per process: ``[@laratype/core] setFacadeApplication() dropped the shared fallback with unrestored fakes: <tokens>. Make the fake after the boot (for example in beforeEach after Serve.bootProvider()), or restore it before the boot.`` — printed when `setFacadeApplication(app)` replaces the fallback with active fakes; `<tokens>` is the comma-joined token name of each such fake (`InjectionToken(name)` for a token), with control and format characters (LRM/RLM/ALM and both bidi ranges included) and backslashes escaped onto one line, each name cut to 100 escaped characters plus `…`; a class whose `name` is not a string prints `<anonymous class>`. A dropped fake's restore is a no-op; silent in production, and the once flag is set only after the warning prints.
- `InternalException`: `[@laratype/http] Route.bind() ran before an app was booted: the model binding registry resolves from a container without an HTTP_APP binding, so the binding would be lost. Fix: call Route.bind() from a provider boot() of a booted app (Serve.getContainer() / bootProviders()).` — `Route.model()` throws it with its own method name.
- Type-only (`facade.test-d.ts`): a fake that does not match the accessor type, calling `root()` from outside the facade, a `swap()` value that does not match the token.

### Example
[`examples/di/proposed/facade.ts`](./examples/di/proposed/facade.ts)

### Non-goals
- No `__callStatic`-style proxy: each facade forwards its methods explicitly, so their types (generics included) stay as written.
- No fake classes with assertions (Laravel's `Mail::fake()`): `fake()` takes the fake instance.
- No registry accessors on the facades: the registries are container bindings (D7 [#114](https://github.com/Laratypes/Laratype/issues/114)), not `Hash`/`Log`-style facades.

### Open questions
- The `Mail` facade → [#170](https://github.com/Laratypes/Laratype/issues/170)

### Acceptance
[#114 Done when](https://github.com/Laratypes/Laratype/issues/114) · [#115 Done when](https://github.com/Laratypes/Laratype/issues/115) · [#318 Done when](https://github.com/Laratypes/Laratype/issues/318)

---

## Bun build plugin

### Status
merged @ a574d16c (PR [#324](https://github.com/Laratypes/Laratype/pull/324) → [#116](https://github.com/Laratypes/Laratype/issues/116), T4). A type imported from an optional peer gets no thunk, and `usesDi()` counts a required `@laratype/core` peer: proposed: PR [#453](https://github.com/Laratypes/Laratype/pull/453) @ 7c858edf (T6 [#328](https://github.com/Laratypes/Laratype/issues/328)).

### Public API
[`sauf/src/di/bun.ts` @ 7c858edf](https://github.com/Laratypes/Laratype/blob/7c858edf1413dd5bdd135c0154501b8e870facb1/packages/sauf/src/di/bun.ts), exported from [`sauf/src/di/index.ts` @ 7c858edf](https://github.com/Laratypes/Laratype/blob/7c858edf1413dd5bdd135c0154501b8e870facb1/packages/sauf/src/di/index.ts) next to the [Vite plugin](#vite-plugin-laratypedi) (internal to the repo: the `sauf` package entry does not export it).

```ts
export interface DiBunPluginOptions extends DiTransformOptions {
  include?: (path: string) => boolean;   // further filter, path with forward slashes; default: every file the checks let through
}
export interface DiBunPlugin {           // the subset of Bun's `BunPlugin` it uses, so sauf builds without bun-types
  name: string;
  setup(build: DiBunPluginBuilder): void;
}
export interface DiBunPluginBuilder {
  onLoad(
    options: { filter: RegExp },
    callback: (args: { path: string }) => Promise<{ contents: string; loader: 'ts' | 'tsx' } | undefined>,
  ): unknown;
}
export function laratypeDiBun(options?: DiBunPluginOptions): DiBunPlugin;   // name: 'laratype:di'
```

`optionalPeers` comes from [`DiTransformOptions`](#di-transform): `bun.build.js` passes the building package's `peerDependenciesMeta.<name>.optional` names, the app-side [Vite plugin](#vite-plugin-laratypedi) does not set it.

### Invariants
- **Same transform:** `onLoad` runs [`transformDi`](#di-transform) on the raw TypeScript, before Bun transpiles it, so the param types are still there. An app file gets the same calls from the [Vite plugin](#vite-plugin-laratypedi) under `sauf dev`. Monorepo `sauf dev` loads the framework packages from `src/`, outside the app root, and does not transform them, so there a framework class with constructor params still needs a binding.
- **Helper import:** `helperId` defaults to `@laratype/core` (`DI_RUNTIME_ID`), imported directly: no `virtual:laratype/di` to resolve, and `@laratype/core` stays an external of the package build. A `helperId` other than `undefined` wins.
- **Which files:** `.ts`, `.tsx`, `.mts` and `.cts`, except `.d.ts` files, `node_modules` and files `include` rejects; those fall through to Bun's own loader. A file with nothing to emit is returned unchanged.
- **`bun.build.js`:** the plugin runs on the ESM and CJS builds of every package that declares `@laratype/core` in `dependencies`, or in `peerDependencies` as a required peer (today `@laratype/http`, `@laratype/support`, `@laratype/auth`, `@laratype/database`, `@laratype/i18n`, `@laratype/log` and `laratype`; `usesDi()` is the check), on that package's own `src/` only. Other packages are built without it, so their `dist/` never imports a package they don't declare. `@laratype/core` is skipped, so it never imports itself.
- **Optional peers:** a constructor param typed with a value import from a package in the building package's `peerDependenciesMeta.<name>.optional` list gets no thunk: the slot is `{ unresolved: "T", index }`, so the dist never imports the peer and loads on a consumer that did not install it. `bun.build.js` passes that list as `optionalPeers`. A required param then fails with the container's unresolved-slot `DiError` unless it is `@Inject`ed or the class is bound; an optional param (`T | undefined`, `?`, a default) receives `undefined`. An `@Inject(TOKEN)` whose token comes from an optional peer keeps its thunk: the source already imports the token as a value, so that import is the source's own runtime dependency.
- **Guard:** a package whose entry build (the `entries` tasks of `scripts/alias.js`) imports `@laratype/core` at runtime (Bun metafile, after type erasure) while the plugin is off for it fails the build, naming the package and the source files: its dist would import core with no metadata to show for it. Add core to `dependencies`, or to `peerDependencies` as a required peer. A build task a package adds in its own `build.config.js` is not checked (known limit, T6 [#328](https://github.com/Laratypes/Laratype/issues/328) follow-up).
- **Result:** a framework class with an own constructor carries its metadata in `dist/`. For example `@laratype/http`'s `Request` is registered with `[() => HonoRequest]`, so `container.make(Request)` autowires it from `dist/` once `HonoRequest` is bound; without the plugin it throws `Cannot autowire`.
- **No source maps:** `bun.build.js` emits none, so the plugin returns no map.

### Diagnostics
None of its own: the plugin only reads the source and hands it back. A transform error carries the transform's own `[laratype:di]` message and fails the package build, and resolve-time failures are [Container](#container) `DiError`s: a required param whose type came from an optional peer fails with the unresolved-slot message, while an optional one gets `undefined`. `bun.build.js` fails a build that imports `@laratype/core` without the plugin, and names the files in the error. The package builds are minified, so a class in a `DiError` message from `dist/` shows its minified name.

### Example
`packages/sauf/__tests__/di/bun.test.ts`: the plugin hooks, then `container.make(Request)` against the built `@laratype/http` and `@laratype/core` (ESM and CJS) in a plain Node process, then the `build-fixtures/` packages built with Bun: one whose constructor is typed with an optional peer (its dist imports neither the peer nor a type), and the `@laratype/core`-without-the-plugin check. Run `bun run build` first.

### Non-goals
- Not the app build: `sauf build` runs the transform itself ([build.md › Plugin chain](./build.md#plugin-chain)).
- Packages that don't declare `@laratype/core` (as a dependency or a required peer) get no metadata until they do.

### Open questions
- None recorded.

### Acceptance
[#116 Done when](https://github.com/Laratypes/Laratype/issues/116)

---

## Method injection

### Status
planned → [#158](https://github.com/Laratypes/Laratype/issues/158) (T5, M3).

### Design (non-binding)
The transform also emits deps for handler params after `ctx` (`async store(ctx, mailer: Mailer)`) and for job `handle()` methods (Q1 [#169](https://github.com/Laratypes/Laratype/issues/169)). Constructor injection remains the primary style.

### Acceptance
[#158 Done when](https://github.com/Laratypes/Laratype/issues/158)

---

## Modules

### Status
planned → [#153](https://github.com/Laratypes/Laratype/issues/153) (K2, M3). Depends on D4 #99.

### Design (non-binding)
- **Optional:** NestJS-style modules for large apps split by domain. An app made of plain providers keeps working.
- **Shape:** `defineModule({ providers, routes, imports })`, where `providers` lists `ServiceProvider` classes ([ServiceProvider v2 and kernel boot](#serviceprovider-v2-and-kernel-boot)), `routes` lists the module's route wiring ([http.md › Router v2](./http.md#router-v2)): contract routes take their URL from the contract tree and have no prefix, and ad-hoc routes take their path as written, or under `r.prefix()` / `r.group()` ([http.md › Ad-hoc routes](./http.md#ad-hoc-routes), [Prefixes and groups](./http.md#prefixes-and-groups-on-ad-hoc-routes)); `imports` lists other modules.
- **Layout:** modules sit in the optional `app/modules/` ([overview.md › Project structure](./overview.md#project-structure)).

### Open questions
- How a module is registered with the kernel → [#153](https://github.com/Laratypes/Laratype/issues/153)
- How a module's contracts fit the `app/api` contract tree and `Route.api` → [#153](https://github.com/Laratypes/Laratype/issues/153)

### Acceptance
[#153 Done when](https://github.com/Laratypes/Laratype/issues/153)
