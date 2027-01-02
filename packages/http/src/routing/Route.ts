import { Hono } from "hono";
import { routePathIssue } from "@laratype/contract";
import RequestKernel from "../request/Request";
import type { AppServiceProvider } from "@laratype/support";
import type { RouteOptions, RouteParams } from "../contracts/Route";

const __filterMiddleware = (allMiddleware: NonNullable<RouteOptions['middleware']>, withoutMiddleware: NonNullable<RouteOptions['middleware']>) => {
  return allMiddleware.filter((middleware) => {
    return !withoutMiddleware.includes(middleware)
  });
}

const normalizePath = (path: string) => {
  return path.replaceAll('//', '/');
}

/** Walks a 0.5 route tree and checks each route; `adds` collects what puts them on the app, run once all have passed. */
const _createNestedRoute = (
  app: Hono,
  adds: Array<() => void>,
  router: RouteOptions,
  path: string = '',
  middleware?: RouteOptions['middleware'],
  withoutMiddleware?: RouteOptions['middleware'],
  routePolicies?: Array<NonNullable<RouteOptions['can']>>,
) => {
  const routes: RouteParams[] = [];
  if (router.method && router.controller) {
    const filteredMiddleware = __filterMiddleware(
      [...(middleware ?? []), ...(router.middleware ?? [])],
      [...(withoutMiddleware ?? []), ...(router.withoutMiddleware ?? [])]
    );

    const policies = [
      ...(routePolicies ?? []),
    ]
    
    if(router.can) {
      policies.push(router.can);
    }

    const rawPath = normalizePath(`${path}${router.path}`);
    const routePath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
    const issue = routePathIssue(routePath);
    if (issue !== undefined) {
      throw new TypeError(`[@laratype/http] route ${router.method.toUpperCase()} ${JSON.stringify(routePath)}: ${issue}`);
    }
    // A 0.5 route has no per-route body limit: a `bodyLimit` key on its options is ignored, leaving the app cap and
    // the early read (docs/v1/http.md › Default body limit › Per-route body limit)
    const { bodyLimit: _ignoredBodyLimit, ...routeOptions } = router as RouteOptions & { bodyLimit?: unknown };
    const method = router.method;
    const handler = RequestKernel.handle({
      ...routeOptions,
      method,
      controller: router.controller,
      middleware: filteredMiddleware,
      can: policies
    });
    adds.push(() => app[method](routePath, handler));

    routes.push({
      method: router.method,
      middleware: filteredMiddleware,
      path: routePath,
      name: router.name,
      controller: router.controller,
      can: policies
    })
  }

  router.children?.forEach((childRouter) => {
    const routePath = normalizePath(path + router.path);
    const routeNested = _createNestedRoute(
      app,
      adds,
      childRouter,
      routePath,
      [...(middleware ?? []), ...(router.middleware ?? [])],
      [...(withoutMiddleware ?? []), ...(router.withoutMiddleware ?? [])],
      [...(routePolicies ?? []), ...(router.can ? [router.can] : [])],
    );

    routes.push(...routeNested);
  });

  return routes;
};

export const createNestedRoute = (base: string, app: Hono, router: RouteOptions) => {
  const adds: Array<() => void> = [];
  const routes = _createNestedRoute(app, adds, router, base);
  adds.forEach((add) => add());
  return routes
}

export const defineRouteGroup = (path: string, routeOptions: RouteOptions | RouteOptions[], ctx: AppServiceProvider) => {
  const app = new Hono();
  const routes: RouteParams[] = [];
  // Every route of the group is checked before any is added, so a refused route leaves the app as it was
  const groups = (Array.isArray(routeOptions) ? routeOptions : [routeOptions]).map((routeOption) => {
    const adds: Array<() => void> = [];
    routes.push(..._createNestedRoute(app, adds, routeOption, path));
    return adds;
  });
  for (const adds of groups) {
    adds.forEach((add) => add());
    ctx.apps.route('', app);
  }
  return routes
}
