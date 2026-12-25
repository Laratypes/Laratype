// D7 #114: the 0.5 Route.bind / Route.model bindings live in the app container's ModelBindingRegistry
import 'reflect-metadata'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { BaseEntity, DataSource, EntitySchema } from 'typeorm'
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
