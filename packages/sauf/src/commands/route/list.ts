import { AppServiceProvider, RouteRegistry, ServiceProviderType } from "@laratype/support";
import { Console, Command } from "@laratype/console";

/** Read by the `Route.api` mount warning of @laratype/http, an optional package the CLI does not import. */
const ROUTE_LIST = Symbol.for("laratype.routeList");

export default class RouteListCommand extends Command {
  public static signature = "route:list";

  public static description = "List all registered routes";

  public async providers(providers: typeof AppServiceProvider[]) {
    return providers.filter(provider => {
      return provider.type === ServiceProviderType.ROUTE_PROVIDER || provider.type === ServiceProviderType.CORE_PROVIDER;
    });
  }

  /** Before the app's providers mount the routes: this command prints the warning itself. */
  public async boot() {
    (globalThis as { [ROUTE_LIST]?: boolean })[ROUTE_LIST] = true;
  }

  public async handle() {
    delete (globalThis as { [ROUTE_LIST]?: boolean })[ROUTE_LIST];

    const routes = RouteRegistry.current().routes.map(routeRow);

    if(routes.length === 0) {
      Console.warn("No routes registered.");
      return 0;
    }

    // The "Body limit", "Not enforced" and Domain columns only show when a route has a value
    for (const column of ['Body limit', 'Not enforced', 'Domain'] as const) {
      if(!routes.some(route => route[column] !== '-')) {
        routes.forEach(route => delete (route as Partial<typeof route>)[column]);
      }
    }

    Console.table(routes)

    if(routes.some(route => route['Not enforced'] !== undefined && route['Not enforced'] !== '-')) {
      Console.warn("Headers schema validation is not enforced yet, so the routes with a \"Not enforced\" value skip those checks.");
    }

    return 0;

  }
}

/** `RouteEntry.unenforced` (validation), which @laratype/http decides (the CLI does not import that optional package). */
const notEnforcedColumn = (route: Record<string, any>) =>
  route.unenforced?.length ? route.unenforced.join(', ') : '-';

/** The built-in body caps of docs/v1/http.md › Default body limit; the CLI cannot import @laratype/http. */
const BODY_LIMIT_DEFAULTS = { json: 1_048_576, form: 1_048_576, multipart: 10_485_760 } as const;
type BodyLimitKind = keyof typeof BODY_LIMIT_DEFAULTS;
const BODY_LIMIT_KINDS: readonly BodyLimitKind[] = ['json', 'form', 'multipart'];

/**
 * The app's resolved body caps (`http.bodyLimit`), read from the core config store the same way @laratype/http does:
 * a finite cap of 0 or more, `false` for no cap, an invalid value keeping the built-in default, and `false` for the
 * whole map turning all three off.
 */
const appBodyLimit = (): Record<BodyLimitKind, number | false> => {
  const configs = (globalThis as { __laratype_configs?: Record<string, unknown> }).__laratype_configs;
  const http = configs?.http;
  const configured = typeof http === 'object' && http !== null ? (http as { bodyLimit?: unknown }).bodyLimit : undefined;
  if (configured === false) return { json: false, form: false, multipart: false };
  const values = typeof configured === 'object' && configured !== null ? (configured as Record<string, unknown>) : {};
  const cap = (value: unknown, fallback: number): number | false =>
    value === false ? false : typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
  return {
    json: cap(values.json, BODY_LIMIT_DEFAULTS.json),
    form: cap(values.form, BODY_LIMIT_DEFAULTS.form),
    multipart: cap(values.multipart, BODY_LIMIT_DEFAULTS.multipart),
  };
};

/**
 * `RouteEntry.bodyLimit` (H48 #382), the route's resolved per-kind caps, printed for the kinds that differ from the
 * app value (`json: 2097152, form: 1024`); `-` for the default.
 */
const bodyLimitColumn = (route: Record<string, any>): string => {
  const resolved = route.bodyLimit;
  if (typeof resolved !== 'object' || resolved === null) return '-';
  const app = appBodyLimit();
  const valid = (value: unknown): value is number | false =>
    value === false || (typeof value === 'number' && Number.isFinite(value));
  // A route cap that is not a finite number or false falls back to the app value, so it is not shown as an override
  const differing = BODY_LIMIT_KINDS.filter((kind) => valid(resolved[kind]) && resolved[kind] !== app[kind]);
  return differing.length ? differing.map((kind) => `${kind}: ${resolved[kind]}`).join(', ') : '-';
};

/**
 * One row of the table. Reads both registry shapes: the v2 entries of `Route.api` (name, method, path, endpoint,
 * controller, middleware, scope policies, the contract policy, domain; docs/v1/http.md › Router v2, and its ad-hoc
 * routes) and the 0.5 `RouteParams`.
 */
export const routeRow = (route: Record<string, any>) => ({
  Method: route.method,
  path: route.path,
  Name: route.name ?? '-',
  // An ad-hoc Route.api route (`r.get('/health', () => 'ok')`) has a handler, not a controller
  Controller: route.controller ? `${route.controller[0].name}::${route.controller[1]}` : 'Closure',
  // A 0.5 middleware class has a name; a `defineMiddleware()` value (H6 #117) names its handle. sauf takes no
  // dependency on @laratype/http, so the fallback stays here rather than in the package's `middlewareName`.
  Middleware: route.middleware?.length
    ? route.middleware
      .map((middleware: { name?: string; handle?: { name?: string } }) =>
        middleware.name || middleware.handle?.name || 'middleware')
      .join(', ')
    : '-',
  Policies: Array.isArray(route.policies)
    ? [
      ...route.policies.map((p: any) => `${p.dir || '(root)'}: ${p.policy.name}`),
      ...(route.policy ? [`contract: ${route.policy.name}`] : []),
    ].join(', ') || '-'
    : route.can?.length ? route.can.map((mw: any) => {
      return `${mw.ability}{${mw.args.map((arg: any) => arg.name ? arg.name : `/:${arg}`).join(', ')}}`
    }).join(', ') : '-',
  'Body limit': bodyLimitColumn(route),
  'Not enforced': notEnforcedColumn(route),
  Domain: route.domain ?? '-',
});
