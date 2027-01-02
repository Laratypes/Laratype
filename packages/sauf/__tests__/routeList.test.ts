import { afterEach, describe, expect, it, vi } from 'vitest';
import { runInNewContext } from 'node:vm';
import { Hono } from 'hono';
import { Container, Facade } from '@laratype/core';
import { RouteRegistry } from '@laratype/support';
import { defineApi, defineContract, defineScope, endpoint } from '@laratype/contract';
import type { ContractPrefix } from '@laratype/contract';
import { Controller, Middleware, Route, defineMiddleware, registerContractAuth, registerContractPolicies } from '@laratype/http';
import { contractAuth } from '../../http/src/routing/api/contractAuth';
import { contractPolicies } from '../../http/src/routing/api/contractPolicies';
import type { ContractPolicyChecks } from '@laratype/http';
import { Console } from '@laratype/console';
import RouteListCommand, { routeRow } from '../src/commands/route/list';

// A2 #120 / H8 #122: mounting a route with a resolved auth or authorize needs @laratype/auth's registered slots. These
// tests list the registry, so permissive stand-ins are enough.
const permissiveAuth = () => defineMiddleware<{ user?: unknown }>((_request, next) => next());
if (!contractAuth()) registerContractAuth(permissiveAuth);
const permissivePolicies: ContractPolicyChecks = { check: async () => true, authorize: async () => {} };
if (!contractPolicies()) registerContractPolicies(permissivePolicies);

// `sauf route:list` reads the route registry that Route.api fills (H1 #104)
const root = defineScope()({ auth: true });
const usersUser = defineScope<ContractPrefix<'/api/users/:user', [typeof root]>>()({ authorize: true });
const users = defineContract()({ index: endpoint.get('/') });
const posts = defineContract()({ destroy: endpoint.delete('/:post') });
const appApi = defineApi({
  users: { contract: users, path: '/api/users', scopes: [{ scope: root, dir: '' }] },
  'users.posts': { contract: posts, path: '/api/users/:user/posts', scopes: [{ scope: root, dir: '' }, { scope: usersUser, dir: 'users/[user]' }] },
});

class UserController extends Controller { index() {} }
class PostController extends Controller { destroy() {} }
class UserScopePolicy {}
class PostPolicy {}
class Audit extends Middleware {}

const routes = Route.api(appApi, (r) => [
  r.contract(users, UserController),
  r.scope('users/[user]', { policy: UserScopePolicy }),
  r.middleware(Audit).contract(posts, PostController, { policy: PostPolicy }),
]);

/** The kernel sets the facade application and `RouteAppServiceProvider` binds the registry in it (D7 #114). */
const useRegistry = (entries: Array<Record<string, any>>) => {
  Facade.setFacadeApplication(new Container().instance(RouteRegistry, new RouteRegistry(entries)));
};

afterEach(() => {
  Facade.setFacadeApplication(undefined);
  vi.restoreAllMocks();
});

describe('sauf route:list', () => {
  it('lists the Route.api registry entries: auth and authorize are enforced', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    useRegistry(routes.mount(new Hono()));
    const table = vi.spyOn(Console, 'table').mockImplementation(() => {});
    const warn = vi.spyOn(Console, 'warn').mockImplementation(() => {});
    expect(await new RouteListCommand().handle()).toBe(0);
    // No route has an unenforced check left, so the "Not enforced" column is dropped
    expect(table).toHaveBeenCalledWith([
      { Method: 'get', path: '/api/users', Name: 'users.index', Controller: 'UserController::index', Middleware: '-', Policies: '-' },
      {
        Method: 'delete', path: '/api/users/:user/posts/:post', Name: 'users.posts.destroy', Controller: 'PostController::destroy',
        Middleware: 'Audit', Policies: 'users/[user]: UserScopePolicy, contract: PostPolicy',
      },
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('still marks a headers schema that is not validated yet', () => {
    expect(routeRow({ method: 'get', path: '/head', controller: [UserController, 'index'], middleware: [], unenforced: ['validation'] })['Not enforced']).toBe('validation');
  });

  it('shows the Domain column when a domain is set', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(Console, 'warn').mockImplementation(() => {});
    useRegistry(routes.domain('api.example.test').mount(new Hono()));
    const table = vi.spyOn(Console, 'table').mockImplementation(() => {});
    await new RouteListCommand().handle();
    expect(table.mock.calls[0]![0]).toEqual([
      expect.objectContaining({ Name: 'users.index', Domain: 'api.example.test' }),
      expect.objectContaining({ Name: 'users.posts.destroy', Domain: 'api.example.test' }),
    ]);
  });

  it('lists an ad-hoc route as a Closure, with the name .name() gave it (H13 #162)', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const [, , health] = Route.api(appApi, (r) => [
      r.contract(users, UserController),
      r.scope('users/[user]', { policy: UserScopePolicy }),
      r.contract(posts, PostController, { policy: PostPolicy }),
      r.middleware(Audit).get('/health', () => 'ok').name('health'),
    ]).mount(new Hono());
    expect(routeRow(health!)).toEqual({
      Method: 'get', path: '/health', Name: 'health', Controller: 'Closure', Middleware: 'Audit', Policies: '-', 'Body limit': '-', 'Not enforced': '-', Domain: '-',
    });
  });

  it('names a typed middleware by its handle (H6 #117)', () => {
    const trace = defineMiddleware(function traceMiddleware(): never { throw new Error('not run') });
    expect(routeRow({ method: 'get', path: '/me', controller: [UserController, 'me'], middleware: [Audit, trace], can: [] }).Middleware).toBe('Audit, traceMiddleware');
  });

  it('still reads 0.5 entries', () => {
    expect(routeRow({ method: 'get', path: '/me', controller: [UserController, 'me'], middleware: [Audit], can: [] })).toEqual({
      Method: 'get', path: '/me', Name: '-', Controller: 'UserController::me', Middleware: 'Audit', Policies: '-', 'Body limit': '-', 'Not enforced': '-', Domain: '-',
    });
  });

  it('prints only the body-limit kinds that differ from the app value, with - for the default (H48 #382)', () => {
    const store = globalThis as { __laratype_configs?: unknown };
    const base = { method: 'get', path: '/x', controller: [UserController, 'index'], middleware: [], can: [] };
    try {
      // No config store: the built-in defaults are the app values
      delete store.__laratype_configs;
      expect(routeRow({ ...base, bodyLimit: { json: 2_097_152, form: 1_048_576, multipart: 10_485_760 } })['Body limit']).toBe(
        'json: 2097152',
      );
      expect(routeRow(base)['Body limit']).toBe('-');
      // An app config with per-kind values and a disabled kind: equal kinds are omitted, false is shown only when it differs
      store.__laratype_configs = { http: { bodyLimit: { json: false, form: 200, multipart: 500 } } };
      expect(routeRow({ ...base, bodyLimit: { json: 64, form: 50, multipart: 500 } })['Body limit']).toBe(
        'json: 64, form: 50',
      );
      expect(routeRow({ ...base, bodyLimit: { json: false, form: 200, multipart: 500 } })['Body limit']).toBe('-');
      expect(routeRow({ ...base, bodyLimit: { json: 64, form: 200, multipart: 600 } })['Body limit']).toBe(
        'json: 64, multipart: 600',
      );
      // A route map value that is not a finite number or false falls back to the app value, so it is not printed
      expect(
        routeRow({ ...base, bodyLimit: { json: undefined, form: Number.POSITIVE_INFINITY, multipart: 600 } })['Body limit'],
      ).toBe('multipart: 600');
    } finally {
      delete store.__laratype_configs;
    }
  });

  it('shows the Body limit column in the table when a route has one, with - for the default', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const entries = routes.mount(new Hono()).map((route) =>
      'name' in route && route.name === 'users.index'
        ? { ...route, bodyLimit: { json: 2_097_152, form: 1_048_576, multipart: 10_485_760 } }
        : route,
    );
    useRegistry(entries);
    const table = vi.spyOn(Console, 'table').mockImplementation(() => {});
    expect(await new RouteListCommand().handle()).toBe(0);
    expect(table.mock.calls[0]![0]).toEqual([
      expect.objectContaining({ Name: 'users.index', 'Body limit': 'json: 2097152' }),
      expect.objectContaining({ Name: 'users.posts.destroy', 'Body limit': '-' }),
    ]);
  });

  it('prints one warning for the routes whose checks are not enforced', async () => {
    const headers = { '~standard': { version: 1, vendor: 'test', validate: (value: unknown) => ({ value }) } } as const;
    const traced = defineContract()({ index: endpoint.get('/').headers(headers) });
    const tracedApi = defineApi({ traced: { contract: traced, path: '/api/traced', scopes: [] } });
    const tracedRoutes = Route.api(tracedApi, (r) => [r.contract(traced, UserController)]);
    const mountWarning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const warn = vi.spyOn(Console, 'warn').mockImplementation(() => {});
    vi.spyOn(Console, 'table').mockImplementation(() => {});
    const command = new RouteListCommand();
    await command.boot();
    useRegistry(tracedRoutes.mount(new Hono()));
    await command.handle();
    expect([...mountWarning.mock.calls, ...warn.mock.calls]).toEqual([
      ['Headers schema validation is not enforced yet, so the routes with a "Not enforced" value skip those checks.'],
    ]);
    // Any other command keeps the mount warning
    tracedRoutes.mount(new Hono());
    expect(mountWarning.mock.calls).toEqual([[expect.stringContaining('so these routes skip those checks: traced.index (validation)')]]);

    // Only `true` under the key silences it
    const store = globalThis as { [key: symbol]: unknown };
    const key = Symbol.for('laratype.routeList');
    const printed = Symbol.for('laratype.http.unenforcedWarned');
    const values = [undefined, null, false, 0, 1, '', 'true', {}, '__proto__', 'constructor', runInNewContext('new Boolean(true)')];
    try {
      for (const value of values) {
        delete store[printed];
        mountWarning.mockClear();
        store[key] = value;
        tracedRoutes.mount(new Hono());
        expect(mountWarning, String(typeof value)).toHaveBeenCalledTimes(1);
      }
      // A getter that throws fails mount() before it registers a route
      const app = new Hono();
      Object.defineProperty(globalThis, key, { configurable: true, get: () => { throw new Error('boom'); } });
      expect(() => tracedRoutes.mount(app)).toThrow('boom');
      expect(app.routes).toEqual([]);
    } finally {
      delete store[key];
    }
  });

  it('warns when nothing is registered', async () => {
    const warn = vi.spyOn(Console, 'warn').mockImplementation(() => {});
    expect(await new RouteListCommand().handle()).toBe(0);
    expect(warn).toHaveBeenCalledWith('No routes registered.');
  });
});
