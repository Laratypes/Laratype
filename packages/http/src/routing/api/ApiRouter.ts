import type { Context, Hono, Next } from "hono";
import { checkOptionalParameter, splitRoutingPath } from "hono/utils/url";
import { API_NODE, apiRoutes, contractEndpoints, isApiNode, isApiRoot, isEndpoint, routePathIssue } from "@laratype/contract";
import type { API_ROOT, AnyContract, Api, ApiEntry, ApiRoute } from "@laratype/contract";
import { MetaDataKey } from "@laratype/support";
import Controller from "../../controller/Controller";
import RequestKernel from "../../request/Request";
import type { KernelRouteParams, RouteParams } from "../../contracts/Route";
import { isTypedMiddleware } from "../../middleware/defineMiddleware";
import type { MiddlewareItem } from "../../middleware/defineMiddleware";
import { isInterceptor } from "../../interceptor/defineInterceptor";
import type { AnyInterceptor } from "../../interceptor/defineInterceptor";
import type {
  AdHocMethod,
  AdHocRouteEntry,
  ApiRouteBuilder,
  ContractRouteOptions,
  ApiRouteItem,
  CheckApiRoutes,
  ControllerClass,
  MountedContract,
  MountedRoute,
  MountedScope,
  ResolvedBodyLimit,
  RouteBodyLimit,
  RouteEntry,
  ScopeRouteOptions,
  UnenforcedCap,
} from "./types";
import type { Bindings, Binder } from "./proof";
import { UNENFORCED_NOTICE } from "./types";
import { copyBindingMap, expandedPathWithoutParam, implicitParamNames, manifestModelKeys, pathParamNames, scopedBinderIssue } from "./bindings";
import { fail } from "./fail";
import { MemoryThrottleStore, MIN_WINDOWS_PER_PREFIX, throttled } from "./throttle";
import { contractAuth } from "./contractAuth";
import { contractPolicies } from "./contractPolicies";
import type { ContractPolicyChecks } from "./contractPolicies";
import { registerRoutes } from "../routeUrl";
import { resolveAppBodyLimitAtBoot, routeCapOf } from "../../request/bodyLimit";
import { checkFormRequestClass } from "../../request/formRequest";
import type { FormRequestClass } from "../../request/formRequest";

/** A 0.5 `Middleware` class (or a constructable function) or a `defineMiddleware()` value; anything else fails the request. */
const checkMiddleware = (middleware: unknown): void => {
  // An arrow function has no prototype and `new` would throw: a 0.5 Middleware must be a class
  if (typeof middleware === "function" && middleware.prototype !== undefined) return;
  if (isTypedMiddleware(middleware)) return;
  fail(`r.middleware(): ${String(middleware)} is not middleware (a 0.5 Middleware class or defineMiddleware(...))`);
};

/** A `defineInterceptor()` value's failure message (the `at` prefix names where it was registered). */
const interceptorValue = (value: unknown): string =>
  `${describeValue(value)} is not an interceptor (a defineInterceptor(...) value)`;

/** A `defineInterceptor()` value; anything else would fail when the request reaches the step (H11 #138). */
const checkInterceptor = (interceptor: unknown): void => {
  if (isInterceptor(interceptor)) return;
  fail(`r.interceptor(): ${interceptorValue(interceptor)}`);
};

/** A value for a message without trusting its `toString` (a null-prototype object or a revoked Proxy would throw). */
const describeValue = (value: unknown): string => {
  try {
    return String(value);
  } catch {
    return typeof value;
  }
};

/** Runtime `r`; its types come from `ApiRouteBuilder<A, M, B, I, Off>`. */
class RouteBuilder {
  /** `lookup`: of the API tree, so `r.contract()` can name the contract in its errors. */
  constructor(
    readonly stack: readonly MiddlewareItem[] = [],
    private readonly lookup: TreeLookup = new Map(),
    readonly bindings: Bindings = {},
    readonly interceptors: readonly AnyInterceptor[] = [],
    /** `.withoutImplicitBinding()` (H14 #163): the contracts mounted here bind no registered model. */
    readonly implicitBinding: boolean = true,
    /** `.scopeBindings()` (H14 #163): the contracts mounted here resolve a child model through its parent. */
    readonly scopedBindings: boolean = false,
    /** The endpoint callback's `r.bodyLimit()` value, copied at the call, and how many times it was called (H48 #382). */
    readonly bodyLimitOption: unknown = undefined,
    readonly bodyLimitCalls: number = 0,
    /**
     * Set on the builder of an `endpoints` callback only: every `r.request()` value, shared by all builders made from it,
     * so a call on a builder the callback does not return is never lost (H10 #137).
     */
    readonly requests?: unknown[],
  ) {}

  /** The FormRequest of one endpoint (H10 #137): checked when the route is planned. */
  request(formRequest: unknown) {
    if (!this.requests) fail("r.request() belongs to an endpoints callback: r.contract(c, Ctrl, { endpoints: { store: (r) => r.request(StoreRequest) } })");
    this.requests!.push(formRequest);
    return this;
  }

  middleware(...middleware: MiddlewareItem[]) {
    middleware.forEach(checkMiddleware);
    return new RouteBuilder([...this.stack, ...middleware], this.lookup, this.bindings, this.interceptors, this.implicitBinding, this.scopedBindings, this.bodyLimitOption, this.bodyLimitCalls, this.requests);
  }

  /** Drops every middleware of `middleware` from the stack: the same value only, as in the 0.5 `withoutMiddleware`. */
  withoutMiddleware(...middleware: MiddlewareItem[]) {
    return new RouteBuilder(
      this.stack.filter((item) => !middleware.includes(item)),
      this.lookup,
      this.bindings,
      this.interceptors,
      this.implicitBinding,
      this.scopedBindings,
      this.bodyLimitOption,
      this.bodyLimitCalls,
      this.requests,
    );
  }

  /** Interceptors around the handlers of what this builder mounts (H11 #138): first registered is outermost. */
  interceptor(...interceptors: AnyInterceptor[]) {
    interceptors.forEach(checkInterceptor);
    return new RouteBuilder(this.stack, this.lookup, this.bindings, [...this.interceptors, ...interceptors], this.implicitBinding, this.scopedBindings, this.bodyLimitOption, this.bodyLimitCalls, this.requests);
  }

  /** Binds path params for what this builder mounts (H7 #118): a later call wins a key it binds again. */
  bind(bindings: Record<string, Binder>) {
    // The checked snapshot is what the builder keeps: a getter or a Proxy that answers another binder on a second read
    // cannot store something the check never saw, and a key the check read is never dropped (H7 #118 follow-up)
    const checked = copyBindingMap(bindings);
    return new RouteBuilder(this.stack, this.lookup, Object.freeze({ ...this.bindings, ...checked }), this.interceptors, this.implicitBinding, this.scopedBindings, this.bodyLimitOption, this.bodyLimitCalls, this.requests);
  }

  /** The contracts mounted from the returned builder bind no registered model (H14 #163): a param stays a string. */
  withoutImplicitBinding() {
    return new RouteBuilder(this.stack, this.lookup, this.bindings, this.interceptors, false, this.scopedBindings, this.bodyLimitOption, this.bodyLimitCalls, this.requests);
  }

  /** The contracts mounted from the returned builder resolve each child model through its parent (H14 #163). */
  scopeBindings() {
    return new RouteBuilder(this.stack, this.lookup, this.bindings, this.interceptors, this.implicitBinding, true, this.bodyLimitOption, this.bodyLimitCalls, this.requests);
  }

  /** One endpoint's body limit override (H48 #382): chainable with the other endpoint callback methods. */
  bodyLimit(limit: RouteBodyLimit) {
    return new RouteBuilder(this.stack, this.lookup, this.bindings, this.interceptors, this.implicitBinding, this.scopedBindings, copyBodyLimitMap(limit), this.bodyLimitCalls + 1, this.requests);
  }

  contract(contract: object, controller: ControllerClass, options?: ContractRouteOptions<object>): MountedContract<object> {
    // A copy: mutating the options (or their endpoints map) after r.contract() must not change the routes. Whether the
    // originals are plain is decided now, as the copy drops inherited keys. A contract that is not in the tree is
    // reported by Route.api
    const { copy, issue } = copyOptions(options);
    const names = mountedEntries(this.lookup, contract).map((e) => e.name);
    if (issue !== undefined && names.length) fail(`contract "${names.join('", "')}": ${issue}`);
    const mounted = Object.freeze({
      kind: "contract" as const,
      contract,
      controller,
      middleware: this.stack,
      interceptors: this.interceptors,
      bindings: this.bindings,
      implicitBinding: this.implicitBinding,
      scopedBindings: this.scopedBindings,
      options: copy,
    });
    return mounted;
  }

  scope(dir: string, options: ScopeRouteOptions): MountedScope {
    if (typeof options?.policy !== "function") fail(`r.scope('${dir}') needs { policy }`);
    // A scope carries no implicit opt-out or scoping: another builder's proof cannot see it (docs/v1/http.md › Model
    // binding › Scopes), so `.withoutImplicitBinding()` / `.scopeBindings()` apply to the contracts they mount
    return Object.freeze({
      kind: "scope",
      dir,
      policy: options.policy,
      middleware: this.stack,
      interceptors: this.interceptors,
      bindings: this.bindings,
    });
  }

  get(path: string, handler: MountedRoute["handler"]) { return this.route("get", path, handler); }
  post(path: string, handler: MountedRoute["handler"]) { return this.route("post", path, handler); }
  put(path: string, handler: MountedRoute["handler"]) { return this.route("put", path, handler); }
  patch(path: string, handler: MountedRoute["handler"]) { return this.route("patch", path, handler); }
  delete(path: string, handler: MountedRoute["handler"]) { return this.route("delete", path, handler); }

  /** An ad-hoc route (H12 #139): served at `path` as written, with no contract. `.name()` names it for route() (H13). */
  private route(method: AdHocMethod, path: string, handler: MountedRoute["handler"], routeName?: string): MountedRoute {
    if (typeof path !== "string" || !path.startsWith("/")) fail(`r.${method}('${String(path)}'): the path must start with "/"`);
    if (typeof handler !== "function") fail(`r.${method}('${path}') needs a handler function`);
    // An interceptor wraps a contract route's handler and its response type; an ad-hoc route has neither (H11 #138)
    if (this.interceptors.length) {
      fail(`r.${method}('${path}'): interceptors need a contract route (there is no endpoint response type to check)`);
    }
    const route = {
      kind: "route" as const,
      method,
      path,
      handler,
      middleware: this.stack,
      routeName,
      // A new frozen route: naming one never changes a route another list already holds
      name: (next: string) => {
        if (typeof next !== "string" || next.trim() === "") {
          throw new TypeError(`[@laratype/http] Route.api: r.${method}('${path}').name() needs a name, a non-empty string`);
        }
        return this.route(method, path, handler, next);
      },
    };
    return Object.freeze(route) as unknown as MountedRoute;
  }
}

const isObject = (value: unknown): value is object => typeof value === "object" && value !== null;

/**
 * On the frozen `options` copy `copyOptions` builds: the plainness issue `r.contract()` could not report there because
 * its builder had no tree entry to name the contract, or `undefined` when the options are plain. plan() reads it once it
 * names the contract. Enumerable, so a spread of the options keeps the issue (spread copies symbol keys); pinned to the
 * copy and non-configurable, so options rebuilt from scratch are checked again.
 */
const PLAIN_ISSUE = Symbol("laratype.http.checkedContractOptions");

/**
 * A frozen copy of every own string key on a `null` prototype, so nothing inherited is read later (not even from a
 * polluted `Object.prototype`) and a non-enumerable key is checked like any other.
 */
const frozenCopy = (value: object, map: (key: string, item: unknown) => unknown = (_, item) => item): object => {
  const copy: object = Object.create(null);
  // defineProperty, not assignment: an own "__proto__" key stays a key instead of setting the prototype
  for (const key of Object.getOwnPropertyNames(value)) {
    Object.defineProperty(copy, key, { value: map(key, (value as Record<string, unknown>)[key]), enumerable: true });
  }
  return copy;
};

/**
 * Why `options` or its `endpoints` map is not plain: an inherited enumerable key, whose option or callback would be
 * dropped (which fails open for auth middleware), or a prototype other than `Object.prototype` or `null` (a deeper
 * chain could hide a non-enumerable inherited callback).
 */
const plainIssue = (label: string, value: object): string | undefined => {
  for (const key in value) if (!Object.hasOwn(value, key)) return `${label}.${key} is inherited: ${label} must have own keys only`;
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return `${label} must have Object.prototype or null as its prototype, not a class instance or an Object.create(base) object`;
  return undefined;
};

/** The kinds of `http.bodyLimit` and of a route's body limit (H48 #382). */
const BODY_LIMIT_KINDS = ["json", "form", "multipart"] as const;
const BODY_LIMIT_KEYS: ReadonlySet<string> = new Set(BODY_LIMIT_KINDS);

/**
 * The declared, validated per-kind caps of each planned route, before mount resolves them against the app caps: a
 * route's `Route.api()` usually runs at module import, before `ConfigLoadServiceProvider` loads the config (H48 #382).
 */
const DECLARED_BODY_LIMITS = new WeakMap<RouteEntry, RouteBodyLimit>();

/**
 * A frozen, null-prototype copy of a body-limit map's own keys, each read once. A value that is not a plain object is
 * returned as is, so `validateBodyLimitMap()` refuses it at boot with the map's own message.
 */
const copyBodyLimitMap = (value: unknown): unknown => {
  if (!isObject(value) || Array.isArray(value)) return value;
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  for (const key in value) if (!Object.hasOwn(value, key)) return value;
  return Object.freeze(frozenCopy(value));
};

/**
 * Validates a route body-limit map (docs/v1/http.md › Default body limit › Per-route body limit): a plain object of
 * json, form and multipart caps, each a finite, positive, safe integer; an empty map is allowed and changes nothing.
 * `at` names the declaration in the diagnostic (the contract for `r.contract()`'s `bodyLimit`, the route and endpoint
 * for an `endpoints` callback's `r.bodyLimit()`).
 */
const validateBodyLimitMap = (value: unknown, at: string): RouteBodyLimit => {
  if (!isObject(value) || Array.isArray(value)) {
    fail(`${at} must be a plain object of { json?, form?, multipart? } byte caps`);
  }
  const map = value as Record<string, unknown>;
  const proto: unknown = Object.getPrototypeOf(map);
  if (proto !== Object.prototype && proto !== null) {
    fail(`${at} must have Object.prototype or null as its prototype, not a class instance or an Object.create(base) object`);
  }
  for (const key in map) {
    if (!Object.hasOwn(map, key)) fail(`${at}.${key} is inherited: ${at} must have own keys only`);
  }
  for (const key of Object.keys(map)) {
    if (!BODY_LIMIT_KEYS.has(key)) fail(`${at} has an unknown key ${JSON.stringify(key)} (keys: json, form, multipart)`);
    const cap = map[key];
    if (typeof cap !== "number" || !Number.isSafeInteger(cap) || cap <= 0) {
      fail(`${at}.${key} must be a finite positive safe integer, got ${describeValue(cap)}`);
    }
  }
  return map as RouteBodyLimit;
};

/** Resolves the route's declared caps over the app's: a kind the route does not set keeps the app's value. */
const resolveRouteBodyLimit = (declared: RouteBodyLimit, app: ResolvedBodyLimit): ResolvedBodyLimit | undefined => {
  const resolved: ResolvedBodyLimit = {
    json: routeCapOf(declared.json, app.json),
    form: routeCapOf(declared.form, app.form),
    multipart: routeCapOf(declared.multipart, app.multipart),
  };
  return BODY_LIMIT_KINDS.some((kind) => resolved[kind] !== app[kind]) ? Object.freeze(resolved) : undefined;
};

/** Merges a contract's and an endpoint's body-limit maps per kind: an endpoint value wins, a missing one keeps the contract's. */
const mergeRouteBodyLimit = (
  contract: RouteBodyLimit | undefined,
  endpoint: RouteBodyLimit | undefined,
): RouteBodyLimit | undefined => {
  if (contract === undefined && endpoint === undefined) return undefined;
  const merged: Record<string, number> = {};
  for (const kind of BODY_LIMIT_KINDS) {
    const cap = endpoint?.[kind] ?? contract?.[kind];
    if (cap !== undefined) merged[kind] = cap;
  }
  return Object.keys(merged).length === 0 ? undefined : (Object.freeze(merged) as RouteBodyLimit);
};

/**
 * Frozen copies of `r.contract()` options and their `endpoints` map, each key read once, with the `plainIssue` of the
 * originals. Anything else is returned as is, for `checkOptions` to report.
 */
const copyOptions = (options: unknown): { copy: ContractRouteOptions<object> | undefined; issue: string | undefined } => {
  if (!isObject(options)) return { copy: options as ContractRouteOptions<object> | undefined, issue: undefined };
  let issue = plainIssue("options", options);
  const copy = frozenCopy(options, (key, item) => {
    if (key === "bodyLimit") return copyBodyLimitMap(item);
    if (key !== "endpoints" || !isObject(item)) return item;
    issue ??= plainIssue("endpoints", item);
    return Object.freeze(frozenCopy(item));
  });
  // Enumerable, so `{ ...options }` keeps the issue; no string key, so every option check sees the same keys
  Object.defineProperty(copy, PLAIN_ISSUE, { value: issue, enumerable: true });
  return { copy: Object.freeze(copy) as ContractRouteOptions<object>, issue };
};

/**
 * A frozen copy of a mounted item's interceptors (H11 #138), checked as `r.interceptor()` checks its arguments: a
 * hand-built item (or a value mutated after `r.contract()`) cannot install something the request would crash on. An
 * omitted list is empty, as for `bindings`.
 */
const copyInterceptors = (at: string, value: unknown): readonly AnyInterceptor[] => {
  if (value === undefined) return Object.freeze([]);
  if (!Array.isArray(value)) fail(`${at}: interceptors must be an array of defineInterceptor(...) values`);
  const list = value as readonly unknown[];
  for (const interceptor of list) {
    if (!isInterceptor(interceptor)) fail(`${at}: ${interceptorValue(interceptor)}`);
  }
  return Object.freeze([...list]) as readonly AnyInterceptor[];
};

/** The tree entries each tree node and each contract value names, in tree order. */
type TreeLookup = ReadonlyMap<unknown, readonly TreeEntry[]>;

const treeLookup = (entries: readonly TreeEntry[]): TreeLookup => {
  const lookup = new Map<unknown, TreeEntry[]>();
  for (const e of entries) {
    for (const key of [e.node, e.entry.contract]) {
      const list = lookup.get(key);
      if (list) list.push(e);
      else lookup.set(key, [e]);
    }
  }
  return lookup;
};

/** The tree entries a mounted contract names: by its tree node (one), or by the contract value (every entry holding it). */
const mountedEntries = (lookup: TreeLookup, contract: unknown): readonly TreeEntry[] => lookup.get(contract) ?? [];

interface TreeEntry {
  readonly name: string;
  readonly entry: ApiEntry;
  /** The tree node holding the contract (`appApi.users.posts`), which `r.contract()` also takes. */
  readonly node: object;
}

/**
 * The mounted contracts of an API tree with their scope folders, depth-first: `apiRoutes()` gives the routes but not
 * the entries. The root, its nodes and endpoints are told by their brands, so a value that is not a `defineApi` tree throws.
 */
const treeEntries = (api: unknown): TreeEntry[] => {
  if (!isApiRoot(api)) return fail("expected the appApi tree built with defineApi");
  const out: TreeEntry[] = [];
  const walk = (node: object) => {
    for (const child of Object.values(node)) {
      if (isEndpoint(child)) continue;
      if (!isApiNode(child)) return fail("expected the appApi tree built with defineApi");
      const info = child[API_NODE];
      if (info.entry) out.push({ name: info.name, entry: info.entry as ApiEntry, node: child });
      walk(child);
    }
  };
  walk(api);
  return out;
};

const LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;

/** `api.example.com`: a hostname of non-empty labels with no leading or trailing hyphen; no scheme, port or path. */
const checkDomain = (domain: string) => {
  if (typeof domain !== "string" || domain.length > 253 || !domain.split(".").every((label) => label.length <= 63 && LABEL.test(label))) {
    fail(`.domain("${domain}") must be a hostname, such as "api.example.com"`);
  }
  return domain.toLowerCase();
};

/**
 * The request hostname from the `Host` header (never `X-Forwarded-Host`), without the port (dev Host headers carry
 * `:3000`; `[::1]:3000` keeps its brackets) and one trailing dot (`api.example.com.`). Without a Host header (an
 * in-process `app.request()`), the request URL's host.
 */
const hostname = (c: Context) => {
  const host = (c.req.header("host") ?? new URL(c.req.url).host).toLowerCase();
  const name = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0]!;
  return name.replace(/\.$/, "");
};

/**
 * Builds the routes of `Route.api(appApi, (r) => [...])` and checks them at runtime as the types do:
 * every contract of the tree is mounted once, every `r.scope()` names a scope folder, and every scope with
 * `authorize` has a policy. Ad-hoc routes (`r.get()`, ...) are kept apart from the contract routes.
 */
const plan = (api: unknown, entries: readonly TreeEntry[], lookup: TreeLookup, items: readonly ApiRouteItem[]): { routes: RouteEntry[]; adHoc: AdHocRouteEntry[] } => {
  if (!Array.isArray(items)) fail("the routes callback must return an array of r.contract(), r.scope() and ad-hoc routes (r.get(), ...)");

  // The app manifest's model keys, read once per Route.api: the path params a route binds implicitly (H14 #163)
  const modelKeys = manifestModelKeys();

  const scopeDirs = new Map<string, boolean>();
  for (const { entry } of entries) for (const { scope, dir } of entry.scopes) scopeDirs.set(dir, scope.authorize === true || scopeDirs.get(dir) === true);

  const scopes = new Map<string, MountedScope>();
  // Keyed by tree name: a tree node names one contract, a contract value every entry that holds it
  const contracts = new Map<string, MountedContract<object>>();
  const adHoc: AdHocRouteEntry[] = [];
  for (const item of items) {
    if (item?.kind === "scope") {
      if (!scopeDirs.has(item.dir)) fail(`"${item.dir}" is not a scope folder of the API tree (folders: ${[...scopeDirs.keys()].map((d) => `"${d}"`).join(", ") || "none"})`);
      if (scopes.has(item.dir)) fail(`scope "${item.dir}" is mounted twice`);
      // An item built without r.bind() (untyped callers) keeps its own bindings: check them here, as r.bind() does, and
      // store a copy of the one snapshot checked, so a mutation (or a getter) after this point cannot install a binder
      // the check never saw. Only an omitted `bindings` defaults to the empty map: a null one is not a map and is refused
      const scopeBindings = item.bindings;
      const bindings = copyBindingMap(scopeBindings === undefined ? {} : scopeBindings);
      const interceptors = copyInterceptors(`scope "${item.dir}"`, item.interceptors);
      scopes.set(item.dir, Object.freeze({ kind: "scope" as const, dir: item.dir, policy: item.policy, middleware: item.middleware, interceptors, bindings }));
    } else if (item?.kind === "contract") {
      const contract = item.contract;
      const matched = mountedEntries(lookup, contract);
      const names = matched.map((e) => e.name);
      if (names.length === 0) fail("a mounted contract is not in the API tree");
      const controller = item.controller;
      if (typeof controller !== "function") {
        fail(`contract "${names.join('", "')}": r.contract() got ${String(controller)} as its controller (a circular import?)`);
      }
      // An item built without r.contract() (untyped callers) is checked for plainness and copied here, as are its
      // options when they carry no issue: r.contract() pins the issue it could not report, when its builder had no tree
      // entry, to the frozen copy of the options
      const pinned = isObject(item.options) ? (item.options as { readonly [PLAIN_ISSUE]?: string })[PLAIN_ISSUE] : undefined;
      const { copy: options, issue } = pinned !== undefined ? { copy: item.options, issue: pinned } : copyOptions(item.options);
      if (issue !== undefined) fail(`contract "${names.join('", "')}": ${issue}`);
      checkOptions(names, matched[0]!.entry.contract, options);
      const twice = names.filter((name) => contracts.has(name));
      if (twice.length) fail(`contract "${twice.join('", "')}" is mounted twice`);
      // As for a scope item: an item built without r.bind() carries its own bindings, which r.bind() would have
      // checked. The one read snapshot is copied and frozen, so a mutation (or a getter) after this point cannot install
      // a binder the check never saw. An omitted `bindings` is the empty map; a null one is refused
      const itemBindings = item.bindings;
      const bindings = copyBindingMap(itemBindings === undefined ? {} : itemBindings);
      const interceptors = copyInterceptors(`contract "${names.join('", "')}"`, item.interceptors);
      const stored = Object.freeze({
        kind: "contract" as const,
        contract,
        controller,
        middleware: item.middleware,
        interceptors,
        bindings,
        // An item built by hand (typed as MountedContract) may omit them: the builder defaults are on (H14 #163)
        implicitBinding: item.implicitBinding !== false,
        scopedBindings: item.scopedBindings === true,
        options,
      });
      for (const name of names) contracts.set(name, stored);
    } else if (item?.kind === "route") {
      adHoc.push(adHocEntry(item));
    } else {
      fail("the routes callback must return r.contract(), r.scope() and ad-hoc route (r.get(), ...) items");
    }
  }

  const missing = entries.filter((e) => !contracts.has(e.name)).map((e) => e.name);
  if (missing.length) fail(`contract "${missing.join('", "')}" is not mounted (add r.contract())`);
  for (const [dir, authorize] of scopeDirs) {
    if (authorize && !scopes.has(dir)) fail(`scope "${dir}" has authorize but no policy (add r.scope('${dir}', { policy }))`);
  }

  const byName = new Map(entries.map((e) => [e.name, e.entry]));
  const routes = (apiRoutes(api as Api) as ApiRoute[]).map((route): RouteEntry => {
    const key = route.name.slice(route.name.lastIndexOf(".") + 1);
    const name = route.name.slice(0, route.name.lastIndexOf("."));
    const entry = byName.get(name)!;
    const mounted = contracts.get(name)!;
    if (!isHandler(mounted.controller, key)) {
      fail(`${route.name}: ${mounted.controller.name} has no method "${key}" (handlers must be class methods, not arrow-function fields)`);
    }
    // The endpoint's status is the source of truth: a 0.5 status decorator that disagrees would be overridden silently
    const decorated = statusMetadata(mounted.controller, key);
    if (decorated !== undefined && decorated !== route.endpoint.def.status) {
      fail(
        `${route.name}: ${mounted.controller.name}.${key} has status ${decorated} from its status decorator, but the endpoint declares ${route.endpoint.def.status}: ` +
          `declare .response(schema, ${decorated}) on the endpoint, or drop the decorator`,
      );
    }
    const endpointHooks = endpointPipeline(mounted.options, key, route.name, route.endpoint.def.body !== undefined);
    const declaredBodyLimit = mergeRouteBodyLimit(mounted.options?.bodyLimit, endpointHooks.bodyLimit);
    const scopeItems = entry.scopes.map(({ dir }) => scopes.get(dir)).filter((s): s is MountedScope => s !== undefined);
    const implicitBindings = mounted.implicitBinding === false ? [] : implicitParamNames(route.path, modelKeys);
    const scopedBindings = mounted.scopedBindings === true;
    checkScopeBindings(name, scopeItems, mounted, route.path);
    const planned = Object.freeze({
      ...route,
      controller: Object.freeze([mounted.controller, key] as const),
      // One builder can mount a scope and a contract: each middleware runs once, at its first position
      middleware: Object.freeze([...new Set([...scopeItems.flatMap((s) => s.middleware), ...mounted.middleware, ...endpointHooks.middleware])]),
      // Same rule for interceptors: scope (outer to inner), contract, then endpoint; first position wins
      interceptors: Object.freeze([...new Set([...scopeItems.flatMap((s) => s.interceptors), ...mounted.interceptors, ...endpointHooks.interceptors])]),
      policies: Object.freeze(scopeItems.map((s) => Object.freeze({ dir: s.dir, policy: s.policy }))),
      policy: mounted.options?.policy,
      bindings: routeBindings(scopeItems, mounted, route.path),
      implicitBindings: Object.freeze(implicitBindings),
      implicitBinding: mounted.implicitBinding !== false,
      scopedBindings,
      unenforced: unenforcedCaps(route),
      ...(endpointHooks.formRequest === undefined ? {} : { formRequest: endpointHooks.formRequest }),
      domain: undefined,
    }) as RouteEntry;
    if (declaredBodyLimit !== undefined) DECLARED_BODY_LIMITS.set(planned, declaredBodyLimit);
    return planned;
  });
  checkBindingKeys(routes, byName, contracts, scopes);
  checkSameRoutes(routes, adHoc);
  return { routes, adHoc };
};

/**
 * The bindings of one route: its scopes' (outer to inner), then its contract's, a later key winning. Restricted to the
 * params of the route's full path: a contract may bind a key only some of its endpoints declare.
 */
const routeBindings = (scopes: readonly MountedScope[], mounted: MountedContract<object>, path: string): Bindings => {
  const names = pathParamNames(path);
  const entries = [...scopes.flatMap((scope) => Object.entries(scope.bindings ?? {})), ...Object.entries(mounted.bindings ?? {})];
  return Object.freeze(Object.fromEntries(entries.filter(([key]) => names.has(key))));
};

/**
 * Rejects a scope binding the handler proof cannot see (docs/v1/http.md › Model binding › Scopes): the proof runs per
 * `r.contract()` call with the mounting builder's bindings only, so a route whose contract builder does not bind the
 * key would give the handler a model where its types say string. The first conflict in route order is reported. A key
 * the route binds implicitly is provided by the proof (H14 #163), but the scope binder would still replace it at
 * runtime, so the contract builder must bind it explicitly too.
 */
const checkScopeBindings = (name: string, scopes: readonly MountedScope[], mounted: MountedContract<object>, path: string): void => {
  const names = pathParamNames(path);
  for (const scope of scopes) {
    for (const key of Object.keys(scope.bindings ?? {})) {
      if (!names.has(key) || Object.hasOwn(mounted.bindings ?? {}, key)) continue;
      fail(
        `scope "${scope.dir}" binds \`${key}\`, but contract "${name}" is mounted from a builder that does not bind it: ` +
          `bind it on the contract builder, or drop it from the scope (a handler's types see only its own builder's bindings)`,
      );
    }
  }
};

/**
 * The mount-time checks of one key's Hono optional-param layout (H7 #118), shared by `r.bind()` and the implicit
 * bindings (H14 #163): `at` is the `r.bind():` or `model binding:` prefix, and each case gets the fix that works.
 */
const checkOptionalLayout = (
  at: string,
  key: string,
  path: string,
  fixes: { readonly dropped: string; readonly expansion: string },
): void => {
  const expansion = expandedPathWithoutParam(path, key);
  if (expansion === undefined) return;
  if (pathParamNames(expansion).has(key)) {
    fail(
      `${at} \`${key}\` is a param of ${path} that Hono's RegExpRouter drops from a registration's handler map (a static segment follows an optional param): ` +
        `Hono also registers \`${expansion}\`, where the handler receives no \`${key}\` even when the request carries it, so the binding would give \`undefined\`. ${fixes.dropped}`,
    );
  }
  fail(
    `${at} \`${key}\` is a required param of ${path} that Hono's optional-param expansion leaves out of a registration: ` +
      `Hono also registers \`${expansion}\`, where its router passes no \`${key}\` to the handler, so the binding would give \`undefined\` where the proof promises a model. ${fixes.expansion}`,
  );
};

/**
 * Rejects a binding key that no endpoint the binding applies to declares: `routeBindings()` drops it, so a typo (or a
 * path the parser cannot read) would otherwise pass silently. A key only some endpoints of a contract declare stays
 * valid: `routeBindings()` limits it to the routes that have the param. The implicit bindings (H14 #163) and a
 * `.scopeBindings()` route's model binders get the same fail-closed checks.
 */
const checkBindingKeys = (
  routes: readonly RouteEntry[],
  byName: ReadonlyMap<string, ApiEntry>,
  contracts: ReadonlyMap<string, MountedContract<object>>,
  scopes: ReadonlyMap<string, MountedScope>,
): void => {
  const contractParams = new Map<string, Set<string>>();
  const scopeParams = new Map<string, Set<string>>();
  for (const route of routes) {
    const name = route.name.slice(0, route.name.lastIndexOf("."));
    const names = pathParamNames(route.path);
    // A path Hono expands is registered as every prefix ending at an optional segment: a required binding the expansion
    // leaves out is missing from a shorter registration, where it would resolve `undefined`. Hono's RegExpRouter can also
    // drop a param whose placeholder is in the registration (a static segment after an optional one): the helper follows
    // the router's param count, and each case gets the fix that works.
    for (const key of Object.keys(route.bindings)) {
      checkOptionalLayout("r.bind():", key, route.path, {
        dropped: "Fix: drop the `?` of the optional params, or move the static segment before them.",
        expansion: `Fix: move \`${key}\` before the optional params, or drop their \`?\`.`,
      });
    }
    // The implicit keys: only the ones no explicit binder already checked, with their own wording and fix (H14 #163)
    for (const key of route.implicitBindings) {
      if (Object.hasOwn(route.bindings, key)) continue;
      checkOptionalLayout("model binding:", key, route.path, {
        dropped:
          "Fix: drop the `?` of the optional params, move the static segment before them, or mount the contract with .withoutImplicitBinding().",
        expansion: `Fix: move \`${key}\` before the optional params, drop their \`?\`, or mount the contract with .withoutImplicitBinding().`,
      });
    }
    // A scoped route resolves every child through a model: an explicit resolver cannot be scoped, and a model's lookup
    // must take the `scope` parameter (its absence cannot be simulated). A digit-only key is refused too: the scope is
    // built as an object, where integer-like keys sort first, so such a key would break the path order.
    if (route.scopedBindings) {
      for (const key of new Set([...Object.keys(route.bindings), ...route.implicitBindings])) {
        if (/^\d+$/.test(key)) {
          fail(
            `route "${route.name}": .scopeBindings() cannot bind the numeric param "${key}" (a numeric key breaks the path order of the scope)`,
          );
        }
      }
      for (const [key, binder] of Object.entries(route.bindings)) {
        const issue = scopedBinderIssue(key, binder);
        if (issue !== undefined) fail(issue);
      }
    }
    const forContract = contractParams.get(name) ?? new Set<string>();
    for (const key of names) forContract.add(key);
    contractParams.set(name, forContract);
    // The scopes this route's entry is under, outer to inner: a scope binding may name any of their params
    for (const { dir } of byName.get(name)?.scopes ?? []) {
      if (!scopes.has(dir)) continue;
      const forScope = scopeParams.get(dir) ?? new Set<string>();
      for (const key of names) forScope.add(key);
      scopeParams.set(dir, forScope);
    }
  }
  for (const [name, mounted] of contracts) {
    for (const key of Object.keys(mounted.bindings ?? {})) {
      if (!contractParams.get(name)?.has(key)) fail(`r.bind(): \`${key}\` is not a path param of any endpoint in ${name}`);
    }
  }
  for (const [dir, mounted] of scopes) {
    for (const key of Object.keys(mounted.bindings ?? {})) {
      if (!scopeParams.get(dir)?.has(key)) fail(`r.bind(): \`${key}\` is not a path param of any endpoint under scope "${dir}"`);
    }
  }
};

/**
 * The paths a route matches, with param names dropped: `/users/:user/posts/:id{[0-9]+}` → `/users/:/posts/:{[0-9]+}`
 * (a trailing slash counts, for Hono's strict routing). Hono serves a last optional param (`/posts/:id?`) as two
 * routes, `/posts` and `/posts/:`; its `checkOptionalParameter` expands only a path that ends with the `?`.
 */
const routeShapes = (path: string): string[] => {
  const parts = segments(path).map((segment) => segment.replace(/^:[^{?]*/, ":"));
  const shape = (list: string[]) => `/${list.join("/")}${path.length > 1 && path.endsWith("/") ? "/" : ""}`;
  const last = parts.at(-1);
  if (last?.startsWith(":") && last.endsWith("?") && path.endsWith("?")) {
    return [shape(parts.slice(0, -1)), shape([...parts.slice(0, -1), last.slice(0, -1)])];
  }
  return [shape(parts)];
};

/** A `routeShapes` shape split into its segments; the trailing slash is a flag, not an empty segment. */
interface RouteShape {
  readonly segments: readonly string[];
  readonly trailingSlash: boolean;
}

const splitShape = (shape: string): RouteShape => {
  const trailingSlash = shape.length > 1 && shape.endsWith("/");
  const body = shape === "/" ? "" : shape.slice(1, trailingSlash ? -1 : undefined);
  return { segments: body === "" ? [] : body.split("/"), trailingSlash };
};

/** A segment of a shape that `routeShapes` kept as a param: `:id`, `:user` and `:id{[0-9]+}` all match one segment. */
const isParamSegment = (segment: string) => segment.startsWith(":");

/**
 * Whether two shapes of one method can answer the same requests (H37 #322): the same number of segments and, pair by
 * pair, the same literal or a param on at least one side. A param's regex never makes it disjoint: `:id{[0-9]+}` and
 * `:id` overlap here, as the rule does not try to prove two patterns apart.
 */
const shapesOverlap = (left: string, right: string): boolean => {
  const a = splitShape(left);
  const b = splitShape(right);
  return (
    a.trailingSlash === b.trailingSlash &&
    a.segments.length === b.segments.length &&
    a.segments.every((segment, index) => {
      const other = b.segments[index]!;
      return segment === other || isParamSegment(segment) || isParamSegment(other);
    })
  );
};

/**
 * The path segments exactly as Hono reads them: `splitRoutingPath` takes a group from a `{` to the FIRST `}` (no
 * nesting, no escapes) before it splits on `/`, so `:file{.+/.+}` stays one segment and `:x{\{}/me` is two. With
 * `keepEmpty`, empty segments and a trailing `/` stay (`/a//b` → `["a", "", "b"]`), as Hono serves them; without it
 * they are dropped, as the route ranking and `routeShapes` read a path.
 */
const splitPathSegments = (path: string, keepEmpty: boolean): string[] => {
  const parts = splitRoutingPath(path);
  return keepEmpty ? parts : parts.filter((segment) => segment !== "");
};

/** The segments of a path as Hono reads them: empty segments kept (`/a//b` is served apart from `/a/b`). */
const pathSegments = (path: string): string[] => splitPathSegments(path, true);

/** Whether the path has an empty segment (`/a//b`, `//a`), which `routeShapes` drops; a trailing slash is not one. */
const hasEmptySegment = (path: string): boolean => {
  const parts = pathSegments(path);
  return parts.some((segment, index) => segment === "" && (index < parts.length - 1 || !path.endsWith("/")));
};

/** The regex of a `:name{regex}` segment, or `undefined` for a plain param or a literal. */
const paramPattern = (segment: string): string | undefined => {
  if (!segment.startsWith(":")) return undefined;
  const open = segment.indexOf("{");
  return open === -1 ? undefined : segment.slice(open + 1, segment.lastIndexOf("}"));
};

/**
 * Whether Hono serves the path's last token as a wildcard that matches any remainder, `/` included: `*` last, or a
 * literal segment that ends with it (`/files/*`, `/assets/foo*`). A `*` elsewhere matches one segment (`[^/]+`).
 */
const isTailWildcard = (token: string, last: boolean) => last && token.endsWith("*");

/** Whether one token can match a different number of segments: a tail wildcard, or a regex param that can match `/`. */
const spansTokens = (token: string, last: boolean): boolean => {
  if (isTailWildcard(token, last)) return true;
  const pattern = paramPattern(token);
  return pattern !== undefined && spansSegments(pattern);
};

/**
 * The registrations Hono builds for a path: `checkOptionalParameter` owns the expansion a path ending with `?` gets
 * (`/posts/:id?` → `/posts`, `/posts/:id`), including its rebuild of the path, which drops an empty segment, while a
 * path Hono registers as written keeps it (`/a//b`).
 */
const pathRegistrations = (path: string): string[][] => (checkOptionalParameter(path) ?? [path]).map(pathSegments);

/**
 * One Hono registration as a shape: param names dropped, while a constrained pattern
 * stays (`:id{[0-9]+}` → `:{[0-9]+}`), so two params are the same shape only without a pattern. The trailing slash and
 * an empty segment stay.
 */
const registrationShape = (registration: readonly string[]): string =>
  `/${registration.map((segment) => segment.replace(/^:[^{]*/, ":")).join("/")}`;

/** The shapes Hono registers for a path, for an exact same-route check. */
const registrationShapes = (path: string): string[] => pathRegistrations(path).map(registrationShape);

/** A token that matches exactly its own text: no param and no wildcard. An empty segment is a literal. */
const isLiteralToken = (token: string) => !token.startsWith(":") && !token.includes("*");

/**
 * Whether a param's regex can match an empty segment (`:x{.*}`, `:x{a*}`): Hono's TrieRouter serves those to `//`. An
 * invalid pattern is refused at mount, so the check reads it as able to match anything rather than trust it.
 */
const paramMatchesEmpty = (token: string): boolean => {
  const pattern = paramPattern(token);
  if (pattern === undefined) return false;
  try {
    return new RegExp(pattern).test("");
  } catch {
    return true;
  }
};

/**
 * Whether two single-segment tokens can be the same segment: a param or a `*` matches any non-empty literal, and a bare
 * `*` also an empty one (Hono's TrieRouter advances through an interior `*` when the request's segment is empty).
 */
const tokensMatch = (left: string, right: string): boolean => {
  if (left === right) return true;
  if (left === "") return right === "*" || paramMatchesEmpty(right);
  if (right === "") return left === "*" || paramMatchesEmpty(left);
  return !isLiteralToken(left) || !isLiteralToken(right);
};

/** Whether every token from `from` on can match an empty text: only a tail wildcard or a spanning param can. */
const restMatchesEmpty = (tokens: readonly string[], from: number): boolean => {
  for (let index = from; index < tokens.length; index++) {
    if (!spansTokens(tokens[index]!, index === tokens.length - 1)) return false;
  }
  return true;
};

/**
 * Whether two registrations can answer the same request path. A literal matches only itself, a param or a `*` any
 * non-empty segment, and a tail wildcard or a regex that can match `/` absorbs any number of segments, none included;
 * an empty segment matches only an empty one, a bare `*` (which Hono's TrieRouter advances through) or a regex param
 * that can match empty. This over-approximates: a regex is never proved disjoint, so it can answer true for two routes
 * Hono keeps apart, and it reads the spans `spansSegments` recognizes.
 */
const registrationsOverlap = (left: readonly string[], right: readonly string[]): boolean => {
  const memo = new Map<string, boolean>();
  const overlap = (i: number, j: number): boolean => {
    const key = `${i}:${j}`;
    const known = memo.get(key);
    if (known !== undefined) return known;
    const a = left[i];
    const b = right[j];
    let result: boolean;
    if (a === undefined && b === undefined) result = true;
    else if (a === undefined) result = restMatchesEmpty(right, j);
    else if (b === undefined) result = restMatchesEmpty(left, i);
    else if (spansTokens(a, i === left.length - 1) || spansTokens(b, j === right.length - 1)) {
      // The span matches nothing here, or it absorbs the other side's token and keeps going
      result = overlap(i + 1, j) || overlap(i, j + 1);
    } else result = tokensMatch(a, b) && overlap(i + 1, j + 1);
    memo.set(key, result);
    return result;
  };
  return overlap(0, 0);
};

/**
 * Whether a path needs the token walk on top of `routeShapes`: a wildcard, a regex param that can match `/`, an
 * optional param, or an empty segment (`routeShapes` drops it, Hono serves it apart).
 */
const needsTokenWalk = (path: string): boolean => {
  const parts = pathSegments(path);
  return parts.some(
    (segment, index) =>
      segment === "" || segment.includes("*") || segment.endsWith("?") || spansTokens(segment, index === parts.length - 1),
  );
};

/**
 * The overlap rule of H37 #322: the shapes rule, then the cases `routeShapes` cannot count. Deliberately conservative:
 * a false positive costs the developer a path change, and a miss would let an ad-hoc route answer a request that a
 * contract route's scope middleware, policies or auth should see.
 */
const pathsOverlap = (left: string, leftShapes: readonly string[], right: string, rightShapes: readonly string[]): boolean => {
  // routeShapes drops an empty segment: /a//b would read as /a/b, so those paths go through the token walk alone
  if (
    !hasEmptySegment(left) &&
    !hasEmptySegment(right) &&
    leftShapes.some((shape) => rightShapes.some((other) => shapesOverlap(shape, other)))
  ) {
    return true;
  }
  if (!needsTokenWalk(left) && !needsTokenWalk(right)) return false;
  return pathRegistrations(left).some((registration) =>
    pathRegistrations(right).some((other) => registrationsOverlap(registration, other)),
  );
};

/** `r.get('/health')`: an ad-hoc route as the check's messages name it. */
const adHocLabel = (route: AdHocRouteEntry) => `r.${route.method}('${route.path}')`;

/** `users.show (GET /api/users/:id)`: a contract route as the check's messages name it. */
const contractLabel = (route: RouteEntry) => `${route.name} (${route.method.toUpperCase()} ${route.path})`;

/**
 * Hono answers with the first of two routes that match the same requests, so a second one would never run, and a route
 * it shadows loses its scope middleware, policies and auth. One check runs over every route of the group (H37 #322):
 * two contract routes with the same method and a Hono registration of the same shape are refused (an exact repeat, not
 * a mere overlap), and an ad-hoc route may not repeat or overlap a contract route or another ad-hoc route.
 */
const checkSameRoutes = (routes: readonly RouteEntry[], adHoc: readonly AdHocRouteEntry[]) => {
  const contracts = routes.map((route) => ({
    route,
    shapes: routeShapes(route.path),
    registrations: registrationShapes(route.path),
  }));
  // The first one wins, as in Hono: it is the route that answers
  const served = new Map<string, RouteEntry>();
  for (const { route, registrations } of contracts) {
    for (const shape of registrations) {
      const key = `${route.method} ${shape}`;
      const first = served.get(key);
      if (first !== undefined) fail(`${contractLabel(first)} and ${contractLabel(route)} are the same route`);
      served.set(key, route);
    }
  }

  const earlier: { readonly route: AdHocRouteEntry; readonly shapes: readonly string[]; readonly registrations: readonly string[] }[] = [];
  for (const route of adHoc) {
    const shapes = routeShapes(route.path);
    const registrations = registrationShapes(route.path);
    const repeatedContract = contracts.find(
      ({ route: contract, registrations: contractRegistrations }) =>
        contract.method === route.method && registrations.some((shape) => contractRegistrations.includes(shape)),
    );
    if (repeatedContract !== undefined) fail(`${adHocLabel(route)} is the same route as ${repeatedContract.route.name}`);
    const repeatedAdHoc = earlier.find(
      ({ route: other, registrations: otherRegistrations }) =>
        other.method === route.method && registrations.some((shape) => otherRegistrations.includes(shape)),
    );
    if (repeatedAdHoc !== undefined) fail(`${adHocLabel(route)} is the same route as another ${adHocLabel(repeatedAdHoc.route)}`);
    const overlappingContract = contracts.find(
      ({ route: contract, shapes: contractShapes }) =>
        contract.method === route.method && pathsOverlap(route.path, shapes, contract.path, contractShapes),
    );
    if (overlappingContract !== undefined) {
      fail(`${adHocLabel(route)} can match the same requests as ${contractLabel(overlappingContract.route)}`);
    }
    const overlappingAdHoc = earlier.find(
      ({ route: other, shapes: otherShapes }) => other.method === route.method && pathsOverlap(route.path, shapes, other.path, otherShapes),
    );
    if (overlappingAdHoc !== undefined) {
      fail(`${adHocLabel(route)} can match the same requests as another ${adHocLabel(overlappingAdHoc.route)}`);
    }
    earlier.push({ route, shapes, registrations });
  }
};

/** Why a path without a param or wildcard is refused: a "|" would read as an alternative, which a path cannot express. */
const plainPathIssue = (path: string): string | undefined =>
  !path.includes("/:") && !path.includes("*") && path.includes("|")
    ? 'the path contains "|"; a path must not contain "|", register one route for each alternative'
    : undefined;

/** The registry entry of `r.get(path, handler)`: no contract or controller, and no capabilities to enforce. */
const adHocEntry = (item: MountedRoute): AdHocRouteEntry => {
  if (typeof item.path === "string") {
    // routePathIssue leaves a plain path (no param or wildcard) unchecked
    const issue = routePathIssue(item.path) ?? plainPathIssue(item.path);
    if (issue !== undefined) fail(`r.${item.method}('${item.path}'): ${issue}`);
  }
  return Object.freeze({
    method: item.method,
    path: item.path,
    // `.name()` stores the name on the value (H13 #162); the entry has it for route() and `sauf route:list`
    name: (item as { readonly routeName?: string }).routeName,
    controller: undefined,
    handler: item.handler,
    middleware: Object.freeze([...new Set(item.middleware)]),
    domain: undefined,
  });
};

/**
 * The options of `r.contract(c, Ctrl, { policy, endpoints })`, as copied by `copyOptions` (whose plainness check comes
 * first): `policy` is a class, and every `endpoints` key is an endpoint of the contract with a callback.
 */
const checkOptions = (names: readonly string[], contract: object, options: ContractRouteOptions<object> | undefined) => {
  const at = `contract "${names.join('", "')}"`;
  if (options !== undefined && (typeof options !== "object" || options === null)) fail(`${at}: r.contract() options must be { policy?, bodyLimit?, endpoints? }`);
  // A misspelled key (`endpoint`) would drop its middleware silently, as an inherited one would
  const unknown = options === undefined ? undefined : Object.keys(options).find((key) => key !== "policy" && key !== "bodyLimit" && key !== "endpoints");
  if (unknown !== undefined) fail(`${at}: r.contract() options must be { policy?, bodyLimit?, endpoints? }, not options.${unknown}`);
  if (options?.policy !== undefined && typeof options.policy !== "function") fail(`${at}: { policy } must be a policy class`);
  if (options?.bodyLimit !== undefined) validateBodyLimitMap(options.bodyLimit, `${at}: { bodyLimit }`);
  // As the route proof does, and as a scope with `authorize` needs its r.scope() policy: an endpoint with its own
  // .authorize() needs the contract's policy. This fires when the flag is true at runtime; the route proof is stricter on
  // purpose and wants a policy for any boolean `.authorize(flag)`. Its methods are the type check's; the kernel runs it
  // for every route whose resolved authorize is true (H8 #122)
  const contractKeys = contractEndpoints(contract as AnyContract);
  if (options?.policy === undefined) {
    const authorized = contractKeys.find(([, e]) => e.def.authorize === true);
    if (authorized) fail(`${names[0]}.${authorized[0]}: endpoint has .authorize() but r.contract() has no { policy }`);
  }
  if (options === undefined) return;
  const endpoints: Record<string, unknown> | undefined = options.endpoints;
  if (endpoints === undefined) return;
  if (typeof endpoints !== "object" || endpoints === null) fail(`${at}: { endpoints } must map endpoint names to (r) => r.middleware(...)`);
  const keys = new Set(contractKeys.map(([key]) => key));
  for (const key of Object.keys(endpoints!)) {
    if (!keys.has(key)) fail(`${at}: endpoints.${key} is not an endpoint of the contract (endpoints: ${[...keys].map((k) => `"${k}"`).join(", ")})`);
    if (!isCallback(endpoints![key])) fail(`${at}: endpoints.${key} must be a callback, (r) => r.middleware(...)`);
  }
};

/**
 * A function that can be called: not a class (a middleware class compiles under a key typed `Function`, such as
 * hasOwnProperty). A class source starts with the `class` keyword, then whitespace, a comment or `{`, and never a `(`
 * after them; a method shorthand (`classes(r) {}`, `class$(r) {}`, `class /* c *\/ (r) {}`) has one. A bound class or a
 * Proxy of one prints `[native code]` and gets past this check: calling it then throws its own TypeError.
 */
const isCallback = (value: unknown) => {
  if (typeof value !== "function") return false;
  const source = Function.prototype.toString.call(value);
  if (!/^class[\s{/]/.test(source)) return true;
  const rest = source.slice(5).replace(/^(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)*/, "");
  return rest.startsWith("(");
};

/** What one endpoint's `endpoints` callback adds to its route, run on a fresh builder. */
const endpointPipeline = (
  options: ContractRouteOptions<object> | undefined,
  key: string,
  name: string,
  hasBody: boolean,
): {
  middleware: readonly MiddlewareItem[];
  interceptors: readonly AnyInterceptor[];
  bodyLimit: RouteBodyLimit | undefined;
  formRequest: FormRequestClass | undefined;
} => {
  const empty = { middleware: [] as const, interceptors: [] as const, bodyLimit: undefined, formRequest: undefined };
  const endpoints = options?.endpoints as Record<string, (r: RouteBuilder) => unknown> | undefined;
  // Own keys only: an endpoint named toString must not pick up Object.prototype.toString
  if (endpoints === undefined || !Object.hasOwn(endpoints, key)) return empty;
  const callback = endpoints[key]!;
  const requests: unknown[] = [];
  const built = callback(new RouteBuilder([], new Map(), {}, [], true, false, undefined, 0, requests));
  if (!(built instanceof RouteBuilder)) fail(`${name}: endpoints.${key} must return the builder it gets, (r) => r.middleware(...)`);
  const builder = built as RouteBuilder;
  if (builder.bodyLimitCalls > 1) fail(`${name}: endpoints.${key} called r.bodyLimit() twice: merge them into one call`);
  const bodyLimit = builder.bodyLimitCalls === 0
    ? undefined
    : validateBodyLimitMap(builder.bodyLimitOption, `${name}: endpoints.${key} r.bodyLimit()`);
  if (requests.length > 1) fail(`${name}: endpoints.${key} called r.request() twice: one FormRequest per endpoint`);
  const formRequest = requests.length === 0
    ? undefined
    : checkFormRequestClass(requests[0], hasBody, (message) => fail(`${name}: ${message}`));
  return { middleware: builder.stack, interceptors: builder.interceptors, bodyLimit, formRequest };
};

/**
 * What the router does not enforce yet for a route: the verification of its headers schema (query and body are
 * validated, #106; `throttle` is enforced by `mount()`, #229; `auth` since A2 #120, `authorize` since H8 #122).
 * The one place that decides it: the mount warning and `sauf route:list` both read `RouteEntry.unenforced`.
 */
const unenforcedCaps = (route: ApiRoute): readonly UnenforcedCap[] => {
  const { headers } = route.endpoint.def;
  return Object.freeze(headers ? (["validation"] as const) : []);
};

/**
 * A handler is a method of the controller class or a class between it and the base `Controller` (or `Object`):
 * never `constructor`, an `Object.prototype` method or a base `Controller` method.
 */
const isHandler = (controller: ControllerClass, key: string): boolean => {
  if (key === "constructor") return false;
  for (let proto = controller.prototype; proto && proto !== Controller.prototype && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    const own = Object.getOwnPropertyDescriptor(proto, key);
    if (own) return typeof own.value === "function";
  }
  return false;
};

/** The 0.5 `@UseStatusCode` metadata of a handler, if `reflect-metadata` is loaded. */
const statusMetadata = (controller: ControllerClass, key: string): number | undefined => {
  const getMetadata = (Reflect as { getMetadata?: (key: unknown, target: object, property: string) => unknown }).getMetadata;
  const value = getMetadata?.(MetaDataKey.CONTROLLER_STATUS_CODE, controller.prototype, key);
  return typeof value === "number" ? value : undefined;
};

/**
 * The route lists the warning printed, per process: dev restarts re-mount the same routes (one list per `Route.api`
 * group) and must not repeat it. Capped, dropping the oldest, so it never grows without bound.
 */
const WARNED = Symbol.for("laratype.http.unenforcedWarned");
const WARNED_MAX = 32;

/** One warning per process and route set: until #105 / #121 such a route skips those checks. */
const warnUnenforced = (routes: readonly RouteEntry[]) => {
  const list = routes.filter((route) => route.unenforced.length).map((route) => `${route.name} (${route.unenforced.join(", ")})`);
  if (list.length === 0) return;
  const store = globalThis as { [WARNED]?: Set<string> };
  const warned = (store[WARNED] ??= new Set());
  const key = list.join(", ");
  if (warned.has(key)) return;
  warned.add(key);
  if (warned.size > WARNED_MAX) warned.delete(warned.values().next().value!);
  console.warn(`[@laratype/http] Route.api: ${UNENFORCED_NOTICE}, so these routes skip those checks: ${list.join(", ")}`);
};

/**
 * Whether a param pattern can match `/` (H37 #322). A pattern counts as one segment only when every piece is
 * allowlisted: a literal character other than `/`, `\d`, `\w`, an escaped literal character, a `\xHH` or `\uHHHH`
 * escape that decodes to a character other than `/`, a non-negated class whose items and ranges all exclude `/`, a
 * quantifier, an anchor, or a group whose parts pass. An alternation inside a group passes only when every alternative
 * does (`(?:json|xml)`), while an alternation outside a group counts as spanning: Hono 4.13.22 and older compiled a
 * param pattern bare (`^${p}$`), so `acme|zzz` meant `^acme` or `zzz$` and could cross a `/`. 4.13.23, the peer floor,
 * compiles `^(?:${p})$`, so this read is conservative (a false positive at worst). Everything else counts as
 * spanning: an unescaped `.`, a negated class, `\s`, `\S`, `\W`, `\D`, a `\xHH` or `\uHHHH` that decodes to `/`
 * (`\x2f`, `\u002f`), `\/`, an unknown escape (`\1`), a malformed `\x`/`\u`, `\u{...}`, a lookaround, a
 * backreference and any construct this walk does not recognize. The overlap check and `segmentRank` both call it, so
 * a spanning route is never ranked before the contract route it can answer.
 */
const spansSegments = (pattern: string): boolean => {
  const SLASH = 0x2f;
  const isDigit = (char: string | undefined) => char !== undefined && char >= "0" && char <= "9";

  /**
   * The code point and end of a `\xHH` or `\uHHHH` escape at `at`, or undefined for another escape or a malformed one
   * (too few hex digits, `\u{...}`).
   */
  const hexEscape = (at: number): { readonly code: number; readonly next: number } | undefined => {
    const kind = pattern[at + 1];
    const digits = kind === "x" ? 2 : kind === "u" ? 4 : 0;
    if (digits === 0) return undefined;
    for (let index = 0; index < digits; index++) {
      const char = pattern[at + 2 + index];
      if (char === undefined || !/[0-9A-Fa-f]/.test(char)) return undefined;
    }
    return { code: Number.parseInt(pattern.slice(at + 2, at + 2 + digits), 16), next: at + 2 + digits };
  };

  /** One class item: a literal code point, the `\d`/`\w` class, or a piece that may match `/`. */
  type ClassItem = { readonly kind: "char"; readonly code: number } | { readonly kind: "class" } | { readonly kind: "unknown" };

  /**
   * Reads one class item; a `\xHH`/`\uHHHH` is a literal (one that decodes to `/` may span), `\d`/`\w` is the class,
   * and a letter/digit escape other than those and `/` is unknown, as is `\/`.
   */
  const readClassItem = (at: number): { readonly item: ClassItem; readonly next: number } => {
    const char = pattern[at]!;
    if (char === "\\") {
      const escaped = pattern[at + 1];
      if (escaped === undefined) return { item: { kind: "unknown" }, next: pattern.length };
      if (escaped === "d" || escaped === "w") return { item: { kind: "class" }, next: at + 2 };
      const hex = hexEscape(at);
      if (hex !== undefined) {
        return hex.code === SLASH
          ? { item: { kind: "unknown" }, next: hex.next }
          : { item: { kind: "char", code: hex.code }, next: hex.next };
      }
      if (/[A-Za-z0-9]/.test(escaped) || escaped === "/") return { item: { kind: "unknown" }, next: at + 2 };
      return { item: { kind: "char", code: escaped.codePointAt(0)! }, next: at + 2 };
    }
    const code = pattern.codePointAt(at)!;
    if (code === SLASH) return { item: { kind: "unknown" }, next: at + 1 };
    return { item: { kind: "char", code }, next: at + (code > 0xffff ? 2 : 1) };
  };

  /** The index after a class, or -1 when it is negated, malformed or may include `/` by its endpoints. */
  const classEnd = (start: number): number => {
    if (pattern[start] === "^") return -1;
    if (pattern[start] === "]") return start + 1;
    let at = start;
    while (at < pattern.length) {
      const first = readClassItem(at);
      if (first.item.kind === "unknown") return -1;
      at = first.next;
      if (pattern[at] === "-" && at + 1 < pattern.length && pattern[at + 1] !== "]") {
        const second = readClassItem(at + 1);
        if (first.item.kind !== "char" || second.item.kind !== "char") return -1;
        // `[,-0]` and `[.-/]` include U+002F; a reversed range is invalid, so read it as spanning too
        if (first.item.code > second.item.code || (first.item.code <= SLASH && SLASH <= second.item.code)) return -1;
        at = second.next;
      }
      if (pattern[at] === "]") return at + 1;
    }
    return -1;
  };

  /** The index after a quantifier, or -1 when a brace does not spell `{n}`, `{n,}` or `{n,m}`. */
  const quantifierEnd = (at: number): number => {
    let index = at + 1;
    if (!isDigit(pattern[index])) return -1;
    while (isDigit(pattern[index])) index++;
    if (pattern[index] === "}") return index + 1;
    if (pattern[index] !== ",") return -1;
    index++;
    while (isDigit(pattern[index])) index++;
    return pattern[index] === "}" ? index + 1 : -1;
  };

  /** One sequence up to `|`, `)` or the end, or -1 when a piece may match `/` or is not recognized. */
  const sequenceEnd = (start: number): number => {
    let at = start;
    while (at < pattern.length) {
      const char = pattern[at]!;
      if (char === "|" || char === ")") return at;
      if (char === "\\") {
        const escaped = pattern[at + 1];
        if (escaped === undefined) return -1;
        const hex = hexEscape(at);
        if (hex !== undefined) {
          if (hex.code === SLASH) return -1;
          at = hex.next;
          continue;
        }
        if (escaped !== "d" && escaped !== "w" && (/[A-Za-z0-9]/.test(escaped) || escaped === "/")) return -1;
        at += 2;
        continue;
      }
      if (char === "[") {
        at = classEnd(at + 1);
        if (at < 0) return -1;
        continue;
      }
      if (char === "(") {
        // A plain group or a non-capturing `(?:`; a lookaround, a named group and every other `(?` may span
        if (pattern[at + 1] === "?") {
          if (pattern[at + 2] !== ":") return -1;
          at += 3;
        } else at += 1;
        at = alternationEnd(at, true);
        if (at < 0) return -1;
        at += 1;
        continue;
      }
      if (char === "." || char === "/" || char === "]" || char === "}") return -1;
      if (char === "{") {
        at = quantifierEnd(at);
        if (at < 0) return -1;
        continue;
      }
      // A literal character other than `/`, an anchor, or a quantifier; none of them can match a slash
      at += 1;
    }
    return at;
  };

  /**
   * Every alternative of one level; the index at the closing `)` (or the end), or -1 when any part may span. A `|` at
   * depth 0 is refused: Hono 4.13.22 and older compiled the pattern bare, so `a|b` was `^a` or `b$` and could reach
   * across a `/`. 4.13.23 groups it; the refusal is kept as a conservative read.
   */
  function alternationEnd(start: number, inGroup: boolean): number {
    let at = start;
    for (;;) {
      at = sequenceEnd(at);
      if (at < 0) return -1;
      if (at >= pattern.length) return inGroup ? -1 : at;
      if (pattern[at] === "|") {
        if (!inGroup) return -1;
        at += 1;
        continue;
      }
      return inGroup ? at : -1;
    }
  }

  return alternationEnd(0, false) < 0;
};

/**
 * 0 for a static segment, 0.5 for a param constrained to one segment (`:id{[0-9]+}`, more specific than a plain one),
 * 1 for a param (`:user`, `:id?`), 1.5 for a regex param that can span segments (`:path{.+}`), 2 for a wildcard.
 */
const segmentRank = (segment: string) => {
  if (!segment.startsWith(":")) return segment.includes("*") ? 2 : 0;
  const pattern = paramPattern(segment);
  return pattern === undefined ? 1 : spansSegments(pattern) ? 1.5 : 0.5;
};

/** The path segments as the route ranking and `routeShapes` read them: a `/` inside a pattern stays in its segment. */
const segments = (path: string): string[] => splitPathSegments(path, false);

/**
 * The routes sorted so a static segment comes before a param or a wildcard at the same position, comparing the
 * segments left to right (stable, so equal routes keep their tree order). Without it a parent's param route would
 * shadow a child's static one: `users.show` (`/api/users/:user`) registered first answers `GET /api/users/me` of
 * `users.me.index`.
 */
const registrationOrder = <T extends { readonly path: string }>(routes: readonly T[]): T[] => {
  const ranks = new Map(routes.map((route) => [route, segmentRanks(route.path)]));
  return [...routes].sort((a, b) => compareRanks(ranks.get(a)!, ranks.get(b)!));
};

const segmentRanks = (path: string): number[] => segments(path).map(segmentRank);

/** Negative when the path ranked `left` is registered before the one ranked `right`. */
const compareRanks = (left: readonly number[], right: readonly number[]): number => {
  for (let i = 0; i < Math.min(left.length, right.length); i++) if (left[i] !== right[i]) return left[i]! - right[i]!;
  return left.length - right.length;
};

/** What the check across groups reads of one mounted route. */
interface MountedPath {
  readonly label: string;
  readonly adHoc: boolean;
  readonly method: string;
  readonly domain: string | undefined;
  readonly path: string;
  readonly ranks: readonly number[];
  readonly shapes: readonly string[];
  readonly registrations: readonly string[];
}

const mountedPath = (route: RouteEntry | AdHocRouteEntry): MountedPath => ({
  label: route.controller === undefined ? adHocLabel(route) : contractLabel(route),
  adHoc: route.controller === undefined,
  method: route.method,
  domain: route.domain,
  path: route.path,
  ranks: segmentRanks(route.path),
  shapes: routeShapes(route.path),
  registrations: registrationShapes(route.path),
});

/** The groups mounted on each Hono app and their routes, in mount order. */
const MOUNTED = new WeakMap<Hono, { readonly groups: WeakSet<object>; readonly routes: MountedPath[] }>();

/**
 * Two groups on one app behave as one group, or the later one is refused (docs/v1/http.md › Router v2): Hono answers with
 * the route registered first, so a contract route may not overlap an earlier one that the sort of one group would
 * register after it. A repeat, and any overlap with an ad-hoc route, is refused as inside one group. A route with a
 * domain mounted before one without is accepted (every other host falls through to the later one); the other order is
 * refused on any overlap, as the route without a domain answers on that host too. Routes on two different domains never
 * answer the same request.
 */
const checkAcrossGroups = (mounted: readonly MountedPath[], added: readonly MountedPath[]): void => {
  for (const later of added) {
    for (const earlier of mounted) {
      if (later.method !== earlier.method) continue;
      if (later.domain === undefined && earlier.domain !== undefined) continue;
      if (later.domain !== undefined && earlier.domain !== undefined && later.domain !== earlier.domain) continue;
      const repeats = later.registrations.some((shape) => earlier.registrations.includes(shape));
      if (later.domain !== undefined && earlier.domain === undefined) {
        if (!repeats && !pathsOverlap(later.path, later.shapes, earlier.path, earlier.shapes)) continue;
        fail(
          `${later.label} on ${later.domain} can match the same requests as ${earlier.label}, which another group without ` +
            `a domain mounted first: mount the group with .domain() first`,
        );
      }
      if (repeats) {
        fail(`${later.label} is the same route as ${earlier.label}, which another group already mounted: keep one of them`);
      }
      const adHoc = later.adHoc || earlier.adHoc;
      if (!adHoc && compareRanks(later.ranks, earlier.ranks) >= 0) continue;
      if (!pathsOverlap(later.path, later.shapes, earlier.path, earlier.shapes)) continue;
      fail(
        adHoc
          ? `${later.label} can match the same requests as ${earlier.label}, which another group already mounted: change one of the paths`
          : `${later.label} can match the same requests as ${earlier.label}, which another group mounted first: ` +
              `mount the group of ${later.label} first, or put both routes in one Route.api() call`,
      );
    }
  }
};

/**
 * The contract policy chain of a route whose resolved `authorize` is true (H8 #122): the scopes outer to inner, the
 * endpoint policy, the key as the ability and the endpoint's own bound path params in order (the endpoint policy's
 * arguments; a scope hook gets the whole resolved record). `undefined` for every other route, so nothing runs on a
 * public or `.authorize(false)` route, an ad-hoc route or a 0.5 route.
 */
const routeAuthorization = (route: RouteEntry, checks: ContractPolicyChecks) => {
  if (!route.authorize) return undefined;
  return Object.freeze({
    ability: route.controller[1],
    scopes: Object.freeze(route.policies.map((mounted) => mounted.policy)),
    policy: route.policy,
    models: Object.freeze([...pathParamNames(route.endpoint.def.path)]),
    checks,
  });
};

/** What `RequestKernel` runs for a route: its controller method, or the handler of an ad-hoc route. */
const routeParams = (
  route: RouteEntry | AdHocRouteEntry,
  prepend: readonly MiddlewareItem[] = [],
  checks?: ContractPolicyChecks,
): KernelRouteParams => {
  if (route.controller === undefined) {
    return { method: route.method, path: route.path, modelBinding: false, handler: route.handler, middleware: [...prepend, ...route.middleware] };
  }
  return {
    method: route.method,
    path: route.path,
    name: route.name,
    modelBinding: false,
    endpoint: route.endpoint,
    // The route's declared errors, derived ones included: the dev/test undeclared-error check reads them (X3 #157)
    errors: route.errors,
    controller: route.controller as unknown as RouteParams["controller"],
    middleware: [...prepend, ...route.middleware],
    interceptors: [...route.interceptors],
    bindings: route.bindings,
    ...(route.formRequest === undefined ? {} : { formRequest: route.formRequest }),
    implicitBindings: route.implicitBindings,
    scopedBindings: route.scopedBindings,
    ...(route.bodyLimit === undefined ? {} : { bodyLimit: route.bodyLimit }),
    ...(checks === undefined ? {} : { authorization: routeAuthorization(route, checks) }),
  };
};

/**
 * The routes of one `Route.api(...)`, checked and ready to mount. `A` is the API tree it was mounted for and `M` the
 * items of its callback: they are a phantom, so `Register.routes` (H13 #162) types `route()` without putting server
 * values in the FE or the registry.
 */
export class ApiRoutes<A = unknown, M extends readonly ApiRouteItem[] = readonly ApiRouteItem[]> {
  /** @internal Phantom: the API tree and the mounted items, read by `RouteName` / `RouteParamsOf`. */
  declare readonly __type: { readonly api: A; readonly items: M };
  private currentRoutes: readonly RouteEntry[];
  /** One entry per contract route, depth-first in tree order; body limits resolve against the config at `mount()`. */
  public get routes(): readonly RouteEntry[] {
    return this.currentRoutes;
  }
  /** The ad-hoc routes (`r.get()`, ...), in callback order. They have no contract, so they are not in `routes`. */
  public readonly adHoc: readonly AdHocRouteEntry[];

  /** Built by `Route.api()` only: `@laratype/http` exports the type, not the constructor. */
  constructor(routes: readonly RouteEntry[], adHoc: readonly AdHocRouteEntry[]) {
    this.currentRoutes = Object.freeze([...routes]);
    this.adHoc = Object.freeze([...adHoc]);
  }

  /** Serves these routes on `domain` only (the request port is ignored). Other hosts fall through to the next route. */
  domain(domain: string): ApiRoutes<A, M> {
    const host = checkDomain(domain);
    const routes = this.routes.map((route) => {
      const copy = Object.freeze({ ...route, domain: host }) as RouteEntry;
      const declared = DECLARED_BODY_LIMITS.get(route);
      if (declared !== undefined) DECLARED_BODY_LIMITS.set(copy, declared);
      return copy;
    });
    return new ApiRoutes<A, M>(
      routes,
      this.adHoc.map((route) => Object.freeze({ ...route, domain: host })),
    );
  }

  /**
   * Registers every route on Hono and returns the registry entries: the contract routes, then the ad-hoc ones. Hono
   * matches in registration order, so routes are registered by specificity (`registrationOrder`), not in tree order.
   * The group is first checked against the ones already mounted on `app` (`checkAcrossGroups`).
   */
  mount(app: Hono): (RouteEntry | AdHocRouteEntry)[] {
    const mounts = MOUNTED.get(app);
    // The same group mounted on the same app again adds no route that can answer
    const added = mounts?.groups.has(this) ? [] : [...this.routes, ...this.adHoc].map(mountedPath);
    checkAcrossGroups(mounts?.routes ?? [], added);
    this.resolveBodyLimits();
    warnUnenforced(this.routes);
    // The auth factory @laratype/auth registers on import (A2 #120). Read once: the slot is untrusted (a value that
    // is not a function is "not imported"), and every route with a resolved auth fails mount() without it.
    const auth = contractAuth();
    // The counters of this mount, one store per mount (#319): two apps, or two test mounts, never share a window. The
    // cache (#166) replaces the store later; injection is deferred to it (docs/v1/http.md › Rate limiting › Store).
    // One client has one window per throttled route, so the prefix cap must exceed this mount's throttled-route count:
    // otherwise visiting every route once evicts its own blocked window. The floor bounds a small mount's prefix.
    const throttledRoutes = this.routes.filter((route) => route.throttle !== undefined).length;
    const throttleStore = new MemoryThrottleStore(undefined, Math.max(MIN_WINDOWS_PER_PREFIX, throttledRoutes + 1));
    // The policy checks @laratype/auth registers on import (H8 #122), read once for the same reason. A route whose
    // resolved authorize is true fails mount() when they are missing: authorize requires auth, so a valid contract
    // reaches this only with a @laratype/auth that registers both.
    const policies = contractPolicies();
    // Every handler is built (and its throttle checked) before the first one is registered: no half-mounted app
    const handlers = registrationOrder<RouteEntry | AdHocRouteEntry>([...this.routes, ...this.adHoc]).map((route) => {
      const prepared = route.controller !== undefined && route.auth !== undefined
        ? auth
          ? [auth(route.auth)]
          : fail(`${route.name}: the contract declares auth, but @laratype/auth is not imported.`)
        : [];
      const checks = route.controller !== undefined && route.authorize
        ? policies ?? fail(`${route.name}: the contract declares authorize, but @laratype/auth is not imported.`)
        : undefined;
      const kernel = RequestKernel.handle(routeParams(route, prepared, checks));
      // The contract's rate limit runs before the route middleware, with no middleware of its own (#229). An ad-hoc
      // route has no contract, so it has no throttle either.
      const handle = route.controller !== undefined && route.throttle ? throttled(route, route.throttle, kernel, throttleStore) : kernel;
      const domain = route.domain;
      return [route, domain === undefined ? handle : async (c: Context, next: Next) => (hostname(c) === domain ? handle(c, next) : next())] as const;
    });
    for (const [route, handle] of handlers) app.on(route.method.toUpperCase(), route.path, handle);
    if (added.length) {
      const next = mounts ?? { groups: new WeakSet<object>(), routes: [] };
      next.groups.add(this);
      next.routes.push(...added);
      MOUNTED.set(app, next);
    }
    return [...this.routes, ...this.adHoc];
  }

  /**
   * Resolves each route's declared body caps against the app caps once, when the routes are mounted, after the config
   * is loaded (H48 #382): `RouteEntry.bodyLimit`, the request path and `sauf route:list` all read this resolved value.
   * A route with no declared cap needs no config. A missing config store throws instead of freezing defaults into it.
   */
  private resolveBodyLimits(): void {
    let appLimits: ResolvedBodyLimit | undefined;
    let changed = false;
    const routes = this.routes.map((route) => {
      const declared = DECLARED_BODY_LIMITS.get(route);
      if (declared === undefined) return route;
      appLimits ??= resolveAppBodyLimitAtBoot();
      const resolved = resolveRouteBodyLimit(declared, appLimits);
      const { bodyLimit: _previous, ...rest } = route;
      const next = Object.freeze({ ...rest, ...(resolved === undefined ? {} : { bodyLimit: resolved }) }) as RouteEntry;
      DECLARED_BODY_LIMITS.set(next, declared);
      changed = true;
      return next;
    });
    if (changed) this.currentRoutes = Object.freeze(routes);
  }
}

/**
 * `Route.api(appApi, (r) => [...])` (docs/v1/http.md › Router v2): mounts the contracts of the folder tree.
 * Their URLs come from the tree, so there is no route prefix. A missing or duplicate contract, and a scope with
 * `authorize` and no policy, are compile errors and runtime errors. The mounted names are registered for `route()`.
 */
export function api<A extends { readonly [API_ROOT]: true }, const M extends readonly ApiRouteItem[]>(
  appApi: A,
  routes: (r: ApiRouteBuilder<A>) => M & CheckApiRoutes<A, M>,
): ApiRoutes<A, M> {
  if (typeof routes !== "function") fail("expected a routes callback: Route.api(appApi, (r) => [...])");
  const entries = treeEntries(appApi);
  const lookup = treeLookup(entries);
  const { routes: planned, adHoc } = plan(appApi, entries, lookup, routes(new RouteBuilder([], lookup) as unknown as ApiRouteBuilder<A>));
  registerRoutes([...planned, ...adHoc]);
  return new ApiRoutes<A, M>(planned, adHoc);
}
