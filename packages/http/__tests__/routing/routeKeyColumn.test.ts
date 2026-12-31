// The default route key lookup needs a model with one primary column (docs/v1/database.md › Model), over real TypeORM
// metadata and real requests: r.bind, implicit binding and .scopeBindings()
import 'reflect-metadata'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { ChildEntity, Column, DataSource, Entity, EntitySchema, JoinColumn, ManyToOne, PrimaryColumn, TableInheritance } from 'typeorm'
import { Container, Facade, depsRegistry } from '@laratype/core'
import { HTTP_APP, ModelBindingRegistry, peekAppManifest, setAppManifest } from '@laratype/support'
import type { AppManifest } from '@laratype/support'
import { defineApi, defineContract, defineScope, endpoint } from '@laratype/contract'
import type { ContractPrefix } from '@laratype/contract'
import { Model } from '@laratype/database'
import { Controller, RequestKernel, ResponseKernel, Route } from '../../src/index'
import { resetRouteRegistry } from '../../src/routing/routeUrl'

class Key {
  @PrimaryColumn({ type: Number }) id!: number
}

@Entity('owner')
class Owner extends Model {
  @PrimaryColumn({ type: Number }) id!: number
}

// ---- refused: the default route key lookup needs a model with one own primary column
@Entity('beside_id')
class BesideId extends Model {
  @Column({ type: Number }) id!: number
  @Column(() => Key) tenant!: Key
  @ManyToOne(() => Owner) owner!: Owner
}
@Entity('override_part')
class OverridePart extends Model {
  static override get primaryKey(): string { return 'id' }
  @PrimaryColumn({ type: Number }) id!: number
  @PrimaryColumn({ type: String }) tenantId!: string
  @ManyToOne(() => Owner) owner!: Owner
}
@Entity('composite')
class Composite extends Model {
  @PrimaryColumn({ type: Number }) id!: number
  @PrimaryColumn({ type: String }) tenantId!: string
  @ManyToOne(() => Owner) owner!: Owner
}

// ---- accepted
@Entity('account')
class Account extends Model {
  @PrimaryColumn({ type: Number }) id!: number
}
@Entity('join_key')
class JoinKey extends Model {
  @PrimaryColumn({ type: Number }) userId!: number
  @ManyToOne(() => Account) @JoinColumn({ name: 'userId' }) user!: Account
  @ManyToOne(() => Owner) owner!: Owner
}
@Entity('single')
class Single extends Model {
  @PrimaryColumn({ type: Number }) id!: number
  @ManyToOne(() => Owner) owner!: Owner
}
@Entity('named_key')
class NamedKey extends Model {
  static override get primaryKey(): string { return 'code' }
  @PrimaryColumn({ type: Number }) code!: number
  @ManyToOne(() => Owner) owner!: Owner
}
@Entity('path_override')
class PathOverride extends Model {
  static override get primaryKey(): string { return 'tenant.id' }
  @Column({ type: Number }) id!: number
  @Column(() => Key) tenant!: Key
  @ManyToOne(() => Owner) owner!: Owner
}
@Entity('embedded_only')
class EmbeddedOnly extends Model {
  @Column(() => Key) tenant!: Key
  @ManyToOne(() => Owner) owner!: Owner
}
@Entity('part_name')
class PartName extends Model {
  static override readonly routeKeyName = 'id'
  @PrimaryColumn({ type: Number }) id!: number
  @PrimaryColumn({ type: String }) tenantId!: string
  @ManyToOne(() => Owner) owner!: Owner
}
@Entity('renamed')
class Renamed extends Model {
  static override routeKeyName: string = 'id'
  @PrimaryColumn({ type: Number }) id!: number
  @PrimaryColumn({ type: String }) tenantId!: string
}
@Entity('own_lookup')
class OwnLookup extends Model {
  @PrimaryColumn({ type: Number }) id!: number
  @PrimaryColumn({ type: String }) tenantId!: string
  static override async findByRouteKey(key: string, _scope?: Readonly<Record<string, object>>): Promise<any> {
    return { own: key }
  }
}
@Entity('animal')
@TableInheritance({ column: { type: String, name: 'kind' } })
class Animal extends Model {
  @PrimaryColumn({ type: Number }) id!: number
}
@ChildEntity('dog')
class Dog extends Animal {}
class KeyedParent extends Model {
  @PrimaryColumn({ type: Number }) id!: number
}
@Entity('inherited')
class Inherited extends KeyedParent {
  @ManyToOne(() => Owner) owner!: Owner
}
class Schemed extends Model {
  declare id: number
}
const schemedSchema = new EntitySchema({
  name: 'Schemed',
  target: Schemed,
  columns: { id: { type: Number, primary: true } },
})

const entities = [
  Owner, BesideId, OverridePart, Composite, Single, NamedKey, PathOverride, EmbeddedOnly, PartName, Renamed, Animal, Dog,
  Inherited, schemedSchema, Account, JoinKey,
]
const targets = [
  Owner, BesideId, OverridePart, Composite, Single, NamedKey, PathOverride, EmbeddedOnly, PartName, Renamed, OwnLookup, Animal,
  Dog, Inherited, Schemed, Account, JoinKey,
]

const queries: { sql: string; parameters: unknown[] }[] = []
const logged: unknown[] = []
let found = true
let dataSource: DataSource

const runner = {
  isTransactionActive: false,
  broadcaster: { broadcast: async () => {} },
  release: async () => {},
  query: async (sql: string, parameters: unknown[] = [], structured = false) => {
    queries.push({ sql, parameters })
    // Every column alias of the selected table answers 7, so any model hydrates one row
    const alias = /FROM `\w+` `(\w+)`/.exec(sql)?.[1]
    const row = Object.fromEntries([...sql.matchAll(/AS `(\w+)`/g)].map((match) => [match[1], match[1] === `${alias}_kind` ? 'dog' : 7]))
    const records = found ? [row] : []
    return structured ? { records, raw: records, affected: 0 } : records
  },
}

const modelEntry = (name: string) => ({ name, path: `app/models/${name}.ts`, load: async () => ({}) })
const manifest = (...names: string[]): AppManifest => ({
  configs: [], routes: [], commands: [], models: names.map(modelEntry), migrations: [], seeders: [], factories: [],
  modules: [], lang: [],
})
const previousManifest = peekAppManifest()

beforeAll(async () => {
  dataSource = new DataSource({ type: 'mysql', host: 'localhost', username: 'x', database: 'x', entities: [...entities, OwnLookup], synchronize: false })
  await (dataSource as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas()
  ;(dataSource as unknown as { createQueryRunner: () => unknown }).createQueryRunner = () => runner
  for (const model of targets) model.useDataSource(dataSource)
})

beforeEach(() => {
  resetRouteRegistry()
  queries.length = 0
  logged.length = 0
  found = true
  setAppManifest(manifest('User', 'Post'))
  for (const method of ['error', 'log'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => { logged.push(...args) })
  }
})

afterEach(() => {
  Facade.setFacadeApplication(undefined)
  vi.restoreAllMocks()
})

afterAll(() => {
  if (previousManifest) setAppManifest(previousManifest)
})

const anything = { '~standard': { version: 1, vendor: 'test', validate: (value: unknown) => ({ value }) } } as const

const usersContract = defineContract()({ show: endpoint.get('/:user').response(anything) })
const usersApi = defineApi({ users: { contract: usersContract, path: '/api/users', scopes: [] } })
const rootScope = defineScope()({})
const userScope = defineScope<ContractPrefix<'/api/users/:user', [typeof rootScope]>>()({})
const postsContract = defineContract()({ show: endpoint.get('/:post').response(anything) })
const postsApi = defineApi({
  'users.posts': {
    contract: postsContract,
    path: '/api/users/:user/posts',
    scopes: [{ scope: rootScope, dir: '' }, { scope: userScope, dir: 'users/[user]' }],
  },
})

class ShowController extends Controller {
  show(ctx: { params: Record<string, unknown> }) {
    return { own: (ctx.params.post ?? ctx.params.user as any)?.own ?? null }
  }
}

const boot = (routes: ReturnType<typeof Route.api>, models: Record<string, unknown>) => {
  const container = new Container({ deps: depsRegistry })
  const app = new Hono()
  container.instance(HTTP_APP, app)
  Facade.setFacadeApplication(container)
  new RequestKernel(container).boot()
  new ResponseKernel(container).boot()
  container.make(ModelBindingRegistry).routeModels = models
  routes.mount(app)
  return app
}

type ModelClassValue = typeof Model

/** The four ways a `Route.api` route binds a model with the default lookup, and the URL that reaches it. */
const ways: [string, (model: ModelClassValue) => { app: Hono; url: (key: string) => string }][] = [
  ['r.bind', (model) => ({
    app: boot(Route.api(usersApi, (r: any) => [r.bind({ user: model }).contract(usersContract, ShowController)]), {}),
    url: (key) => `/api/users/${key}`,
  })],
  ['implicit binding', (model) => ({
    app: boot(Route.api(usersApi, (r: any) => [r.contract(usersContract, ShowController)]), { user: model }),
    url: (key) => `/api/users/${key}`,
  })],
  ['a scoped r.bind', (model) => ({
    app: boot(Route.api(postsApi, (r: any) => [r.bind({ user: Owner, post: model }).scopeBindings().contract(postsContract, ShowController)]), {}),
    url: (key) => `/api/users/7/posts/${key}`,
  })],
  ['a scoped implicit binding', (model) => ({
    app: boot(Route.api(postsApi, (r: any) => [r.scopeBindings().contract(postsContract, ShowController)]), { user: Owner, post: model }),
    url: (key) => `/api/users/7/posts/${key}`,
  })],
]

/** The lookups of the bound model itself: a scoped route looks its parent up first. */
const lookupsOf = (model: ModelClassValue) => {
  const table = model.getRepository().metadata.tableName
  return queries.filter((query) => query.sql.includes(`FROM \`${table}\``))
}

describe.each(ways)('the default route key lookup on %s', (_name, mount) => {
  it.each<[string, ModelClassValue, RegExp]>([
    ['a key inside an embed beside a plain column of the same name', BesideId, /BesideId primaryKey "id" is ambiguous/],
    ['a primaryKey override naming one part of a composite key', OverridePart, /OverridePart has a composite primary key/],
  ])('refuses %s before any query', async (_case, model, message) => {
    const { app, url } = mount(model)
    const res = await app.request(url('7'))
    expect(res.status).toBe(500)
    expect(await res.text()).not.toMatch(/primary|BesideId|OverridePart/)
    expect(lookupsOf(model)).toEqual([])
    expect(logged.map(String).join('\n')).toMatch(message)
  })

  it.each<[string, ModelClassValue, string, string]>([
    ['one primary column', Single, '`id`', 'Single'],
    ['a primary column that is also a declared join column', JoinKey, '`userId`', 'JoinKey'],
    ['a primaryKey override naming the one primary column', NamedKey, '`code`', 'NamedKey'],
    ['a primaryKey override naming the path of an embedded key', PathOverride, '`tenantId`', 'PathOverride'],
    ['a key inside an embed with no plain column of its name', EmbeddedOnly, '`tenantId`', 'EmbeddedOnly'],
    ['a primary column declared on a parent class', Inherited, '`id`', 'Inherited'],
  ])('looks up %s', async (_case, model, column, alias) => {
    const { app, url } = mount(model)
    const res = await app.request(url('7'))
    expect(res.status).toBe(200)
    const [query] = lookupsOf(model)
    expect(query?.sql).toContain(`\`${alias}\`.${column} = ?`)
    expect(query?.parameters).toContain(7)
  })

  it('keeps a miss a 404', async () => {
    found = false
    const { app, url } = mount(Single)
    expect((await app.request(url('7'))).status).toBe(404)
  })
})

// Unscoped only: these models have no relation to the parent
describe.each(ways.slice(0, 2))('the default route key lookup on %s (other metadata)', (_name, mount) => {
  it.each<[string, ModelClassValue, string]>([
    ['a single-table-inheritance child', Dog, 'animal'],
    ['an EntitySchema model', Schemed, 'schemed'],
  ])('looks up %s', async (_case, model) => {
    const { app, url } = mount(model)
    expect((await app.request(url('7'))).status).toBe(200)
    expect(lookupsOf(model)[0]?.parameters).toContain(7)
  })
})

describe('a route key the developer chose', () => {
  it('keeps a routeKeyName naming one part of a composite key on an implicit binding', async () => {
    const app = boot(Route.api(usersApi, (r: any) => [r.contract(usersContract, ShowController)]), { user: PartName })
    expect((await app.request('/api/users/7')).status).toBe(200)
    expect(lookupsOf(PartName)[0]?.sql).toContain('`PartName`.`id` = ?')
  })

  it('keeps an own findByRouteKey on an implicit binding', async () => {
    const app = boot(Route.api(usersApi, (r: any) => [r.contract(usersContract, ShowController)]), { user: OwnLookup })
    const res = await app.request('/api/users/7')
    expect(await res.json()).toEqual({ own: '7' })
    expect(queries).toEqual([])
  })
})

describe('r.bind on a composite model', () => {
  const flat = (model: ModelClassValue) => () => Route.api(usersApi, (r: any) => [r.bind({ user: model }).contract(usersContract, ShowController)])
  const scoped = (model: ModelClassValue) => () => Route.api(postsApi, (r: any) => [r.bind({ user: Owner, post: model }).scopeBindings().contract(postsContract, ShowController)])

  it.each<[string, (model: ModelClassValue) => () => ReturnType<typeof Route.api>, string]>([
    ['a route', flat, '/api/users/7'],
    ['a scoped route', scoped, '/api/users/7/posts/7'],
  ])('mounts with a routeKeyName and binds through that property on %s', async (_case, routes, url) => {
    const app = boot(routes(PartName)(), {})
    expect((await app.request(url)).status).toBe(200)
    expect(lookupsOf(PartName)[0]?.sql).toContain('`PartName`.`id` = ?')
  })

  it('is refused at mount without a routeKeyName', () => {
    expect(flat(Composite)).toThrow(/Composite has a composite primary key/)
    expect(scoped(Composite)).toThrow(/Composite has a composite primary key/)
  })

  it('is refused at mount with an own findByRouteKey and no routeKeyName', () => {
    expect(flat(OwnLookup)).toThrow(/OwnLookup has a composite primary key/)
  })

  it.each([5, null, {}, { length: 1e9 }, NaN, Infinity, Symbol('name')])('does not skip the check for non-string routeKeyName %#', (name) => {
    class Named extends Composite {}
    Object.defineProperty(Named, 'routeKeyName', { value: name })
    Object.defineProperty(Named, 'primaryKey', { get: () => { throw new Error('primaryKey was read') } })
    expect(flat(Named)).toThrow('primaryKey was read')
  })

  it.each(['', 'missing', '__proto__', 'constructor', 'x'.repeat(10_000), '\uD800\u0000'])('answers 500 before any query for routeKeyName %# naming no column', async (name) => {
    Renamed.routeKeyName = name
    const app = boot(flat(Renamed)(), {})
    expect((await app.request('/api/users/7')).status).toBe(500)
    expect(queries).toEqual([])
  })
})
