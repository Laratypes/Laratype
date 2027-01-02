---
area: auth
packages: ["@laratype/auth"]
issues: [119, 120, 121, 122, 151, 179, 180, 228, 335]
verified-against: Laratype@d70daa7
last-verified: 2026-10-09
---

# Auth (`@laratype/auth`), skeleton

> **Skeleton.** Every section but [Guards in the container](#guards-in-the-container) (merged), [Typed Register](#typed-register) (proposed), [Policies and gates](#policies-and-gates) (proposed) and [Authentication from the contract](#authentication-from-the-contract) (merged) is planned. `@laratype/auth` on master is the 0.5 package: guards in `packages/auth/src/guard` and `passport`, policies in `packages/auth/src/policies`, and gates in `packages/auth/src/gate`. This file lists the planned work and a short, non-binding design so that agents don't build against plan sketches. Signatures are added when the issues land.

| Section | Status |
|---|---|
| [Typed Register](#typed-register) | proposed: PR [#363](https://github.com/Laratypes/Laratype/pull/363) @ 2ecef6d → #119 |
| [Authentication from the contract](#authentication-from-the-contract) | merged @ 7040fd07 (PR [#414](https://github.com/Laratypes/Laratype/pull/414)) → #120 |
| [Policies and gates](#policies-and-gates) | proposed: PR [#394](https://github.com/Laratypes/Laratype/pull/394) @ 4d6d8089 → #121; route integration: merged @ eef408a8 (PR [#416](https://github.com/Laratypes/Laratype/pull/416)) → #122 |
| [Guards in the container](#guards-in-the-container) | merged @ ea7ab23; `attempt()` password check proposed: PR [#346](https://github.com/Laratypes/Laratype/pull/346) @ 74b7e8245a6f86832f6d048bb6a62ed79a33011e; async password check proposed: PR [#393](https://github.com/Laratypes/Laratype/pull/393) @ 9fcf180c90f14c82afba0b2a143efe0a622ecf1b; composite-key rehash and login timing proposed: PR [#396](https://github.com/Laratypes/Laratype/pull/396) @ 488eeb65fe1e856ca03e748aa044e5ff6c4cbc2c; guard claim, model claim, HS256 and guard identity proposed: PR [#358](https://github.com/Laratypes/Laratype/pull/358) @ f37c318ebfb442892b273bd23d40a6fffe55543d; dummy-hash key hardening and the Hasher format/cost rule proposed: PR [#403](https://github.com/Laratypes/Laratype/pull/403) @ 35fdcc6d3f80c086c9905f30d5c1fa3270136abc; the async credential cast and the boot `passwordField` check: proposed: A8 [#350](https://github.com/Laratypes/Laratype/issues/350) in PR [#424](https://github.com/Laratypes/Laratype/pull/424) @ 5265573b; the per-app passport, its module-global strategy fallback, the per-request strategy object and name lists, and the env load order proposed: PR [#449](https://github.com/Laratypes/Laratype/pull/449) @ 7d1941d6 (A7 [#338](https://github.com/Laratypes/Laratype/issues/338)); `attempt()` lookup value check proposed: PR [#476](https://github.com/Laratypes/Laratype/pull/476) @ c014649b; login lookup model scope ([#479](https://github.com/Laratypes/Laratype/issues/479), A13) proposed: PR [#478](https://github.com/Laratypes/Laratype/pull/478) @ 5b4889b81eb84d9835aa423b4c74ea11edbe12b1; the token guard's primary key rule, the `last_used_at` write and the login lookup follow-ups are proposed: [#487](https://github.com/Laratypes/Laratype/issues/487) (A14), [#151](https://github.com/Laratypes/Laratype/issues/151) @ 3c802a8e503a5c084beb5ab858db71de6acc71af; model scope override form proposed: [#524](https://github.com/Laratypes/Laratype/issues/524) (H64) @ [6626323d](https://github.com/Laratypes/Laratype/commit/6626323d4982021477676f9956fde911e6bf1e07) |
| [OAuth2 server](#oauth2-server) | planned → #179, #180 |

---

## Typed Register

### Status
proposed: PR [#363](https://github.com/Laratypes/Laratype/pull/363) @ 2ecef6d ([#119](https://github.com/Laratypes/Laratype/issues/119), A1, M2).

### Public API
[`packages/auth/src/Register.ts` @ 2ecef6d](https://github.com/Laratypes/Laratype/blob/2ecef6d/packages/auth/src/Register.ts); `GuardUser` is the A2 #120 addition, merged @ 7040fd07 (PR [#414](https://github.com/Laratypes/Laratype/pull/414); [`Register.ts` @ 7040fd07](https://github.com/Laratypes/Laratype/blob/7040fd0743287171c076544a14ed9cb0b83c6d2a/packages/auth/src/Register.ts)).

```ts
// @laratype/auth
export interface Register {}

export type RegisteredUser<R = Register> = R extends { user: infer U extends Model } ? U : Model;
export type GuardName<R = Register> = R extends { guards: infer G } ? keyof G & string : string;
// A2 #120, merged @ 7040fd07: `{ user: Admin }` gives Admin, `true` (or no entry) the app's RegisteredUser; `true` is the default guard.
export type GuardUser<A extends true | GuardName = true> = ...;
```

An app fills `Register` once, by module augmentation: `user` is its user model, and each guard is `true` (the app's
user) or `{ user: <model> }`. `Auth` and `AuthService` come from [`packages/auth/src/support/Auth.ts` @ 2ecef6d](https://github.com/Laratypes/Laratype/blob/2ecef6d/packages/auth/src/support/Auth.ts), `AuthManager` from [`packages/auth/src/guard/AuthManager.ts` @ 2ecef6d](https://github.com/Laratypes/Laratype/blob/2ecef6d/packages/auth/src/guard/AuthManager.ts), and `AuthVerification` from [`packages/auth/src/verifications/AuthVerification.ts` @ 2ecef6d](https://github.com/Laratypes/Laratype/blob/2ecef6d/packages/auth/src/verifications/AuthVerification.ts):

```ts
// @laratype/auth
export class AuthService {
  attempt<T extends Model>(user: T): Promise<false | Authenticated<T>>;
  user<T extends Model = RegisteredUser>(): Authenticated<T> | null;
  login<T extends Model>(user: T): Authenticated<T>;
  guard<T extends Model = RegisteredUser>(guardName: GuardName): Authenticate<T>;
}

export class Auth extends Facade {
  /* the same methods, static; attempt() stays an instance method as in 0.5 */
}

export class AuthManager {
  guard<User = any>(name?: GuardName): TokenGuard<User>;
}

export class AuthVerification {
  static guard(guardName: GuardName): TokenGuard<any>;
}
```

`Authenticate<T>` is the per-guard handle of a call (`user(): Authenticated<T> | undefined`, `attempt(fields): Promise<false | Authenticated<T>>`); `Authenticated<T>` is the unchanged wrapper (`getUser(): T`, `generateToken(options)`).

### Invariants
- **Type-only.** The registry has no runtime value: A1 changes no guard lookup, no config shape and no runtime behaviour. `Auth.user()` still returns the `Authenticated` wrapper (D8 #115), not the model, and `.getUser()` gives the user.
- **The registered user is the default type argument.** `Auth.user()` with no type argument is `Authenticated<Register['user']> | null` (for example `Authenticated<User> | null`) once the app registers `user`; `Auth.guard(name).user()` is `Authenticated<User> | undefined`, and `Auth.guard(name).attempt(fields)` is `Promise<false | Authenticated<User>>`. An explicit type argument still wins: `Auth.user<Admin>()` is `Authenticated<Admin> | null`.
- **Guard names.** Once `guards` is registered, `Auth.guard(name)`, `AuthService.guard(name)`, `AuthVerification.guard(name)` and `AuthManager.guard(name)` accept only `keyof Register['guards']`. The default guard (no name) is not affected. `Passport.authenticate(name)` keeps passport's `string | string[] | Strategy`: it runs any passport strategy, not only an auth guard.
- **Before a registration.** `RegisteredUser` is `Model` and `GuardName` is `string`, so 0.5 code keeps its types: `Auth.user()` is `Authenticated<Model> | null`, `Auth.user<User>()` compiles, and every string is a guard name.
- **Registry values are `true` or `{ user }`.** The keys of `Register['guards']` type the names; A2 #120 reads each value to type `GuardUser`: `true` is the app's `RegisteredUser`, `{ user: Admin }` is `Admin`. `Auth.guard(name)` still returns `RegisteredUser` until its own generic reads the guard (A2 leaves the runtime APIs as they were).
- **Boundary with the contract.** `@laratype/contract` stays browser-pure and never imports `@laratype/auth`. A2 #120 links the two registries: `@laratype/auth` augments the contract's empty `AuthRegisterLink` with `{ user: RegisteredUser; guards: { [K in GuardName]: GuardUser<K> } }`, and the contract derives `GuardName` and `GuardUser<A>` from it (plus its own `GuardRegistry` for a contract-only app). The app writes `Register` once.

### Diagnostics
- **Wrong guard name (type-level).** `Auth.guard('nope')` (and the other guard-name APIs) fails with `Argument of type '"nope"' is not assignable to parameter of type '"api" | "web" | "admin"'`, naming the registered guards. `Auth.guard('web')` compiles.
- **Runtime.** The registry never replaces the runtime check: an unknown name that got past the types throws `[@laratype/auth] Auth guard "<name>" is not defined in app/config/auth.ts.` (`AuthManager`).
- **Missing registration.** No type error: `Auth.user()` is `Authenticated<Model> | null` (today's 0.5 type) and `Auth.guard('anything')` compiles, as in 0.5.

### Example
[`examples/auth/proposed/typed-register.ts`](./examples/auth/proposed/typed-register.ts); the type tests are `packages/auth/__tests__/typedRegister.test-d.ts` (registered) and `packages/auth/__tests__/typedRegister.test.ts` (the unregistered fixture).

### Non-goals
- No runtime registry check.
- No change to the contract's `GuardRegistry` or to `auth: '<guard>'` beyond A2's link: `auth: '<guard>'` accepts the names of both registries.
- `Auth.user()` does not return the bare model: the `Authenticated` wrapper stays.

### Open questions
- Resolved by A2 #120: `Register['guards']` is linked to the contract's `GuardRegistry` through `AuthRegisterLink` (auth may import contract, never the reverse).

### Acceptance
[#119 Done when](https://github.com/Laratypes/Laratype/issues/119)

---

## Authentication from the contract

### Status
merged @ 7040fd07 (PR [#414](https://github.com/Laratypes/Laratype/pull/414), [#120](https://github.com/Laratypes/Laratype/issues/120), A2, M2), with the contract types of [#228](https://github.com/Laratypes/Laratype/issues/228) (C4b). The link is `AuthRegisterLink` in [`packages/contract/src/capabilities.ts` @ 7040fd07](https://github.com/Laratypes/Laratype/blob/7040fd0743287171c076544a14ed9cb0b83c6d2a/packages/contract/src/capabilities.ts); the enforcement is `auth()` and `registerContractAuth()` in [`packages/auth/src/contractAuth.ts` @ 7040fd07](https://github.com/Laratypes/Laratype/blob/7040fd0743287171c076544a14ed9cb0b83c6d2a/packages/auth/src/contractAuth.ts) and [`packages/http/src/routing/api/contractAuth.ts` @ 7040fd07](https://github.com/Laratypes/Laratype/blob/7040fd0743287171c076544a14ed9cb0b83c6d2a/packages/http/src/routing/api/contractAuth.ts).

### Public API

```ts
// @laratype/contract: the link auth fills once, and what it derives
export interface GuardRegistry {}                        // contract-only apps: declare module '@laratype/contract' { interface GuardRegistry { api: true } }
export interface AuthRegisterLink {}                     // empty here; @laratype/auth augments it
export type GuardName = (keyof GuardRegistry & string) | (AuthRegisterLink extends { guards: infer G } ? keyof G & string : never);
type LinkedUser = AuthRegisterLink extends { user: infer U } ? U : unknown;
type LinkedGuards = AuthRegisterLink extends { guards: infer G } ? G : {};
export type GuardUser<A = AuthOption> = A extends true ? LinkedUser : A extends string ? (A extends keyof LinkedGuards ? LinkedGuards[A] : LinkedUser) : never;
export type AuthOption = true | GuardName;

// @laratype/http: the slot @laratype/auth fills on import (internal; the public API is the two functions)
const CONTRACT_AUTH: unique symbol;                      // Symbol.for('laratype.http.contractAuth')
export type ContractAuthFactory = (guard: true | string) => TypedMiddleware;
export function registerContractAuth(factory: ContractAuthFactory): void;
export function contractAuth(): ContractAuthFactory | undefined;   // undefined unless the slot holds a function

// @laratype/auth: the guard is an argument; a type argument alone (`auth<'admin'>()`) is a compile error
export function auth(): TypedMiddleware<{ user: GuardUser<true> }>;
export function auth<G extends true | GuardName>(guard: G): TypedMiddleware<{ user: GuardUser<G> }>;

declare module '@laratype/contract' {                    // done by @laratype/auth on import
  interface AuthRegisterLink {
    user: RegisteredUser;
    guards: { [K in GuardName]: GuardUser<K> };
  }
}
```

The app writes `Register` once (auth.md › Typed Register): `guards: { web: true; api: true; admin: { user: Admin } }`. `web` and `api` resolve to `Register['user']`; `admin` to `Admin`. `Route.api` reads the contract's resolved `auth` and prepends the middleware at `mount()`; an API route writes no `.middleware(auth())`.

### Invariants
- **Declared in the contract, applied by the framework.** `auth: true | '<guard>'` on a scope, a contract or an endpoint; the nearest level wins, and `.public()` opts the endpoint out ([contract.md › Capabilities and derived errors](./contract.md#capabilities-and-derived-errors)). `true` is the default guard of `app/config/auth.ts`.
- **Order.** `mount()` prepends the auth middleware to the route pipeline, before the route middleware (a short-circuit cannot skip it), before `r.bind()` bindings, before input validation and before the handler. A 401 therefore comes before a 404 or a 422, and never says whether a row exists. `RouteEntry.middleware` stays what the app declared.
- **Fail closed.** A route whose resolved auth is set while no factory is registered fails `mount()`: `[@laratype/http] Route.api: <route name>: the contract declares auth, but @laratype/auth is not imported.` Importing `@laratype/auth` is what makes enforcement available.
- **The slot is untrusted.** `contractAuth()` returns the `Symbol.for('laratype.http.contractAuth')` value only when it is a function; anything else behaves as "not imported", so `mount()` fails closed. `registerContractAuth()` accepts the same factory twice; `@laratype/auth` brands its factory (`Symbol.for('laratype.auth.contractAuthFactory')`, non-enumerable and read-only), so a branded factory replaces another branded one (last wins: a reloaded module or a second copy of the package) while any other different function throws and a non-function value is replaced. The brand is not a security boundary (any in-process code can set it): it only tells a second copy of `@laratype/auth` from an unrelated value.
- **One registry.** `@laratype/auth` augments the contract's `AuthRegisterLink`; `GuardRegistry` alone still works for a contract-only app (its guard names type `auth: '<guard>'`, and its user type is `unknown`). The contract stays browser-pure and imports nothing from auth; auth imports `@laratype/contract` and throws its derived `errors.unauthorized()`.
- **Runtime.** `authManager().guard(auth === true ? undefined : auth).user(request)`. No user: throw the derived 401 `{ code: 'UNAUTHORIZED', message: 'Unauthenticated.' }`. Otherwise `setAuthenticatedUser(user, guard.name)` (A6 #335: `Auth.user()` / `Auth.login()` sign for the authenticating guard), then `next({ user })`.
- **Types.** Per endpoint the route proof adds `{ user: GuardUser<ResolvedAuth<...>> }` to the provided context, and nothing on a public route. Route middleware extensions still win, last wins, as at runtime. A handler that requires `user` on a route without auth gets its own diagnosis, and a `user` of another type than the guard's is reported at the guard (Diagnostics).
- **`auth()` elsewhere.** The same middleware works on an ad-hoc route (`r.middleware(auth('api')).get(...)`) and in a manual `RequestKernel.handle({ middleware: [auth('api')] })`.
- **0.5 routes are unchanged:** they keep `AuthGuard` and its two 401s.

### Diagnostics
- `` <c>.<e>: handler requires `user`, route has no auth (add auth: true or a guard to the endpoint, its contract or a scope) `` (type-level, the route proof)
- `` <c>.<e>: `user` of the ctx does not match the guard's user type (the auth capability's guard) `` (type-level, the route proof)
- `[@laratype/http] Route.api: <route name>: the contract declares auth, but @laratype/auth is not imported.` (`mount()`; fail closed)
- `[@laratype/http] registerContractAuth(): the contract auth factory is already registered (<factory>), so a second, different factory would replace it. Fix: import @laratype/auth once, or remove the other package that registers the slot.` (at import of a second, different factory)
- A wrong guard name (`auth: 'nope'`) is the existing argument error that names the registered guards, and the runtime `[@laratype/auth] Auth guard "<name>" is not defined in app/config/auth.ts.` (AuthManager).

### Example
[`examples/auth/proposed/contract-auth.ts`](./examples/auth/proposed/contract-auth.ts). Runtime tests: [`packages/auth/__tests__/contractAuth.test.ts`](../../packages/auth/__tests__/contractAuth.test.ts) (401 without a user, a named guard, `.public()`, the nearest level, `Auth.user()` / `Auth.login()` guard identity, 401 before 422 and before route middleware, a scope guard, the ad-hoc/manual use, a second evaluation of the module) and [`packages/http/__tests__/routing/contractAuth.test.ts`](../../packages/http/__tests__/routing/contractAuth.test.ts) (fail closed, the untrusted slot, the same/different factory, the branded replacement, the middleware order, `.public()`); type tests: `packages/http/__tests__/routing/contractAuth.test-d.ts` and `packages/auth/__tests__/typedRegister.test-d.ts`.

### Non-goals
- No policy check in the guard: authentication answers the 401 only, and the contract's `authorize` policies run after it ([Policies and gates](#policies-and-gates), H8 [#122](https://github.com/Laratypes/Laratype/issues/122)).
- No model binding: `r.bind()` is H7 #118.
- No 403 from the guard: an unverified or locked account is a domain error the guard throws, declared with `throws` ([contract.md › Domain errors](./contract.md#domain-errors)).

### Acceptance
[#120 Done when](https://github.com/Laratypes/Laratype/issues/120)

---

## Policies and gates

### Status
proposed: PR [#394](https://github.com/Laratypes/Laratype/pull/394) @ 4d6d8089 ([#121](https://github.com/Laratypes/Laratype/issues/121), A3, M2). Route integration: merged @ eef408a8 (PR [#416](https://github.com/Laratypes/Laratype/pull/416), [#122](https://github.com/Laratypes/Laratype/issues/122), H8), specified in [http.md › Authorization from the contract](./http.md#authorization-from-the-contract); this section also states the shared policy-method shape and the scope hook's asymmetry under [Invariants](#invariants-1).

### Public API
[`Policy.ts`](https://github.com/Laratypes/Laratype/blob/4d6d8089/packages/auth/src/policies/Policy.ts) (types), [`authorize.ts`](https://github.com/Laratypes/Laratype/blob/4d6d8089/packages/auth/src/policies/authorize.ts), [`Gate.ts`](https://github.com/Laratypes/Laratype/blob/4d6d8089/packages/auth/src/gate/Gate.ts), [`GateAbility.ts`](https://github.com/Laratypes/Laratype/blob/4d6d8089/packages/auth/src/gate/GateAbility.ts), [`GateManager.ts`](https://github.com/Laratypes/Laratype/blob/4d6d8089/packages/auth/src/gate/GateManager.ts), [`ForbiddenException.ts`](https://github.com/Laratypes/Laratype/blob/4d6d8089/packages/auth/src/exceptions/ForbiddenException.ts) and `Authenticated` in [`AuthVerification.ts`](https://github.com/Laratypes/Laratype/blob/4d6d8089/packages/auth/src/verifications/AuthVerification.ts), all exported from `@laratype/auth`.

```ts
// @laratype/auth
export type PolicyClass = abstract new (...args: any[]) => object;

/** A policy with any ability name: the default of the generic types below, so their bare names mean "any" */
export interface AnyPolicy { [ability: string]: (user: any, subject: unknown, ...args: any[]) => any }

/** The string method names of P minus "before" */
export type PolicyAbility<P = AnyPolicy> = Exclude<Extract<{
  [K in keyof P]-?: P[K] extends (...args: any[]) => any ? K : never
}[keyof P], string>, "before">;

/** The parameters of an ability after the user and the subject: update(user, post) gives [], share(user, post, target) gives [target] */
export type PolicyArgs<P = AnyPolicy, K extends PolicyAbility<P> = PolicyAbility<P>> = /* PolicyParams<P, K> extends [subject: any, ...args: infer A] ? A : [] */;
/** The subject parameter of an ability: update(user, post) gives Post, viewAny(user) gives never */
export type PolicySubject<P = AnyPolicy, K extends PolicyAbility<P> = PolicyAbility<P>> = /* PolicyParams<P, K> extends [subject: infer S, ...params: any[]] ? S : never */;

/** The type half of Gate.policy(Model, Policy); the brand is an optional unique-symbol method, never a string key */
export interface HasPolicy<P extends object> { [policyBrand]?(): P }
export type PolicyBrand = /* typeof policyBrand */;
export type ModelPolicy<M = HasPolicy<AnyPolicy>> = /* the policy M declares, a model class read as its instance; never without one */;
export type SubjectAbility<M = HasPolicy<AnyPolicy>> = /* PolicyAbility<ModelPolicy<M>>, or string without a declared policy */;
export type SubjectArgs<M = HasPolicy<AnyPolicy>, K extends SubjectAbility<M> = SubjectAbility<M>> = /* PolicyArgs<ModelPolicy<M>, K>, or unknown[] without one */;
export type SubjectParam<M = HasPolicy<AnyPolicy>, K extends SubjectAbility<M> = SubjectAbility<M>> = /* PolicySubject<ModelPolicy<M>, K>, or unknown for an ability with no subject */;
export type CheckPolicy<M = HasPolicy<AnyPolicy>> = /* { error: "the subject has no policy: ..." } without a declared policy */;

export interface GateAbility<Args extends readonly unknown[] = readonly unknown[]> {
  readonly name: string;
  readonly check: (user: unknown, ...args: Args) => Promise<boolean>;
}

export abstract class Gate {
  abstract handle(...args: any): boolean;                       // the 0.5 gate base, unchanged
  static policy<M extends object>(
    model: AbstractNewable<M>,
    policy: [ModelPolicy<M>] extends [never] ? PolicyClass : AbstractNewable<ModelPolicy<M>>,
  ): void;
  static allows<M, K extends SubjectAbility<M>, A extends SubjectArgs<M, K> & unknown[]>(
    user: unknown, ability: K, subject: M & CheckPolicy<M> & SubjectParam<M, K>, ...args: A): Promise<boolean>;
  static allows<Args extends readonly unknown[]>(user: unknown, ability: GateAbility<Args>, ...args: Args): Promise<boolean>;
  static denies</* the same two overloads */>(...): Promise<boolean>;
  static authorize</* the same two overloads */>(...): Promise<void>;   // throws ForbiddenException
  static define<Args extends readonly unknown[]>(
    name: string,
    fn: (user: any, ...args: Args) => PromiseAble<boolean | null>,
  ): GateAbility<Args>;
}

export class GateManager {                                       // a singleton in the container (D7)
  policy<M extends object>(model: AbstractNewable<M>, policy: PolicyClass): this;
  policyFor(subject: unknown): PolicyClass | undefined;
  allows(user: unknown, ability: string, subject: unknown, ...args: unknown[]): Promise<boolean>;
  denies(user: unknown, ability: string, subject: unknown, ...args: unknown[]): Promise<boolean>;
  authorize(user: unknown, ability: string, subject: unknown, ...args: unknown[]): Promise<void>;
  static current(): GateManager;
  static container(): Container;
}

export class Authenticated<T extends Model> {
  can<M, K extends SubjectAbility<M>, A extends SubjectArgs<M, K> & unknown[]>(
    ability: K, subject: M & CheckPolicy<M> & SubjectParam<M, K>, ...args: A): Promise<boolean>;
  cannot</* can() */>(...): Promise<boolean>;
}

export function policyCheck(policy: object, user: unknown, ability: string, ...args: unknown[]): Promise<boolean | null>;
export function policyAllows(policy: object, user: unknown, ability: string, ...args: unknown[]): Promise<boolean>;
export function policyAuthorize(policy: object, user: unknown, ability: string, ...args: unknown[]): Promise<void>;
export class ForbiddenException extends Exception {}              // 403, { code: "FORBIDDEN", message }
```

Every public generic policy type except `HasPolicy` has a default, so its bare name compiles and means any policy (`.claude/rules/types.md` › Generics): `PolicyAbility` is `string`, `PolicySubject`, `SubjectParam` and `CheckPolicy` are `unknown`, `PolicyArgs` and `SubjectArgs` are `any[]`, and `ModelPolicy` is `AnyPolicy` (the model-shaped defaults use `HasPolicy<AnyPolicy>`). `HasPolicy` keeps its required type argument: a bare `extends HasPolicy` would brand the model with `AnyPolicy`, making `SubjectAbility` every string and switching `CheckPolicy` off, so an ability typo (`"udpate"`) would type-check. A real policy keeps its own names and parameters.

`policyCheck`, `policyAllows` and `policyAuthorize` are exported for custom checks. `@laratype/auth` registers `check: policyRouteCheck` (the internal variant tagged with the half that answered) and `authorize: policyAuthorize` with `@laratype/http` on import (H8 [#122](https://github.com/Laratypes/Laratype/issues/122)), so the route chain reuses A3's semantics; no policy semantics live in http and no new export is added.

A policy is any class with ability methods and an optional `before`; the 0.5 `Policy` base class is not required:

```ts
class PostPolicy {
  before(user: User, ability: string, ...args: unknown[]): boolean | null { return null }
  viewAny(user: User): boolean { return true }
  update(user: User, post: Post): Promise<boolean> { return Promise.resolve(user.id === post.userId) }
}
```

### Invariants
- **Abilities are methods.** An ability is a string method name of the policy, minus `before`; a field that is not a method is not an ability, as in the router's policy proof ([http.md › Route proof at r.contract()](./http.md#route-proof-at-rcontract)). The policy is looked up from the subject's class, and the subject is the ability's first parameter after the user: `Gate.allows(user, "update", post)` runs `update(user, post)`, and any extra arguments follow it. An ability that declares a subject parameter types its subject (`SubjectParam`): `update(user, post: Post)` takes a `Post` instance, not the `Post` class, and the same constraint applies to `Authenticated.can()` and `cannot()`. An ability with no model of its own (`viewAny(user)`) is checked with the model class as the subject, which it ignores — `create(user)` works the same.
- **The policy declares its abilities, not `Object.prototype`.** Only a function the policy instance or a class below `Object.prototype` declares is an ability; `Object.prototype`'s own names (`hasOwnProperty`, `propertyIsEnumerable`, `toString`, `valueOf`, `isPrototypeOf`, `toLocaleString`, `__defineGetter__`, `__defineSetter__`, `__lookupGetter__`, `__lookupSetter__`, `__proto__`), `constructor` and `before` never run. Otherwise `hasOwnProperty(user)` would ask whether the policy has a field named `String(user)` and answer `true` for an injected `repo` ([#394](https://github.com/Laratypes/Laratype/issues/394)). An accessor is never an ability: the lookup reads the property descriptor, so a getter does not run and its value is not used — a getter returning `() => true` is no ability, so when `before` does not decide, `Gate.allows()` and `Gate.authorize()` deny it (`policyCheck()` answers `null`, as when the method is missing), and a getter that throws does not reach a 500. Every method of a policy class is an ability at runtime, `protected` and `private` included (neither exists at runtime), so keep a helper `#private` (a real private field) or outside the class.
- **Only `true` allows.** An ability allows when it resolves exactly `true`; `null`, `undefined`, a truthy string or object deny. `before(user, ability, ...args)` short-circuits only on a boolean: `true` allows, `false` denies, anything else falls through to the ability. 0.5 policies declare `before(actor, ability)`, which keeps working: the extra arguments are ignored.
- **Async is awaited.** `before` and the ability may return a value or a promise; `Gate.allows()`, `Gate.denies()` and `Gate.authorize()` always return a promise.
- **Registration.** `Gate.policy(Model, Policy)` in a service provider's `register()` or `boot()` links a model class to its policy. A model has one policy: registering the same class again is a no-op, another class throws. The model class is also a valid subject, for an ability with no model yet, such as `Gate.allows(user, "create", Post)`. Registration is a boot-time act: `Gate.policy()` is refused inside a request — any request store, container or not — with `InternalException`, because the registry is the app's singleton and a policy added there would outlive the request and reach every later one ([#394](https://github.com/Laratypes/Laratype/issues/394)); register policies in a service provider, and do not work around it. `Gate.define()` registers nothing — it returns a value — so it is usable anywhere, a request included.
- **Exact class only.** The policy is looked up by the subject's own class (`Object.getPrototypeOf(subject).constructor` for an instance, never an own `constructor` field the subject object could spoof; the class itself for a class), with no parent walk: a subclass needs its own `Gate.policy()`. The same resolved class names the missing-policy diagnostic.
- **Where the registry and the policy live.** `GateManager.current()` is a singleton in the current request's container, else the facade application, and is bound on its first use, as `RouteRegistry` and `ModelBindingRegistry` are ([di.md › Container-backed registries and facades](./di.md#container-backed-registries-and-facades)). A new container starts with none. The policy instance is built by `GateManager.container().make(policy)`, so constructor injection works and reaches request-scoped dependencies ([http.md › Controller resolution](./http.md#controller-resolution), H21 #269).
- **Guests deny, without the policy.** A user is an object, a model instance; a guest is any non-object user: `null`, `undefined`, `false` (what `TokenGuard.user()` answers for a request with no bearer token) and every primitive or function (`0`, `""`, a number, `NaN`, a symbol, a function) answer `false` from `allows()`, `true` from `denies()` and the 403 from `authorize()`, and neither a policy nor a gate runs. A primitive principal such as a user id or an API-key string is therefore a guest too, so a gate written for it always denies. A gate or policy may still declare a nullable user (`user: User | null`); the guest check runs first, so it never sees the `null`. On a route the auth guard answers the 401 first ([Authentication from the contract](#authentication-from-the-contract)).
- **A missing policy is an internal error.** `allows()`, `denies()` and `authorize()` reject with `InternalException` (500) when the subject's class has no policy: a bug must not read as a denial, and a caller's `.catch()` / `.then()` sees it. `GateManager.allows()` is `async` for that reason (and `Authenticated.can()` returns its promise), so the error never escapes synchronously. A policy without the ability method (and without a `before` that decided) denies.
- **Exceptions are not denials.** What a `before` or an ability throws propagates (the exception filter's 500); it is never caught into `false`.
- **The 403 is the contract's derived forbidden.** `authorize()` throws `ForbiddenException`, a responsible `Exception` with `code: "FORBIDDEN"`, `httpCode: 403` and the message `This action is unauthorized.`, so its wire body `{ code: "FORBIDDEN", message }` is the one `errors.forbidden()` declares ([contract.md › Built-in errors](./contract.md#built-in-errors)); the filter answers a responsible 4xx `Exception` with its `toJson()` ([http.md › Exceptions](./http.md#exceptions)). The route chain's scope denial throws the same `errors.forbidden()` from `@laratype/http`; `@laratype/auth` imports the contract's `errors` since A2 #120, and both bodies are byte-identical.
- **Two `can()` meanings stay side by side.** `Authenticated.can(ability, subject, ...args)` (`Auth.user()!.can("update", post)`) resolves the **subject's** policy, as Laravel's `$user->can()` does. The 0.5 `@UsePolicy(Policy)` mixin on a model keeps its own meaning: `model.can(ability, ...args)` runs the **actor's** policy with the model as the user. A v1 model declares its policy with `export default interface Post extends HasPolicy<PostPolicy> {}` beside its `export default class Post`, which is the type half of `Gate.policy`; nothing is added to the model at runtime, and the default-export pair is the shape the repo's models already use (a named class/interface merge is a lint error).
- **A gate is a typed value.** `Gate.define(name, fn)` returns `{ name, check }`; `Gate.allows(user, gate, ...args)` checks it, with no registry and no second type map. A gate's arguments come from `fn`; `Gate.allows()`, `Gate.denies()` and `Gate.authorize()` apply the same exact-`true` rule as the policy checks to the gate's answer, whichever object is passed (a hand-built `GateAbility` included), so a truthy non-boolean (`1`, `"yes"`, an object, a promise or thenable of one) denies; what the check throws or rejects propagates. A guest denies without the gate running: `Gate.allows()`/`authorize()` answer before the gate, and the `check()` that `Gate.define()` builds answers `false` for a guest too, so a direct `gate.check(user)` (with a user id, say) never runs the callback.
- **Route integration (H8 [#122](https://github.com/Laratypes/Laratype/issues/122)).** `policyCheck(policy, user, ability, ...args)` is the public tri-state single check (`true`, `false`, or `null` when `before` fell through and the ability name matches no method), `policyAllows()` is `=== true` and `policyAuthorize()` throws the 403 unless it allows. An ability method that returns `null` is a denial (`false`), not a `null` check: only an explicit `true` allows. The route integration uses `policyRouteCheck()`, an internal variant (not exported by the package) that returns `{ by: 'before' | 'ability', answer } | null`: the same `before` then ability, tagged with the half that answered. `@laratype/auth` registers `check: policyRouteCheck` and `authorize: policyAuthorize` with `@laratype/http` on import (the `Symbol.for('laratype.http.contractPolicies')` slot), and that package runs the scope chain: for each scope, outer to inner, a `before` `true` is the bypass (allow the request and skip the rest), an ability `true` passes that scope only, a `false` from either is the 403, and `null` continues. Then the endpoint's policy decides with `policyAuthorize(instance, user, <endpoint key>, ...models)`; with no endpoint policy, at least one scope's ability must have allowed, and every scope falling through is the 403.
  - **The scope hook gets the record.** A scope policy is a folder guard: `before(user, ability, params)` receives the resolved bound-model record as one argument (and its ability method, when `before` falls through, is `(user, params)`).
  - **The endpoint policy gets the endpoint's own models.** Its method is the ability and its parameters are the bound models of the endpoint's **own** path params, in path order: `r.bind({ post: Post })` on `update: endpoint.patch('/:post')` calls `update(user, post)`, while a folder `[user]` model belongs to the scope's record, not to the endpoint policy.
  - **One method serves the route and a service.** Because the endpoint policy's shape is A3's own (the user, then the subject and its extra arguments), the same method is what `Authenticated.can()` calls:

    ```ts
    class PostPolicy {
      update(user: User, post: Post): boolean { return user.id === post.userId }
    }
    // Route.api: update: endpoint.patch('/:post') under a scope with authorize, r.bind({ post: Post })
    //   -> policyAuthorize(instance, user, "update", post) -> update(user, post)
    // A service:
    await Auth.user()!.can('update', post)          // the same update(user, post)
    ```

  - **End of chain.** A scope's `before` `true` is the bypass (allow the request and skip the remaining scopes and the endpoint policy); an ability `true` passes that scope only; `false` from either is the 403; anything else falls through. With no endpoint policy, at least one scope's ability must have allowed, and a chain in which every scope answered `null` is the 403: a typo in an endpoint key never allows by falling through.

### Diagnostics
`Error` messages (exact text), all `InternalException` (500) unless stated:
- `[@laratype/auth] Gate.policy: register policies in a service provider, not inside a request.`
- `[@laratype/auth] Gate.policy: the model must be a class, got <typeof>.`
- `[@laratype/auth] Gate.policy: the policy must be a class, got <typeof>.`
- `[@laratype/auth] <Model> already has the policy <Policy>; a model has one policy (register it once).`
- `[@laratype/auth] Gate.allows: no policy is defined for <Model>. Fix: register it with Gate.policy(<Model>, <Policy>) in a service provider.` — `Gate.authorize` with its own name in place of `Gate.allows`.
- `[@laratype/auth] Gate.allows: the ability must be an ability name or a gate from Gate.define(), got <typeof>.` — `Gate.denies` and `Gate.authorize` likewise.
- `[@laratype/auth] Gate.define: the name must be a non-empty string, got <typeof>.`
- `[@laratype/auth] Gate.define: the gate must be a function, got <typeof>.`

The 403's body: `{ "code": "FORBIDDEN", "message": "This action is unauthorized." }`.

Type-level, from `Gate.allows()` and `Authenticated.can()`:
- Unknown ability: `Argument of type '"nope"' is not assignable to parameter of type '"viewAny" | "update" | "delete"'`.
- Wrong argument, `Gate.allows(user, "share", post, 1)` against `share(user: User, post: Post, target: User)`: `Argument of type '[number]' is not assignable to parameter of type '[target User] & unknown[]'` (the rest parameter is the ability's own arguments).
- A subject that is not the ability's subject, `Gate.allows(user, "update", Post)` against `update(user: User, post: Post)`: `Argument of type 'typeof Post' is not assignable to parameter of type 'typeof Post & Post'`.
- A subject with no declared policy: the `CheckPolicy` intersection fails, ``Property 'error' is missing in type 'Comment' but required in type '{ error: "the subject has no policy: add `export default interface <Model> extends HasPolicy<<Policy>> {}` beside its class and register the policy with Gate.policy(<Model>, <Policy>)"; }'``.
- `Gate.policy(Post, OtherPolicy)` on a declared `HasPolicy<PostPolicy>`: `Argument of type 'typeof OtherPolicy' is not assignable to parameter of type 'AbstractNewable<PostPolicy>'`.
- A gate's wrong argument or arity: `Argument of type 'Post' is not assignable to parameter of type 'User'`, and `Expected 1 arguments, but got 0` for a gate whose `fn` takes one.

### Example
[`examples/auth/proposed/policies.ts`](./examples/auth/proposed/policies.ts) and [`examples/auth/proposed/contract-authorization.ts`](./examples/auth/proposed/contract-authorization.ts); the type tests are `packages/auth/__tests__/policies.test-d.ts` and the runtime ones `packages/auth/__tests__/policies.test.ts` (the checks) and `packages/auth/__tests__/contractAuthorization.test.ts` (the route chain with the real guard: 401 before 403, the scope hook, the endpoint policy on the bound model, `before` allow/deny/fall-through, a typo'd key, a guest and the module reload).

### Non-goals
- No policy auto-discovery from a model's name (Laravel's `guessPolicyName`): `Gate.policy()` is explicit.
- No per-scope subset of the bound models: every scope hook and the endpoint policy reuse the one record H7 resolved, and no model is looked up twice ([http.md › Authorization from the contract](./http.md#authorization-from-the-contract)).
- No named gate registry: `Gate.define()` returns the value to check, so `Gate.allows(user, "update-post", post)` is not an API ([#121](https://github.com/Laratypes/Laratype/issues/121) chose typed values).
- No global gate hooks (`before`/`after` on `Gate` itself) and no `Gate::any`/`none`.
- No per-guard user type in a policy: the ability declares its own `user` parameter.

### Open questions
- Resolved: the endpoint policy method takes the endpoint's own bound models, in path order, after the user; a scope hook takes the bound record (`before(user, ability, params)`); the same policy method serves the route and `user.can('update', post)` ([#122](https://github.com/Laratypes/Laratype/issues/122)).

### Acceptance
[#121 Done when](https://github.com/Laratypes/Laratype/issues/121)

---

## Guards in the container

### Status
merged @ ea7ab23 ([#151](https://github.com/Laratypes/Laratype/issues/151), A4, M3), on top of #330's guards. The `attempt()` password check is proposed: PR [#346](https://github.com/Laratypes/Laratype/pull/346) @ 74b7e8245a6f86832f6d048bb6a62ed79a33011e; the async password check (`Hash.checkAsync()` / `Hash.makeAsync()`) is proposed: PR [#393](https://github.com/Laratypes/Laratype/pull/393) @ 9fcf180c90f14c82afba0b2a143efe0a622ecf1b; the composite-key rehash and login timing fixes are proposed: PR [#396](https://github.com/Laratypes/Laratype/pull/396) @ 488eeb65fe1e856ca03e748aa044e5ff6c4cbc2c; the guard claim, model claim, HS256 and guard identity are proposed: PR [#358](https://github.com/Laratypes/Laratype/pull/358) @ f37c318ebfb442892b273bd23d40a6fffe55543d; the dummy-hash key hardening (a throwing `constructor` read falls back to the instance key) and the one-class-per-format/cost rule are proposed: PR [#403](https://github.com/Laratypes/Laratype/pull/403) @ 35fdcc6d3f80c086c9905f30d5c1fa3270136abc. The auth config is bound in `register()` from the app manifest, not through `config('auth')`, because K1 [#152](https://github.com/Laratypes/Laratype/issues/152) fills the config store after every `register()` (see [Invariants](#invariants)). The async credential cast and the boot guard/model `passwordField` check are proposed: A8 [#350](https://github.com/Laratypes/Laratype/issues/350) in PR [#424](https://github.com/Laratypes/Laratype/pull/424) @ 5265573b. The per-app passport instance, its per-strategy module-global fallback, the per-request strategy object and name lists, and the env load order are proposed: PR [#449](https://github.com/Laratypes/Laratype/pull/449) @ 7d1941d6 (A7 [#338](https://github.com/Laratypes/Laratype/issues/338)). The shared driver `Manager` stays F1 [#160](https://github.com/Laratypes/Laratype/issues/160), and the session guard needs a session package; see the [Open questions](#open-questions). The `attempt()` lookup value check is proposed: PR [#476](https://github.com/Laratypes/Laratype/pull/476) @ c014649b; login lookup model scope ([#479](https://github.com/Laratypes/Laratype/issues/479), A13) proposed: PR [#478](https://github.com/Laratypes/Laratype/pull/478) @ 5b4889b81eb84d9835aa423b4c74ea11edbe12b1. The token guard's primary key rule, the `last_used_at` write and the login lookup follow-ups are proposed: [#487](https://github.com/Laratypes/Laratype/issues/487) (A14), [#151](https://github.com/Laratypes/Laratype/issues/151) @ 3c802a8e503a5c084beb5ab858db71de6acc71af.

### Public API
[`packages/auth/src/guard/` @ 7d1941d6](https://github.com/Laratypes/Laratype/tree/7d1941d6e57c7a4702976b73cab532f8709833f4/packages/auth/src/guard) (`AuthManager.ts`, `TokenGuard.ts`, `PassportGuard.ts`, `tokens.ts`), [`packages/auth/src/passport/` @ 7d1941d6](https://github.com/Laratypes/Laratype/tree/7d1941d6e57c7a4702976b73cab532f8709833f4/packages/auth/src/passport) (`Passport.ts`, `PassportServiceProvider.ts`, `tokens.ts`), exported from `@laratype/auth`; the D8 facade `Auth` and its `AuthService` come from [`packages/auth/src/support/Auth.ts` @ ea7ab23](https://github.com/Laratypes/Laratype/blob/ea7ab23091a211129d1c95822eac5275eb66f74b/packages/auth/src/support/Auth.ts).

```ts
// @laratype/auth
export const AUTH_CONFIG: InjectionToken<LaratypeConfig.Auth>;
export type GuardConfig = LaratypeConfig.Auth['guards'][string];
export type JWTSignOptions = { expiresIn?: number; name: string; abilities: string };

/** One app's passport instance (`new passport.Passport()`); the module singleton is `Passport.passport`. */
export type PassportInstance = passport.Authenticator;
/** This app's instance, bound by `PassportServiceProvider.register()`. */
export const PASSPORT: InjectionToken<PassportInstance>;

export class Passport {                                      // the 0.5 statics, kept
  static passport: passport.PassportStatic;                  // the module-global, which no guard registers on
  static getPassport(): passport.PassportStatic;             // the app's instance, else the module-global
  static authenticate: passport.Authenticator['authorize'];  // per name: the app's instance, else the module-global
}

export class AuthManager {                                  // singleton in the app container
  constructor(config: LaratypeConfig.Auth, tokenModel?: typeof Model);
  readonly config: LaratypeConfig.Auth;
  get defaultGuard(): string;                               // config.default.guard
  guard<User = any>(name?: string): TokenGuard<User>;       // cached per name; default guard when omitted; GuardName after A1 #119
}

export class TokenGuard<User = any> {
  constructor(name: string, config: GuardConfig, tokenModel?: typeof Model);
  readonly name: string;
  readonly config: GuardConfig;
  token(request: Request): string | undefined;              // request.bearerToken() || undefined
  user(request: Request): Promise<User | false>;
  verify(token: string): Promise<User | false>;
  attempt(fields: Record<string, any>): Promise<User | null>;  // Hash.checkAsync() after the lookup; the password is never a WHERE value
  issueToken(user: User, options: JWTSignOptions): Promise<string>;
}

export class PassportGuard<User = any> extends TokenGuard<User> {
  register(passport: PassportStatic, store: unknown): void; // passport.use(name, new config.strategy(...))
}

// @laratype/support: LaratypeConfig.Auth guard entries
type AuthGuard = {
  readonly strategy?: typeof Strategy;                       // optional since A4: none = TokenGuard
  readonly strategyName?: string;
  readonly options?: Record<string, any>;
  provider: any;
  verification: 'jwt' | 'oauth2';
};
```

The 0.5 API keeps its signatures and resolves its guards from the request's container: `Auth.guard(name)`, `Auth.user()`, `Auth.login()`, `AuthVerification.guard(name)` (now returns the `TokenGuard`), `AuthVerification.verify(token)`, `AuthGuard` and `Passport.authenticate(name)`. `Auth` is D8's facade ([di.md › Container-backed registries and facades](./di.md#container-backed-registries-and-facades)) over the stateless `AuthService`, which builds a per-guard handle for each of those calls. A1 [#119](https://github.com/Laratypes/Laratype/issues/119) narrows the `name` of `Auth.guard`, `AuthVerification.guard` and `AuthManager.guard` to `GuardName` ([Typed Register](#typed-register)); the runtime resolves the same config keys.

### Invariants
- **Binding:** `PassportServiceProvider.register()` creates this app's passport instance (see **Passport** below), loads `app/config/auth.ts` and the `PersonalAccessToken` model from the app manifest, binds the config to `AUTH_CONFIG` with `instance()`, and binds `AuthManager` as a singleton. Both are available in every provider's `boot()`. `register()` runs before any `boot()`, so K1's [`config('auth')`](./config.md) store is not filled yet: the config comes from the manifest, and K1's `ConfigLoadServiceProvider` then loads the same module (the runtime's module cache), so both hold one object. The auth config may read `Env.get()`, and `EnvLoadServiceProvider.register()` loads the env file before every provider's `register()`: the kernel's provider list puts it first (`bootstrap.register()`), and `bootProviders()` awaits each `register()` in list order. A provider list that puts `PassportServiceProvider` first still works: its `register()` calls the idempotent `loadEnvOnce()` before it imports `app/config/auth.ts`, and `EnvLoadServiceProvider`'s later call is a no-op in that boot. So `auth.ts` never reads an env file it has not loaded. An `app/config/env.ts` schema is validated in `EnvLoadServiceProvider.boot()`, after `auth.ts` was evaluated, so a value that fails the schema has already been read; the boot still fails there, before any provider's `boot()` runs the app ([config.md › Environment validation](./config.md#environment-validation)).
- **Drivers:** `guard(name)` builds a `PassportGuard` when the guard's config has a `strategy`, else a `TokenGuard`. A guard is built once per name and cached by the manager. There is no `extend()`: custom drivers come with the shared `Manager` (F1 [#160](https://github.com/Laratypes/Laratype/issues/160)).
- **Passport:** `PassportServiceProvider.register()` binds one `new passport.Passport()` per app boot to `PASSPORT` (the token is typed `PassportInstance`), and `boot()` registers the strategy of every `PassportGuard` under the guard's name on that instance. `Passport.authenticate(name)` resolves each name on the app's own instance when it has that strategy — every guard strategy — else on the module-global `passport` when a 0.5 app registered it there, else on the app's instance, where an unknown name fails the request with `Unknown authentication strategy "<name>"`. A guard strategy therefore wins over a same-named module-global one, two apps in one process keep separate strategies, and a guard removed from one app's config has none there; the module-global stays the 0.5 export and gets none of the guard strategies, but a 0.5 strategy registered on it still runs. A `Strategy` object runs as it is. A name list is tried in order — a `fail` moves to the next name, the first `success`, `error` or `redirect` stops the chain, and when every name fails the last failure is the answer — and each name resolves on the instance that has it, so a list may mix the app's and the module-global's strategies. Every request runs its own strategy object (`Object.create` of the registered one), so overlapping requests never share `success`/`fail`/`error`/`redirect`/`pass`; each of those settles once, `pass()` continues without logging a user in, and a synchronous throw in the strategy, or a rejected promise from an async `authenticate()`, reaches `next(err)` (or the callback), never a hang. `down()` unregisters the strategies that boot registered (`Authenticator.unuse`) on its own instance and clears the list, so a dev restart or a second test boot starts clean, and a previous boot's `down()` never removes the next boot's strategies. The local strategy's verify callback calls the guard's `attempt()` with `options.usernameField` and `options.passwordField`; another strategy fails with `Strategy not implemented`, as in 0.5. `attempt()` takes the password out of the fields by `options.passwordField` (the provider model's `static passwordField` when the option is not set, `password` by default), looks the user up by the remaining fields only, with the password column added to the select, and then checks the password with `Hash.checkAsync()`: a salted hash can't be matched in the query, so the plain password is never a WHERE value (only the stored hash, in the conditional rehash update), and scrypt runs on the libuv pool instead of the event loop. Only an explicit `true` from `Hash.checkAsync()` logs in, so a custom Hasher that resolves a truthy non-boolean is denied. The lookup values may be strings, booleans or finite numbers, and the password must be a string; at least one lookup field must remain after the password is taken out, and another value (an object, an array, `null`, `NaN`, an infinity) fails as an invalid credential before any query. A login lookup applies the query scope that the model sets itself: when the model overrides static `createQueryBuilder()` and sets conditions (a tenant, active rows only), the model's conditions stay one unit and the lookup fields apply with AND, so `(the model's conditions) AND (the lookup fields)` holds even when the conditions contain an OR or a `Brackets`; the model's parameters keep their values when a lookup field has the same name, and joins, `withDeleted()` and selects the model sets stay. A lookup's own parameters never share a name with a parameter the model's query brings in, at any depth, common table expressions included; a model query with a common table expression built from an insert, update or delete query builder throws `InternalException` (see Diagnostics). A model query in which its conditions and a common table expression, or two of its common table expressions, give one parameter name different values is refused with `InternalException` (see Diagnostics). Give the parameters of nested query builders their own names. A model scope that sets its own select keeps the primary key columns under their own names: `verify()` answers `false` for a row from which TypeORM builds no entity. A user outside that scope is answered as an unknown user: `null`, one dummy check, no rehash. A model without conditions adds no extra condition. The scope must be set in the model's own static `createQueryBuilder()` (or a parent model's). Every remaining lookup field whose name is a column property path, or the property path of a many-to-one or owning one-to-one relation with one join column, is checked before the lookup: `ModelQueryBuilder.where()` checks the known fields while the lookup query applies the fields through TypeORM's object where after the model's scope. A lookup transformer must return the same result for the same input, because a column transformer's `to` runs twice for one attempt (the check and the lookup query), as in `findOneBy()`. An accepted lookup input value is a string, a boolean or a finite number (any other value resolves `null`), and after the column's `transformer.to` the value must fit its column by the rule in `docs/v1/database.md` › Model: pass `String(value)` on a string-like or enum column, a number or a plain decimal string on a numeric column, a boolean, `0`, `1`, `"0"` or `"1"` on a boolean column, and a string on a date/time column. A `transformer.to` that returns something other than a scalar (a `FindOperator`, for example) resolves `null` too. A value that does not fit its column, a composite relation name (two or more join columns), the name of an embed (top-level or nested), a dotted path inside an embed (`profile.email`), or a relation name whose foreign key is also a declared column answers `null` before any query and before any password check; a `transformer.to` that throws rejects unchanged, whatever its `code` is, and only a refusal of the column value rule itself resolves `null`. Numbers and booleans stay valid on columns of their type, a hidden password column is still selected for the check, and any other name (an unknown field, a relation that is not many-to-one or owning one-to-one, or a leaf that exists only inside an embed) goes to TypeORM's query builder unchanged after the known fields are checked; a name the model does not have rejects there, as a database error rejects. The model hashes its own credential column ([database.md › Model](./database.md#model)), so a guard whose `options.passwordField` names a different field throws before any query; the same mismatch fails `PassportGuard.register()` at boot, not the first login (a provider without a declared field, such as a 0.5 model, uses the option or `password`). An unknown user still runs one asynchronous dummy check, against a hash the resolved `Hasher`'s class builds once (the cache is per class, so concurrent requests and a transient `bind(Hasher, CustomHasher)` share the pending build; another class builds its own, so the dummy check runs the algorithm and cost of the class it uses, and a rejected build is retried), at the same derivation cost as a current-format user's check, so it does not reveal whether the user exists. The key is the class alone: two instances of one class that use different formats or costs share the first instance's dummy, so a check that rejects a foreign format before deriving skips the padding. Expose one class per format and cost; a change that keeps the class keeps the old dummy until the process restarts. A Hasher with no class of its own (an object literal, a null-prototype object, or one whose `constructor` read throws) is keyed by its instance, so two object-literal Hashers never share a dummy; a transient factory that returns a new object-literal Hasher on each resolve therefore builds a new dummy on every request, where a class binding shares one. The same holds for a Hasher class whose `constructor` read throws when it is bound transient: each request builds a new dummy, so an unknown user costs two derivations (the dummy `make` and its `check`) against one for a known user, a timing difference that can reveal accounts. Bind such a Hasher, or a literal factory, as a singleton. That padding is best effort: the inputs the guard refuses before hashing (a password that is not a string, no lookup field left after the password is taken out, a lookup value that is not a string, a boolean or a finite number, a lookup value that does not fit its column, a composite relation name, the name of an embed top-level or nested) answer `null` without a dummy check, and an unknown user whose dummy build rejects answers `null` with no completed check. A user whose stored hash is a 0.5 sha256 or unparseable also pays that dummy check, since its real check runs no scrypt, so the timing does not show that the account still holds a legacy hash (unless the dummy build rejects). A successful login replaces a hash from an older format (`needsRehash()`, with `Hash.makeAsync()`) only when the update still matches the hash it checked, by every primary column, so a composite-key row is named by its whole key and a row that lacks part of its key or whose key carries a null part is left alone; a password change committed while `makeAsync()` runs keeps its newer hash, and a failed or unmatched replacement still logs the user in and leaves the returned user's hash as it was read. The returned user keeps the password when the column is selectable, as a plain lookup does, and has no password key when it is `{ select: false }`, so a provider that must not hand it back marks the column that way. `options.passwordField` is an entity property name, the one `findColumnWithPropertyName()` takes. `options` is optional since A4 (token guards have none); a local guard needs both `usernameField` and `passwordField`, and they must be different fields, because the verify callback looks the user up by exactly those keys and takes the password out of them, so `PassportServiceProvider.boot()` throws for a local guard that lacks one, sets one to `''`, or gives them the same name (see Diagnostics). The verify callback takes `(username, password, done)`, so a local guard with `options.passReqToCallback` throws at boot too.
- **Login concurrency:** the password check (`Hash.checkAsync()` / `Hash.makeAsync()`) runs on the libuv thread pool, whose default is 4 threads shared with `fs`, `dns.lookup` and `zlib`, so a login flood queues behind it: the security review measured `fs.readFile` going from 8 ms to 485 ms under 40 concurrent logins. Put the login route behind the throttle ([http.md › Rate limiting](./http.md#rate-limiting)), per IP and per account. Set `UV_THREADPOOL_SIZE` before the process starts (libuv reads it when the pool is first used), and each extra concurrent hash costs 16 MiB (N=16384, r=8), so size the pool and the memory together.
- **Registration:** the model hashes the credential with `Hash.makeAsync()` too (`save()` / `update()` / `updateFor()`), so a registration stays off the event loop; a hash-shaped request password is hashed like any other, and only `Hash.trusted()` (a seeder or a 0.5 migration, [database.md › Model](./database.md#model)) stores a pre-hashed value. Registration shares the login's thread pool and costs one derivation (16 MiB) per write.
- **Token:** a token guard reads it with `request.bearerToken()` only, never from `Authorization` itself (A5 [#288](https://github.com/Laratypes/Laratype/issues/288), shipped in the 0.5 `AuthGuard`). It returns the token of `Authorization: Bearer <token>`, with the scheme in any case and the token an RFC 6750 b64token, else `""`, and the guard answers its 401.
- **Verification:** with a `PersonalAccessToken` model, a token must have a record whose `expires_at` is in the future; the record's `verification_type` picks the verifier, and its `tokenable_type` and `tokenable_id` load the user; a record whose `tokenable_type` is not the guard's `provider` or a subclass of it denies before the lookup. Without the model, `verify()` loads the user from the guard's `provider` model, by its primary key, from the value the token carries under `payload.id`. A token guard needs a user model with one top-level primary column (see **Primary key** below); both ids (`payload.id` without a record and `tokenable_id` with one) load the user through `findOneBy({ [primaryKeyOf(model)]: id })`: an id that is not a string, a finite number or a bigint denies before any query; a column value type refusal (`code: "COLUMN_VALUE_TYPE"`) denies, except that a finite numeric id is looked up once more as `String(id)` after that refusal (never after an empty result; a second refusal denies); every other error rejects. Verification applies the same query scope rule: the token record lookup goes through the same helper, so the token model's own conditions apply alongside the token and expiry conditions, and the user lookup stays `findOneBy()` so an app may override it and eager relations load. An override builds its conditions from its `alias` argument (the token model's class name for the token record lookup, `user` for user lookups). When the user model overrides `createQueryBuilder()`, the row `findOneBy()` loaded must also be in that query scope: one more query by the row's full primary key through the same helper checks it, and a row outside the scope or without a complete primary key answers `false` and `last_used_at` is not written. The override may sit on a parent class; a model that does not override `createQueryBuilder()` runs no extra query. `issueToken()` does not check the model's scope, so a token issued to a user outside the scope is refused at verification. A token whose user no longer exists denies, and nothing stores the token, so it cannot be revoked before its `exp` ([A6 #335](https://github.com/Laratypes/Laratype/issues/335)). A token that verifies against a record updates only that record's `last_used_at` (an update-date or version column of the token model changes with it), by the token model's full primary key; a token model without a top-level `last_used_at` column that is updatable (none, one only inside an embed, or `update: false`) is not written, and its record needs no primary key there. It is a query update, so entity listeners of the token model do not run for it, and a subscriber of the token model gets only the updated column, not the loaded record. A record read without its primary key (a `createQueryBuilder()` that selects only some columns) throws `InternalException` before the write. Only `jwt` is implemented: another `verification`, or a record whose `verification_type` is not `jwt`, throws `UnsupportedVerificationModeException` (`code: "UNSUPPORT_VERIFICATION_MODE"`).
- **Primary key:** a token guard needs a user model with one top-level primary column. `issueToken()` and `verify()` read it from the entity metadata (the model's static `primaryKey` plays no part) and refuse, with an `InternalException` (see Diagnostics), a model with a composite primary key or a primary key inside an embed. `issueToken()` checks the user's own model, which may be a subclass of the provider, before anything is signed or stored. `verify()` checks the model it is about to load (the `provider`, or the model the token record names) before any user query: the call rejects, and `last_used_at` is not written. An invalid or expired token, or one signed for another guard or model, still answers `false`. `attempt()` has no such requirement.
- **Guard claim:** `issueToken()` signs the guard's name into the token's `guard` claim, and `verify()` denies a token whose claim is missing or is another guard's name, before it loads a user: a token issued by guard A never authenticates guard B, even when both guards share the app key. Tokens issued before the claim existed stop verifying ([A6 #335](https://github.com/Laratypes/Laratype/issues/335)).
- **Model claim:** `issueToken()` signs the user's own model name (`constructor.name`) into the token's `payload.type` claim and refuses, with an `InternalException` (`Guard "<name>" issues tokens for <Provider>, not <Model>.`), a user the guard cannot load back: without a `PersonalAccessToken` model only an instance of the guard's `provider` itself (`user.constructor === provider`; a subclass with its own table would load a different row by the same id), with one an instance of the provider or a subclass of it, since the record's `tokenable_type` loads the user's own model. `verify()` denies a token whose claim is missing, or names another model than the `provider` (without a token record) or than the record's `tokenable_type` (with one), before it loads a user, so a token signed for another model never authenticates the guard ([A6 #335](https://github.com/Laratypes/Laratype/issues/335), [#358](https://github.com/Laratypes/Laratype/pull/358)).
- **Class names in production builds:** the model claim and `tokenable_type` compare `constructor.name`, so a production build must keep class names (esbuild/Bun `keepNames`, terser `keep_classnames`); a build that renames model classes denies every token.
- **Algorithm:** `issueToken()` signs with HS256, and `verify()` accepts `algorithms: ["HS256"]` only: a token signed with another algorithm, even with the same secret, does not verify ([A6 #335](https://github.com/Laratypes/Laratype/issues/335)).
- **Guard identity:** `AuthGuard` and a successful `Passport.authenticate(name)` record the guard that authenticated the request, and `Auth.user()` and `Auth.login()` bind that guard: `login()` after `Passport.authenticate('admin')` signs for `admin`, not the default guard. `Auth.guard(name)` stays explicit, and the default guard applies only when no guard authenticated the request ([A6 #335](https://github.com/Laratypes/Laratype/issues/335)).
- **Resolution:** `Auth`, `AuthGuard` and `AuthVerification` resolve `AuthManager` from the container of the current request (`ContextApi.getContainer()`); `Auth` does it through D8's facade and `AuthService`. `Passport.authenticate(name)` runs the strategy on the app's `PASSPORT` instance when it has that name, else on the module-global when a 0.5 app registered it there, else on the app's instance (unknown strategy). A name list resolves each name that way, tries them in order, and stops at the first `success`, `error` or `redirect`. There is no guard state shared across requests: `globalThis.__laratype_auth_config` and `__laratype_auth_model_verify` are removed, and the guard that authenticated a request lives in a `WeakMap` keyed by that request's store (`support/guardContext.ts`).
- **Outside a request** resolving a guard throws (see Diagnostics); `Auth.guard(name)` resolves it lazily, on `attempt()` or `login()`, and `Auth.user()` answers `null` because no user is authenticated. Code outside a request resolves `AuthManager` from the container it has, such as a provider's `this.app`.

### Diagnostics
`Error` messages (exact text):
- `app/config/auth.ts not found: the app manifest has no auth config` (`register()` fails, before any `boot()`)
- `[@laratype/auth] Auth guard "<name>" is not defined in app/config/auth.ts.`
- `[@laratype/auth] No app container: use Auth, AuthGuard and AuthVerification inside a request served by RequestKernel.`
- `[@laratype/auth] AuthManager is not bound in the app container: boot PassportServiceProvider, which binds it from app/config/auth.ts.`
- `[@laratype/auth] Auth guard "<name>": a local strategy needs options.usernameField and options.passwordField.` (boot, also for an empty `''`)
- `[@laratype/auth] Auth guard "<name>": options.usernameField and options.passwordField must be different fields.` (boot)
- `[@laratype/auth] Auth guard "<name>": a local strategy does not support options.passReqToCallback.` (boot)
- `[@laratype/auth] <Model> hashes "<model passwordField>", not the guard's passwordField "<passwordField>": set static passwordField on the model, or use the same name in options.` (`attempt()`, before any query; also `PassportGuard.register()`, at boot)
- `[@laratype/auth] <Model> has no "<passwordField>" column (the guard's passwordField)` (`attempt()`, when the provider model has no such column)
- `[@laratype/auth] A login lookup cannot use a model query in which two conditions share a parameter name; give each parameter its own name, and use a string condition with a named parameter instead of an object where, such as where("user.teamId = :team", { team }).` (`attempt()` and `verify()`, an `InternalException`; two `Date` values of one time, two `Buffer` or `Uint8Array` values of equal bytes, and arrays of equal items are one value).
- `[@laratype/auth] A login lookup cannot use a model query with an insert, update or delete common table expression.` (`attempt()` and `verify()`, an `InternalException`: such a builder names new parameters each time it generates SQL, so build the common table expression from a select query builder or a string).
- `[@laratype/auth] Model <name> does not have a primary key defined.` (`verify()` and `issueToken()`, an `InternalException`: the provider model, or the model a token record names, has no primary column)
- `[@laratype/auth] Model <name> has a composite or embedded primary key; a token guard needs a model with one top-level primary column.` (`verify()` and `issueToken()`, an `InternalException`)
- `[@laratype/auth] Model <name> read a token record without its primary key; a token model's query must select every primary column.` (`verify()`, an `InternalException`: the token model's query leaves a primary column out of the record)
- `[@laratype/auth] Guard "<name>" issues tokens for <Provider.name>, not <Model.name>.` (`issueToken()`, an `InternalException`: the user is not an instance of the guard's provider)
- `Unknown authentication strategy "<name>"` (`Passport.authenticate(name)`, through `next(err)` or the callback; an error thrown by the strategy or its callback, or a rejected promise from an async `authenticate()`, takes the same path)

`AuthGuard` keeps its two 401s: `Token is missing or invalid.` and `Token is invalid or expired.` (`code: "UNAUTHORIZED"`).

### Example
[`examples/auth/proposed/guards.ts`](./examples/auth/proposed/guards.ts). Executable spec: `packages/auth/__tests__/guards.test.ts` boots the app like `sauf dev` and runs the local, manual and admin logins of `examples/basic`, then the bearer 401s, the guard claim, the model claim, the HS256 pin and the guard identity of A6 #335 (`examples/basic` itself needs MySQL and Google credentials); it also covers A7 #338: two apps in one process keep separate strategies, a guard removed from one app's config is absent there, an app booted twice starts clean, the env file is loaded once before every provider's `register()`, a strategy registered only on the module-global runs, a guard strategy wins over a same-named module-global one, a `Strategy` object passed directly runs, and `PassportServiceProvider` before `EnvLoadServiceProvider` still boots with the env secret. Round 2 adds the per-request strategy object (two overlapping requests in both settlement orders), `pass()`, a strategy that calls back twice, a synchronous strategy/callback throw, the unknown-strategy error, and name lists (in-order success, the last failure, an error or redirect stopping the chain, names on different instances). An async strategy rejection and a throw from an async success action reach `next(err)` too (the rejection test guards `unhandledRejection`). `packages/auth/__tests__/login.test.ts` covers the password check of `attempt()` and `verifyLocal()`; `packages/auth/__tests__/attemptLookupTypes.test.ts` covers the `attempt()` lookup column type rule over real TypeORM metadata and a fake query runner; `packages/auth/__tests__/loginScope.test.ts` covers the model query scope of `attempt()` and `verify()` over real TypeORM metadata and a fake driver that evaluates the bound parameters (the scope kinds, login and token inside and outside the scope, with and without a token record, a composite-key login, 0.5 sha256 hash, joins, `withDeleted()` and selects); `packages/auth/__tests__/tokenGuardPrimaryKey.test.ts` covers the primary key rule of `issueToken()` and `verify()`; `packages/auth/__tests__/tokenLastUsedAt.test.ts` covers the `last_used_at` write on a SQLite database; `packages/auth/__tests__/tokenGuardKeys.test.ts` covers the `verify()` lookups over real TypeORM metadata and a fake query runner; `guards.test-d.ts` covers the types.

**Scoping logins.** A model adds the scope in its own static `createQueryBuilder()`. The scope applies to logins, to the user of a bearer token, and to queries that start from the model's `createQueryBuilder()`. Add conditions to such a query with `andWhere()`: `where()` replaces the scope and `orWhere()` widens it. The other statics do not use it: `query()`, the finders (`find()`, `findOneBy()`, `findByRouteKey()` and so on), the counts, `update()` and `delete()`. Route model binding loads through `findByRouteKey()`, so check the scope there in the policy or with a custom resolver. TypeORM's statics are generic over the class they are called on, so the override declares its signature twice: TypeScript compares a static with two signatures without that type parameter. A model that overrides `findOneBy()` or `getRepository()` declares them the same way, with two signatures. [`examples/auth/query-scope.ts`](./examples/auth/query-scope.ts); type test: `packages/database/__tests__/queryScope.test-d.ts`.

```ts
import { Column, Entity, PrimaryGeneratedColumn, type SelectQueryBuilder } from 'typeorm'
import { Model } from '@laratype/database'

@Entity()
export class Account extends Model {
  @PrimaryGeneratedColumn()
  id!: number

  @Column()
  email!: string

  @Column()
  active!: boolean

  static override createQueryBuilder(alias?: string): SelectQueryBuilder<Account>
  static override createQueryBuilder(alias?: string): SelectQueryBuilder<Account>
  static override createQueryBuilder(alias = 'account') {
    return super.createQueryBuilder<Account>(alias).where(`${alias}.active = :active`, { active: true })
  }
}
```

### Non-goals
- No session guard: the repo has no session support yet.
- Composite and embedded primary keys for token guards are not part of v1.
- No `extend()` or driver registry before F1 [#160](https://github.com/Laratypes/Laratype/issues/160).
- No change to the 0.5 config shape beyond the optional strategy fields, and no typed guard names (A1 [#119](https://github.com/Laratypes/Laratype/issues/119)).

### Open questions
- Resolved: the auth config comes from the manifest in `register()`, not from `config('auth')`, because K1 [#152](https://github.com/Laratypes/Laratype/issues/152) fills the store in `boot()`; see [Invariants](#invariants). Loading the configs before every `register()` would allow `config('auth')`.
- `AuthManager` on the shared driver `Manager` (F1 [#160](https://github.com/Laratypes/Laratype/issues/160)).
- Session guard: needs a session package (no issue yet; see [#151](https://github.com/Laratypes/Laratype/issues/151)).

### Acceptance
[#151 Done when](https://github.com/Laratypes/Laratype/issues/151); [#338 Done when](https://github.com/Laratypes/Laratype/issues/338) for the per-app passport instance and the env load order (A7).

---

## OAuth2 server

### Status
planned → [#179](https://github.com/Laratypes/Laratype/issues/179) (O1), [#180](https://github.com/Laratypes/Laratype/issues/180) (O2), both M4.

### Design (non-binding)
- **O1 grants:** authorization_code + PKCE, client_credentials and refresh, plus a token guard.
- **O2:** typed scopes, a client CLI and headless consent.

### Acceptance
[#179 Done when](https://github.com/Laratypes/Laratype/issues/179) · [#180 Done when](https://github.com/Laratypes/Laratype/issues/180)
