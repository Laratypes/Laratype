// D7 #114: the 0.5 Route.bind / Route.model bindings live in the app container's ModelBindingRegistry
import 'reflect-metadata'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { BaseEntity, DataSource, EntitySchema, type EntityMetadata } from 'typeorm'
import { Model } from '@laratype/database'
import { Container, depsRegistry, Facade } from '@laratype/core'
import { bootProviders, HTTP_APP, InternalException, ModelBindingRegistry, ServiceProvider } from '@laratype/support'
import { Controller, Request as LaratypeRequest, RequestKernel, ResponseKernel, Route } from '../../src/index'

/** An app booted like `sauf dev`, with the facade application the kernel sets. */
const boot = () => {
  const container = new Container({ deps: depsRegistry })
  const app = new Hono()
  container.instance(HTTP_APP, app)
  Facade.setFacadeApplication(container)
  new RequestKernel(container).boot()
  return { app, container, registry: container.make(ModelBindingRegistry) }
}

afterEach(() => {
  Facade.setFacadeApplication(undefined)
})

class Legacy extends Controller {
  show(_request: unknown, bindings: Record<string, unknown>) {
    return bindings
  }
}

describe('the 0.5 route model bindings', () => {
  const bootLegacy = () => {
    const container = new Container({ deps: depsRegistry })
    const app = new Hono()
    container.instance(HTTP_APP, app)
    Facade.setFacadeApplication(container)
    new RequestKernel(container).boot()
    new ResponseKernel(container).boot()
    return app
  }

  it('Route.bind writes the binding into the app registry and the request resolves it', async () => {
    const { app, registry } = boot()
    const resolver = (value: string) => ({ id: Number(value) })
    Route.bind('user', resolver)
    expect(registry.bindings.user).toBe(resolver)

    app.get('/legacy/users/:user', RequestKernel.handle({ method: 'get', path: '/legacy/users/:user', controller: [Legacy, 'show'] }))
    expect(await (await app.request('/legacy/users/7')).json()).toEqual({ user: { id: 7 } })
  })

  it('answers 404 for a numeric-key Route.model binding when the path key does not fit or misses (A10 #464)', async () => {
    const container = new Container({ deps: depsRegistry })
    const app = new Hono()
    container.instance(HTTP_APP, app)
    Facade.setFacadeApplication(container)
    new RequestKernel(container).boot()
    new ResponseKernel(container).boot()

    class HttpUser extends Model {
      declare id: number
      declare name: string
    }
    const schema = new EntitySchema({
      name: 'HttpUser',
      tableName: 'http_user',
      target: HttpUser,
      columns: {
        id: { type: Number, primary: true },
        name: { type: String },
      },
    })
    const dataSource = new DataSource({
      type: 'mysql',
      host: 'localhost',
      username: 'bench',
      database: 'bench',
      entities: [schema],
      synchronize: false,
    })
    await (dataSource as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas()
    const metadata = dataSource.getMetadata('HttpUser')
    const lookups: unknown[] = []
    ;(HttpUser as any).dataSource = {}
    ;(HttpUser as any).getRepository = () => ({
      metadata,
      manager: { connection: { driver: { options: { type: 'mysql' } } } },
      findOne: async (options: { where?: { id?: unknown } }) => {
        lookups.push(options.where)
        return String(options.where?.id) === '1' ? Object.assign(new HttpUser(), { id: 1, name: 'Ada' }) : null
      },
    })
    Route.model('user', HttpUser)

    class UserController extends Controller {
      show(_request: unknown, bindings: Record<string, unknown>) {
        return { user: bindings.user }
      }
    }
    app.get('/legacy/users/:user', RequestKernel.handle({
      method: 'get',
      path: '/legacy/users/:user',
      controller: [UserController, 'show'],
    }))

    const hit = await app.request('/legacy/users/1')
    expect(hit.status).toBe(200)
    expect(await hit.json()).toEqual({ user: { id: 1, name: 'Ada' } })
    for (const path of ['/legacy/users/999', '/legacy/users/abc']) {
      const response = await app.request(path)
      expect(response.status, path).toBe(404)
      expect(await response.json(), path).toEqual({
        code: 'NOT_FOUND',
        message: 'Requested resource not found.',
      })
    }
    // "abc" does not fit the numeric key and is answered as a miss before any query
    expect(lookups).toEqual([{ id: '1' }, { id: '999' }])
  })

  it('keeps findOne({ where }) for a plain TypeORM BaseEntity binding with an empty and a populated table (A10 #464)', async () => {
    const app = bootLegacy()
    let rows: Array<{ id: string; name: string }> = []
    const findOneCalls: unknown[] = []
    const find = vi.fn(async () => rows)
    class PlainUser extends BaseEntity {
      declare id: string
      declare name: string
    }
    ;(PlainUser as any).dataSource = {}
    ;(PlainUser as any).getRepository = () => ({
      metadata: { primaryColumns: [{ propertyName: 'id' }] },
      findOne: async (options: { where?: Record<string, unknown> }) => {
        findOneCalls.push(options)
        const row = rows.find((entry) => String(entry.id) === String(options.where?.id))
        return row ? Object.assign(new PlainUser(), row) : null
      },
      find,
      createQueryBuilder: () => ({}),
    })
    Route.model('user', PlainUser)
    class UserController extends Controller {
      show(_request: unknown, bindings: Record<string, unknown>) {
        return { user: bindings.user }
      }
    }
    app.get('/legacy/users/:user', RequestKernel.handle({
      method: 'get',
      path: '/legacy/users/:user',
      controller: [UserController, 'show'],
    }))

    const empty = await app.request('/legacy/users/7')
    expect(empty.status).toBe(404)
    expect(await empty.json()).toEqual({ code: 'NOT_FOUND', message: 'Requested resource not found.' })
    expect(findOneCalls).toEqual([{ where: { id: '7' } }])
    expect(find).not.toHaveBeenCalled()

    rows = [{ id: '1', name: 'Ada' }, { id: '7', name: 'Grace' }, { id: '8', name: 'Lin' }]
    findOneCalls.length = 0
    const hit = await app.request('/legacy/users/7?user=1&user=2')
    expect(hit.status).toBe(200)
    expect(await hit.json()).toEqual({ user: { id: '7', name: 'Grace' } })
    expect(findOneCalls).toEqual([{ where: { id: '7' } }])
    expect(find).not.toHaveBeenCalled()
  });

  it('keeps the first primary column lookup for a composite-key Model binding (A10 #464)', async () => {
    const app = bootLegacy()
    class CompositeUser extends Model {
      declare id: number
      declare tenantId: string
      declare name: string
    }
    const schema = new EntitySchema({
      name: 'CompositeUser',
      tableName: 'composite_user',
      target: CompositeUser,
      columns: {
        id: { type: Number, primary: true },
        tenantId: { type: String, primary: true },
        name: { type: String },
      },
    })
    const dataSource = new DataSource({
      type: 'mysql',
      host: 'localhost',
      username: 'bench',
      database: 'bench',
      entities: [schema],
      synchronize: false,
    })
    await (dataSource as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas()
    let rows: Array<{ id: number; tenantId: string; name: string }> = []
    const lookups: unknown[] = []
    const find = vi.fn(async () => rows)
    ;(CompositeUser as any).dataSource = {}
    ;(CompositeUser as any).getRepository = () => ({
      metadata: dataSource.getMetadata('CompositeUser'),
      manager: { connection: { driver: { options: { type: 'mysql' } } } },
      findOne: async (options: { where?: Record<string, unknown> }) => {
        lookups.push(options.where)
        const row = rows.find((entry) => String(entry.id) === String(options.where?.id))
        return row ? Object.assign(new CompositeUser(), row) : null
      },
      find,
    })
    Route.model('user', CompositeUser)
    class UserController extends Controller {
      show(_request: unknown, bindings: Record<string, unknown>) {
        return { user: bindings.user }
      }
    }
    app.get('/legacy/users/:user', RequestKernel.handle({
      method: 'get',
      path: '/legacy/users/:user',
      controller: [UserController, 'show'],
    }))

    const empty = await app.request('/legacy/users/7')
    expect(empty.status).toBe(404)
    expect(lookups).toEqual([{ id: '7' }])
    expect(find).not.toHaveBeenCalled()

    rows = [
      { id: 7, tenantId: 't1', name: 'Ada' },
      { id: 8, tenantId: 't2', name: 'Grace' },
    ]
    lookups.length = 0
    const hit = await app.request('/legacy/users/7')
    expect(hit.status).toBe(200)
    expect(await hit.json()).toEqual({ user: { id: 7, tenantId: 't1', name: 'Ada' } })
    expect(lookups).toEqual([{ id: '7' }])
    expect(find).not.toHaveBeenCalled()
  });

  it('answers 404 without a lookup when a request class hands an array as the route param (A10 #464)', async () => {
    const app = bootLegacy()
    class ArrayUser extends Model {
      declare id: number
    }
    let rows: Array<{ id: number }> = []
    const find = vi.fn(async () => rows)
    const findOne = vi.fn(async () => rows[0] ?? null)
    ;(ArrayUser as any).dataSource = {}
    ;(ArrayUser as any).find = find
    ;(ArrayUser as any).findOne = findOne
    ;(ArrayUser as any).getRepository = () => ({
      metadata: { primaryColumns: [{ propertyName: 'id' }] },
    })
    Route.model('user', ArrayUser)
    class ArrayParamRequest extends LaratypeRequest {
      override param(_key?: string): any {
        return { user: ['1', '7'] }
      }
    }
    class UserController extends Controller {
      show(_request: unknown, bindings: Record<string, unknown>) {
        return { user: bindings.user }
      }
    }
    app.get('/legacy/users/:user', RequestKernel.handle({
      method: 'get',
      path: '/legacy/users/:user',
      controller: [UserController, 'show'],
      request: ArrayParamRequest,
    }))

    const empty = await app.request('/legacy/users/7')
    expect(empty.status).toBe(404)
    expect(await empty.json()).toEqual({ code: 'NOT_FOUND', message: 'Requested resource not found.' })
    rows = [{ id: 1 }, { id: 7 }]
    const populated = await app.request('/legacy/users/7')
    expect(populated.status).toBe(404)
    expect(await populated.json()).toEqual({ code: 'NOT_FOUND', message: 'Requested resource not found.' })
    expect(find).not.toHaveBeenCalled()
    expect(findOne).not.toHaveBeenCalled()
  });

  it('a bare bootProviders() boot writes the binder the request path reads', async () => {
    // No Serve and no manual setFacadeApplication(): the bare boot supplies the facade application
    Facade.setFacadeApplication(undefined)

    const container = new Container({ deps: depsRegistry })
    const app = new Hono()
    container.instance(HTTP_APP, app)
    class User {
      static dataSource = {}
      static getRepository() {
        return { metadata: { primaryColumns: [{ propertyName: 'id' }] } }
      }
      // The implicit primary-key lookup that would run without the restricted binder
      static findOne = vi.fn(async () => ({ id: 1, tenantId: 'another-tenant' }))
    }
    const registry = new ModelBindingRegistry()
    registry.models = { User }
    registry.paramModelMap = { user: 'User' }
    container.instance(ModelBindingRegistry, registry)

    class Binder extends ServiceProvider {
      boot() {
        Route.bind('user', (value) => ({ id: Number(value), tenantId: 'tenant-7' }))
      }
    }

    await bootProviders(container, [RequestKernel, Binder])
    expect(Facade.getFacadeApplication()).toBe(container)
    expect(container.make(ModelBindingRegistry).bindings.user).toBeTypeOf('function')

    app.get('/legacy/users/:user', RequestKernel.handle({ method: 'get', path: '/legacy/users/:user', controller: [Legacy, 'show'] }))
    expect(await (await app.request('/legacy/users/7')).json()).toEqual({
      user: { id: 7, tenantId: 'tenant-7' },
    })
    expect(User.findOne).not.toHaveBeenCalled()
  })

  it('Route.bind() throws before an app is booted', () => {
    expect(() => Route.bind('user', () => null)).toThrow(InternalException)
    expect(() => Route.bind('user', () => null)).toThrow('[@laratype/http] Route.bind() ran before an app was booted')
  })

  it('Route.model() throws before an app is booted', () => {
    expect(() => Route.model('user', class User {})).toThrow(InternalException)
    expect(() => Route.model('user', class User {})).toThrow('[@laratype/http] Route.model() ran before an app was booted')
  })

  it('RequestKernel.register() clears the route bindings and keeps the models and the param map', () => {
    const container = new Container({ deps: depsRegistry })
    container.instance(HTTP_APP, new Hono())
    class User {}
    const registry = new ModelBindingRegistry()
    registry.bindings = { user: () => null }
    registry.models = { User }
    registry.paramModelMap = { user: 'User' }
    container.instance(ModelBindingRegistry, registry)

    new RequestKernel(container).register()

    expect(container.make(ModelBindingRegistry).bindings).toEqual({})
    expect(container.make(ModelBindingRegistry).models).toEqual({ User })
    expect(container.make(ModelBindingRegistry).paramModelMap).toEqual({ user: 'User' })
  })

  it('keeps a binder an app provider registers in register(), before the kernel boots', async () => {
    const container = new Container({ deps: depsRegistry })
    container.instance(HTTP_APP, new Hono())
    Facade.setFacadeApplication(container)
    const binder = (value: string) => ({ id: Number(value) })
    class RegistersBinder extends ServiceProvider {
      register() {
        Route.bind('user', binder)
      }
    }

    // bootstrap's order: RequestKernel first, then the app providers
    await bootProviders(container, [RequestKernel, RegistersBinder])

    expect(container.make(ModelBindingRegistry).bindings.user).toBe(binder)
  })
})

describe('0.5 Route.model lookups over real TypeORM metadata (A10 #464)', () => {
  const keyTransformer = {
    to: (value: unknown) => String(value),
    from: (value: unknown) => String(value),
  }

  class PlainUser extends BaseEntity {
    declare id: number
    declare name: string
  }

  class RouteKeyUser extends BaseEntity {
    declare id: number
    declare name: string
    static findByRouteKey = vi.fn(async () => Object.assign(new RouteKeyUser(), { id: 999, name: 'Wrong' }))
  }

  class CompositeUser extends Model {
    declare id: number
    declare tenantId: string
    declare name: string
  }

  class OverrideUser extends Model {
    declare id: number
    declare slug: string
    declare name: string
    static override get primaryKey(): string {
      return 'slug'
    }
  }

  class IntUser extends Model {
    declare id: number
    declare name: string
  }

  class StringUser extends Model {
    declare id: string
    declare name: string
  }

  class TransformerUser extends Model {
    declare id: string
    declare name: string
  }

  const schemas = [
    new EntitySchema({
      name: 'PlainUser',
      tableName: 'plain_user',
      target: PlainUser,
      columns: { id: { type: Number, primary: true }, name: { type: String } },
    }),
    new EntitySchema({
      name: 'RouteKeyUser',
      tableName: 'route_key_user',
      target: RouteKeyUser,
      columns: { id: { type: Number, primary: true }, name: { type: String } },
    }),
    new EntitySchema({
      name: 'CompositeUser',
      tableName: 'composite_user',
      target: CompositeUser,
      columns: {
        id: { type: Number, primary: true },
        tenantId: { type: String, primary: true },
        name: { type: String },
      },
    }),
    new EntitySchema({
      name: 'OverrideUser',
      tableName: 'override_user',
      target: OverrideUser,
      columns: {
        id: { type: Number, primary: true },
        slug: { type: String },
        name: { type: String },
      },
    }),
    new EntitySchema({
      name: 'IntUser',
      tableName: 'int_user',
      target: IntUser,
      columns: { id: { type: Number, primary: true }, name: { type: String } },
    }),
    new EntitySchema({
      name: 'StringUser',
      tableName: 'string_user',
      target: StringUser,
      columns: { id: { type: String, primary: true }, name: { type: String } },
    }),
    new EntitySchema({
      name: 'TransformerUser',
      tableName: 'transformer_user',
      target: TransformerUser,
      columns: {
        id: { type: String, primary: true, transformer: keyTransformer },
        name: { type: String },
      },
    }),
  ]

  interface QueryRecord {
    sql: string
    parameters: unknown[]
  }

  const queries: QueryRecord[] = []
  let rowsFor: (sql: string, parameters: unknown[]) => Array<Record<string, unknown>> = () => []
  let queryFailure: Error | undefined
  let dataSource: DataSource

  const runner = {
    isTransactionActive: false,
    broadcaster: { broadcast: async () => {} },
    release: async () => {},
    query: async (sql: string, parameters: unknown[] = [], useStructuredResult = false) => {
      queries.push({ sql, parameters })
      if (queryFailure) throw queryFailure
      const records = rowsFor(sql, parameters)
      return useStructuredResult ? { records, raw: records, affected: 0 } : records
    },
  }

  const rawRows = (metadata: EntityMetadata, rows: Array<Record<string, unknown>>) =>
    rows.map((row) => {
      const raw: Record<string, unknown> = {}
      for (const [property, value] of Object.entries(row)) {
        const column = metadata.findColumnWithPropertyName(property)
        if (column) raw[`${metadata.name}_${column.databaseName}`] = value
      }
      return raw
    })

  const serveRows = (Provider: { name: string }, rows: Array<Record<string, unknown>>) => {
    const raw = rawRows(dataSource.getMetadata(Provider.name), rows)
    rowsFor = (_sql, parameters) => {
      const parameter = parameters[0]
      return raw.filter((row) => Object.values(row).some((value) => String(value) === String(parameter)))
    }
  }

  const bootRoute = (modelClass: unknown, requestClass?: typeof LaratypeRequest) => {
    const container = new Container({ deps: depsRegistry })
    const app = new Hono()
    container.instance(HTTP_APP, app)
    Facade.setFacadeApplication(container)
    new RequestKernel(container).boot()
    new ResponseKernel(container).boot()
    Route.model('user', modelClass)
    class UserController extends Controller {
      show(_request: unknown, bindings: Record<string, unknown>) {
        return { user: bindings.user }
      }
    }
    app.get('/legacy/users/:user', RequestKernel.handle({
      method: 'get',
      path: '/legacy/users/:user',
      controller: [UserController, 'show'],
      ...(requestClass ? { request: requestClass } : {}),
    }))
    return app
  }

  const expectOneQuery = (Provider: { name: string }, pattern: RegExp, parameters: unknown[]) => {
    expect(queries).toHaveLength(1)
    const query = queries[0]!
    const table = dataSource.getMetadata(Provider.name).tableName
    expect(query.sql).toContain(`FROM \`${table}\` \`${Provider.name}\``)
    expect(query.sql).toMatch(pattern)
    expect(query.parameters).toEqual(parameters)
  }

  beforeAll(async () => {
    dataSource = new DataSource({
      type: 'mysql',
      host: 'localhost',
      username: 'bench',
      database: 'bench',
      entities: schemas,
      synchronize: false,
    })
    await (dataSource as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas()
    ;(dataSource as unknown as { createQueryRunner: () => unknown }).createQueryRunner = () => runner
    for (const Provider of [PlainUser, RouteKeyUser, CompositeUser, OverrideUser, IntUser, StringUser, TransformerUser]) {
      ;(Provider as unknown as { dataSource: DataSource }).dataSource = dataSource
    }
  })

  beforeEach(() => {
    queries.length = 0
    rowsFor = () => []
    queryFailure = undefined
    RouteKeyUser.findByRouteKey.mockClear()
  })

  it('keeps the plain BaseEntity findOne(where) lookup with an empty table and several rows', async () => {
    const app = bootRoute(PlainUser)
    serveRows(PlainUser, [])
    const empty = await app.request('/legacy/users/7')
    expect(empty.status).toBe(404)
    expect(await empty.json()).toEqual({ code: 'NOT_FOUND', message: 'Requested resource not found.' })
    expectOneQuery(PlainUser, /`PlainUser`\.`id` = \?/, ['7'])

    queries.length = 0
    serveRows(PlainUser, [
      { id: 1, name: 'Ada' },
      { id: 7, name: 'Grace' },
      { id: 8, name: 'Lin' },
    ])
    const hit = await app.request('/legacy/users/7')
    expect(hit.status).toBe(200)
    expect(await hit.json()).toEqual({ user: { id: 7, name: 'Grace' } })
    expectOneQuery(PlainUser, /`PlainUser`\.`id` = \?/, ['7'])
  })

  it('ignores a BaseEntity findByRouteKey override and still uses findOne(where)', async () => {
    const app = bootRoute(RouteKeyUser)
    serveRows(RouteKeyUser, [
      { id: 1, name: 'Ada' },
      { id: 7, name: 'Grace' },
    ])
    const hit = await app.request('/legacy/users/7')
    expect(hit.status).toBe(200)
    expect(await hit.json()).toEqual({ user: { id: 7, name: 'Grace' } })
    expect(RouteKeyUser.findByRouteKey).not.toHaveBeenCalled()
    expectOneQuery(RouteKeyUser, /`RouteKeyUser`\.`id` = \?/, ['7'])
  })

  it('looks a composite-key Model up by its first primary column', async () => {
    const app = bootRoute(CompositeUser)
    serveRows(CompositeUser, [])
    const empty = await app.request('/legacy/users/7')
    expect(empty.status).toBe(404)
    expectOneQuery(CompositeUser, /`CompositeUser`\.`id` = \?/, ['7'])

    queries.length = 0
    serveRows(CompositeUser, [
      { id: 1, tenantId: 't1', name: 'Ada' },
      { id: 7, tenantId: 't2', name: 'Grace' },
    ])
    const hit = await app.request('/legacy/users/7')
    expect(hit.status).toBe(200)
    expect(await hit.json()).toEqual({ user: { id: 7, tenantId: 't2', name: 'Grace' } })
    expectOneQuery(CompositeUser, /`CompositeUser`\.`id` = \?/, ['7'])
  })

  it('never returns a row by its slug when the Model overrides primaryKey', async () => {
    const app = bootRoute(OverrideUser)
    serveRows(OverrideUser, [{ id: 7, slug: 'ada', name: 'Wrong' }])
    const refused = await app.request('/legacy/users/ada')
    expect(refused.status).toBe(404)
    expect(await refused.json()).toEqual({ code: 'NOT_FOUND', message: 'Requested resource not found.' })
    expect(queries).toEqual([])
  })

  it('looks up int and string keys through the guarded findOne and returns the chosen row', async () => {
    const intApp = bootRoute(IntUser)
    serveRows(IntUser, [
      { id: 1, name: 'Ada' },
      { id: 7, name: 'Grace' },
      { id: 8, name: 'Lin' },
    ])
    const intHit = await intApp.request('/legacy/users/7')
    expect(intHit.status).toBe(200)
    expect(await intHit.json()).toEqual({ user: { id: 7, name: 'Grace' } })
    expectOneQuery(IntUser, /`IntUser`\.`id` = \?/, ['7'])

    queries.length = 0
    const stringApp = bootRoute(StringUser)
    serveRows(StringUser, [
      { id: '1', name: 'Ada' },
      { id: '7', name: 'Grace' },
      { id: '8', name: 'Lin' },
    ])
    const stringHit = await stringApp.request('/legacy/users/7')
    expect(stringHit.status).toBe(200)
    expect(await stringHit.json()).toEqual({ user: { id: '7', name: 'Grace' } })
    expectOneQuery(StringUser, /`StringUser`\.`id` = \?/, ['7'])
  })

  it('runs a transformer key lookup once when the user is deleted and once when found', async () => {
    const app = bootRoute(TransformerUser)
    serveRows(TransformerUser, [])
    const deleted = await app.request('/legacy/users/7')
    expect(deleted.status).toBe(404)
    expectOneQuery(TransformerUser, /`TransformerUser`\.`id` = \?/, ['7'])

    queries.length = 0
    serveRows(TransformerUser, [{ id: '7', name: 'Grace' }])
    const hit = await app.request('/legacy/users/7')
    expect(hit.status).toBe(200)
    expect(await hit.json()).toEqual({ user: { id: '7', name: 'Grace' } })
    expectOneQuery(TransformerUser, /`TransformerUser`\.`id` = \?/, ['7'])
  })

  it('answers 404 without a query for an id that does not fit its column', async () => {
    const app = bootRoute(IntUser)
    serveRows(IntUser, [{ id: 1, name: 'Ada' }, { id: 7, name: 'Grace' }])
    for (const key of ['abc', '1e3']) {
      const response = await app.request(`/legacy/users/${key}`)
      expect(response.status, key).toBe(404)
      expect(await response.json(), key).toEqual({ code: 'NOT_FOUND', message: 'Requested resource not found.' })
    }
    expect(queries).toEqual([])
  })

  it('rejects a database error as a 500 instead of a miss', async () => {
    const app = bootRoute(IntUser)
    serveRows(IntUser, [{ id: 7, name: 'Grace' }])
    queryFailure = new Error('database down')
    const logError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const response = await app.request('/legacy/users/7')
      expect(response.status).toBe(500)
      expect(await response.text()).not.toContain('database down')
    } finally {
      logError.mockRestore()
      log.mockRestore()
    }
    expectOneQuery(IntUser, /`IntUser`\.`id` = \?/, ['7'])
  })

  it('answers 404 before any query for a non-string route param', async () => {
    class NonStringParamRequest extends LaratypeRequest {
      static value: unknown = ['7']
      override param(_key?: string): any {
        return { user: NonStringParamRequest.value }
      }
    }
    const app = bootRoute(IntUser, NonStringParamRequest)
    serveRows(IntUser, [{ id: 1, name: 'Ada' }, { id: 7, name: 'Grace' }])
    for (const value of [['7'], 7, { id: 7 }]) {
      NonStringParamRequest.value = value
      const response = await app.request('/legacy/users/7')
      expect(response.status, String(value)).toBe(404)
      expect(await response.json(), String(value)).toEqual({
        code: 'NOT_FOUND',
        message: 'Requested resource not found.',
      })
    }
    expect(queries).toEqual([])
  })
})
