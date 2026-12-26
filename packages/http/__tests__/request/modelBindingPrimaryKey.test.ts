// Model binding needs a model with one primary column (docs/v1/http.md › Model binding), over real TypeORM metadata
import 'reflect-metadata'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { BaseEntity, Column, DataSource, Entity, PrimaryColumn } from 'typeorm'
import { Container, Facade, depsRegistry } from '@laratype/core'
import { HTTP_APP, InternalException, ModelBindingRegistry, peekAppManifest, setAppManifest } from '@laratype/support'
import { defineApi, defineContract, endpoint } from '@laratype/contract'
import { Model } from '@laratype/database'
import { Controller, Request as LaratypeRequest, RequestKernel, ResponseKernel, Route } from '../../src/index'
import { resetRouteRegistry } from '../../src/routing/routeUrl'
import RequestPipeline from '../../src/request/Request'

class Key {
  @PrimaryColumn({ type: String }) id!: string
}

@Entity('composite')
class Composite extends Model {
  @PrimaryColumn({ type: Number }) id!: number
  @PrimaryColumn({ type: String }) tenantId!: string
  @Column({ type: String }) slug!: string
}
@Entity('plain_composite')
class PlainComposite extends BaseEntity {
  @PrimaryColumn({ type: Number }) id!: number
  @PrimaryColumn({ type: String }) tenantId!: string
}
class CompositeParent extends Model {
  @PrimaryColumn({ type: Number }) id!: number
  @PrimaryColumn({ type: String }) tenantId!: string
}
@Entity('inherited')
class Inherited extends CompositeParent {}
@Entity('part_embedded')
class PartEmbedded extends Model {
  @PrimaryColumn({ type: Number }) id!: number
  @Column(() => Key) tenant!: Key
}
@Entity('all_embedded')
class AllEmbedded extends Model {
  @Column(() => Key) tenant!: Key
  @Column(() => Key, { prefix: 'other' }) other!: Key
}
@Entity('with_route_key_name')
class WithRouteKeyName extends Model {
  static override readonly routeKeyName = 'slug'
  @PrimaryColumn({ type: Number }) id!: number
  @PrimaryColumn({ type: String }) tenantId!: string
  @Column({ type: String, unique: true }) slug!: string
}
@Entity('with_own_lookup')
class WithOwnLookup extends Model {
  @PrimaryColumn({ type: Number }) id!: number
  @PrimaryColumn({ type: String }) tenantId!: string
  static override async findByRouteKey(key: string, _scope?: Readonly<Record<string, object>>): Promise<any> {
    return { own: key }
  }
}
@Entity('with_primary_key')
class WithPrimaryKey extends Model {
  static override get primaryKey(): string { return 'id' }
  @PrimaryColumn({ type: Number }) id!: number
  @PrimaryColumn({ type: String }) tenantId!: string
}
@Entity('embedded_key')
class EmbeddedKey extends Model {
  @Column(() => Key) tenant!: Key
}
@Entity('embedded_key_beside_id')
class EmbeddedKeyBesideId extends Model {
  @Column({ type: Number }) id!: number
  @Column(() => Key) tenant!: Key
}
@Entity('single')
class Single extends Model {
  @PrimaryColumn({ type: Number }) id!: number
}

const composite = [Composite, PlainComposite, Inherited, PartEmbedded, AllEmbedded, WithRouteKeyName, WithOwnLookup, WithPrimaryKey]
const embedded = [EmbeddedKey, EmbeddedKeyBesideId]

const queries: { sql: string; parameters: unknown[] }[] = []
let dataSource: DataSource

const runner = {
  isTransactionActive: false,
  broadcaster: { broadcast: async () => {} },
  release: async () => {},
  query: async (sql: string, parameters: unknown[] = [], structured = false) => {
    queries.push({ sql, parameters })
    const records = [{ Single_id: 7 }]
    return structured ? { records, raw: records, affected: 0 } : records
  },
}

const logged: unknown[] = []

beforeAll(async () => {
  const entities = [...composite, ...embedded, Single]
  dataSource = new DataSource({ type: 'mysql', host: 'localhost', username: 'x', database: 'x', entities, synchronize: false })
  await (dataSource as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas()
  ;(dataSource as unknown as { createQueryRunner: () => unknown }).createQueryRunner = () => runner
  for (const model of entities) (model as typeof BaseEntity).useDataSource(dataSource)
})

beforeEach(() => {
  queries.length = 0
  logged.length = 0
  resetRouteRegistry()
  for (const method of ['error', 'log'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => { logged.push(...args) })
  }
})

afterEach(() => {
  Facade.setFacadeApplication(undefined)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const boot = () => {
  const container = new Container({ deps: depsRegistry })
  const app = new Hono()
  container.instance(HTTP_APP, app)
  Facade.setFacadeApplication(container)
  new RequestKernel(container).boot()
  new ResponseKernel(container).boot()
  return { app, registry: container.make(ModelBindingRegistry) }
}

class Show extends Controller {
  show(first: any, bound: Record<string, unknown>) {
    return { user: first?.params ? first.params.user : bound.user }
  }
}

const legacyRoute = (app: Hono, path = '/users/:user', request?: typeof LaratypeRequest) => {
  app.get(path, RequestKernel.handle({ method: 'get', path, controller: [Show, 'show'], ...(request ? { request } : {}) }))
}

/** A 0.5 route bound with `Route.model`, or by the `[user]` param's model name. */
const legacy = {
  'Route.model': (model: unknown) => {
    const { app } = boot()
    Route.model('user', model)
    legacyRoute(app)
    return app
  },
  'the model name': (model: unknown) => {
    const { app, registry } = boot()
    registry.models = { User: model }
    registry.paramModelMap = { user: 'User' }
    legacyRoute(app)
    return app
  },
}

const expectRefused = async (app: Hono, model: { name: string }, reason: string) => {
  const response = await app.request('/users/sent-value')
  expect(response.status).toBe(500)
  expect(await response.json()).toEqual({ message: 'Server Error' })
  expect(queries).toEqual([])
  const error = logged.find((entry): entry is InternalException => entry instanceof InternalException)
  expect(error?.message).toBe(
    `[@laratype/http] model binding: \`user\` binds \`${model.name}\`, whose ${reason}: model binding needs a model with one`
    + " primary column. Fix: bind the param with a resolver function, Route.bind('user', (value) => ...).",
  )
}

describe.each(Object.entries(legacy))('a 0.5 route binding by %s', (_name, route) => {
  it.each(composite.map((model) => [model.name, model] as const))('refuses the composite key of %s', async (_, model) => {
    await expectRefused(route(model), model, 'primary key is composite')
  })

  it.each(embedded.map((model) => [model.name, model] as const))('refuses the embedded key of %s', async (_, model) => {
    await expectRefused(route(model), model, 'primary key is inside an embedded class')
  })

  it('looks a single primary column up with one bound parameter', async () => {
    const response = await route(Single).request('/users/7')
    expect(await response.json()).toEqual({ user: { id: 7 } })
    expect(queries).toHaveLength(1)
    expect(queries[0]!.sql).toBe('SELECT `Single`.`id` AS `Single_id` FROM `single` `Single` WHERE ((`Single`.`id` = ?)) LIMIT 1')
    expect(queries[0]!.parameters).toEqual(['7'])
  })

  it.each(['production', 'development'])('answers the generic 500 body in %s', async (env) => {
    vi.stubEnv('NODE_ENV', env)
    await expectRefused(route(Composite), Composite, 'primary key is composite')
  })
})

describe('a 0.5 route binding', () => {
  it('refuses before the lookup of another param of the route', async () => {
    const { app } = boot()
    Route.model('post', Single)
    Route.model('user', Composite)
    legacyRoute(app, '/posts/:post/users/:user')
    expect((await app.request('/posts/7/users/7')).status).toBe(500)
    expect(queries).toEqual([])
  })

  it.each([
    ['an object', {}],
    ['an array-like object', { length: 1e9 }],
    ['a number', 7],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['null', null],
    ['undefined', undefined],
  ])('answers %s as the param with the miss, before the key check', async (_, param) => {
    await expect(RequestPipeline.queryFromModelBinding({ user: { model: Composite, param } }))
      .rejects.toThrow('Requested resource not found.')
    expect(queries).toEqual([])
  })

  it.each([
    ['__proto__', '__proto__'],
    ['a very long string', 'x'.repeat(100_000)],
    ['a lone surrogate', '\ud800'],
    ['control characters', '\u0000\r\n'],
  ])('refuses without %s, the param value, in the message', async (_, param) => {
    const error = await RequestPipeline.queryFromModelBinding({ user: { model: Composite, param } }).catch((e) => e)
    expect(error).toBeInstanceOf(InternalException)
    expect(error.message).not.toContain(param)
    expect(queries).toEqual([])
  })

  it('takes a resolver function for a model with a composite key', async () => {
    const { app } = boot()
    Route.bind('user', (value) => ({ model: 'Composite', value }))
    legacyRoute(app)
    expect(await (await app.request('/users/7')).json()).toEqual({ user: { model: 'Composite', value: '7' } })
    expect(queries).toEqual([])
  })
})

const contract = defineContract()({
  show: endpoint.get('/:user').response({ '~standard': { version: 1, vendor: 'test', validate: (value: unknown) => ({ value }) } } as const),
})
const api = defineApi({ users: { contract, path: '/users', scopes: [] } })

describe('a Route.api binding', () => {
  const implicit = (model: unknown) => {
    const { app, registry } = boot()
    registry.routeModels = { user: model }
    const manifest = peekAppManifest()
    setAppManifest({ configs: [], routes: [], commands: [], models: [{ name: 'User', path: 'app/models/User.ts', load: async () => ({}) }], migrations: [], seeders: [], factories: [], modules: [], lang: [] })
    Route.api(api, (r) => [r.contract(contract, Show)]).mount(app)
    if (manifest) setAppManifest(manifest)
    return app
  }

  it('refuses the default binding of a composite key without a query', async () => {
    expect((await implicit(Composite).request('/users/7')).status).toBe(500)
    expect(queries).toEqual([])
  })

  it('looks the model up by its routeKeyName', async () => {
    await implicit(WithRouteKeyName).request('/users/first-post')
    expect(queries).toHaveLength(1)
    expect(queries[0]!.sql).toContain('WHERE ((`WithRouteKeyName`.`slug` = ?))')
  })

  it('takes the model own findByRouteKey', async () => {
    expect(await (await implicit(WithOwnLookup).request('/users/7')).json()).toEqual({ user: { own: '7' } })
    expect(queries).toEqual([])
  })
})
