// A token guard needs a user model with one top-level primary column. Real TypeORM metadata and a fake query runner
// show that a refused model is neither signed for, stored nor queried.
import 'reflect-metadata'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import jsonwebtoken from 'jsonwebtoken'
import { DataSource, EntitySchema, type EntityMetadata } from 'typeorm'
import { Model } from '@laratype/database'
import { Container, depsRegistry, Facade } from '@laratype/core'
import {
  bootProviders, ContextApi, Hasher, HTTP_APP, InternalException, ModelBindingRegistry, setAppManifest,
} from '@laratype/support'
import { Controller, RequestKernel, ResponseKernel } from '@laratype/http'
import { AuthGuard, PassportServiceProvider, TokenGuard } from '../src'
import JWTVerification from '../src/verifications/jwt'
import { SHA256_SECRET } from './fixtures/login'

const KEY = 'token-primary-key-key'

class TwoNumberKey extends Model {}
class MixedKey extends Model {}
class EmbedPartKey extends Model {}
class SingleEmbedKey extends Model {}
class ShadowEmbedKey extends Model {}
class SingleKeyBase extends Model {}
class CompositeSubclass extends SingleKeyBase {}
class OverrideKey extends Model {
  static override get primaryKey(): string {
    return 'id'
  }
}
class NoKey {
  static getRepository = () => ({ metadata: { primaryColumns: [] } })
}
class KeyToken extends Model {}

const region = new EntitySchema({ name: 'RegionEmbed', columns: { region: { type: String, primary: true } } })
const shadow = new EntitySchema({ name: 'ShadowEmbed', columns: { id: { type: Number, primary: true } } })

const two = (name: string, target: any, columns: Record<string, any>, embeddeds?: Record<string, any>) =>
  new EntitySchema({ name, tableName: name.toLowerCase(), target, columns, embeddeds })

const schemas = [
  region,
  shadow,
  two('TwoNumberKey', TwoNumberKey, { id: { type: Number, primary: true }, other: { type: Number, primary: true } }),
  two('MixedKey', MixedKey, { tenant: { type: String, primary: true }, id: { type: Number, primary: true } }),
  two('EmbedPartKey', EmbedPartKey, { id: { type: Number, primary: true } }, { data: { schema: region, prefix: 'data_' } }),
  two('SingleEmbedKey', SingleEmbedKey, { name: { type: String } }, { data: { schema: region, prefix: 'data_' } }),
  two('ShadowEmbedKey', ShadowEmbedKey, { id: { type: Number } }, { data: { schema: shadow, prefix: 'data_' } }),
  two('SingleKeyBase', SingleKeyBase, { id: { type: Number, primary: true } }),
  two('CompositeSubclass', CompositeSubclass, { id: { type: Number, primary: true }, tenant: { type: Number, primary: true } }),
  two('OverrideKey', OverrideKey, {
    id: { type: Number, primary: true },
    tenant: { type: Number, primary: true },
    email: { type: String },
    password: { type: String, select: false },
  }),
  new EntitySchema({
    name: 'KeyToken',
    tableName: 'key_token',
    target: KeyToken,
    columns: {
      id: { type: Number, primary: true, generated: true },
      token: { type: String },
      name: { type: String },
      abilities: { type: String },
      verification_type: { type: String },
      tokenable_type: { type: String },
      tokenable_id: { type: Number },
      expires_at: { type: Date },
      last_used_at: { type: Date, nullable: true },
    },
  }),
]

const entities = [
  TwoNumberKey, MixedKey, EmbedPartKey, SingleEmbedKey, ShadowEmbedKey, SingleKeyBase, CompositeSubclass, OverrideKey,
  KeyToken,
]

interface QueryRecord { sql: string, parameters: unknown[] }
const queries: QueryRecord[] = []
let rowsFor: (sql: string) => Array<Record<string, unknown>> = () => []
let dataSource: DataSource

const runner = {
  isTransactionActive: false,
  broadcaster: { broadcast: async () => {} },
  release: async () => {},
  query: async (sql: string, parameters: unknown[] = [], useStructuredResult = false) => {
    queries.push({ sql, parameters })
    const records = rowsFor(sql)
    return useStructuredResult ? { records, raw: records, affected: 1 } : records
  },
}

const message = (name: string) =>
  `[@laratype/auth] Model ${name} has a composite or embedded primary key; a token guard needs a model with one top-level primary column.`

/** The refused model kinds: the provider is the model itself, except for the subclass under a single-key provider. */
const refused = [
  ['two number columns', TwoNumberKey, { id: 1, other: 2 }],
  ['a string and a number column', MixedKey, { tenant: 'a', id: 1 }],
  ['one key part inside an embed', EmbedPartKey, { id: 1, data: { region: 'eu' } }],
  ['a single key inside an embed', SingleEmbedKey, { data: { region: 'eu' } }],
  ['a single embed key beside a column of the same name', ShadowEmbedKey, { id: 1, data: { id: 2 } }],
  ['an override of primaryKey', OverrideKey, { id: 1, tenant: 2 }],
] as const

const models = () => Object.fromEntries(entities.map((entity) => [entity.name, entity]))

const guardFor = (provider: unknown, tokenModel?: unknown) =>
  new TokenGuard('api', { provider, verification: 'jwt' } as any, tokenModel as any)

const sign = (claims: Record<string, unknown>, options?: jsonwebtoken.SignOptions) =>
  jsonwebtoken.sign(claims, KEY, options)

const validToken = (type: string) => sign({ guard: 'api', payload: { id: 1, type } })

/** The stored record of `token`, as the token lookup reads it. */
const serveRecord = (token: string, type: string) => {
  const metadata = dataSource.getMetadata('KeyToken')
  const record = {
    id: 1, token, name: 'n', abilities: '*', verification_type: 'jwt', tokenable_type: type, tokenable_id: 1,
    expires_at: new Date(Date.now() + 60_000), last_used_at: null,
  }
  const raw = Object.fromEntries(Object.entries(record).map(([name, value]) =>
    [`KeyToken_${metadata.findColumnWithPropertyName(name)!.databaseName}`, value]))
  rowsFor = (sql) => (sql.includes('FROM `key_token`') ? [raw] : [])
}

const writes = () => queries.filter((query) => /^\s*(UPDATE|INSERT|DELETE)\b/i.test(query.sql))

const options = { name: 'Default Token', abilities: '*' }

beforeAll(async () => {
  dataSource = new DataSource({ type: 'mysql', host: 'localhost', username: 'bench', database: 'bench', entities: schemas })
  await (dataSource as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas()
  ;(dataSource as unknown as { createQueryRunner: () => unknown }).createQueryRunner = () => runner
  for (const entity of entities) (entity as unknown as { dataSource: DataSource }).dataSource = dataSource
})

beforeEach(() => {
  globalThis.__laratype_config = { key: KEY }
  queries.length = 0
  rowsFor = () => []
  const container = new Container({ deps: depsRegistry })
  container.instance(Hasher, new Hasher())
  const registry = new ModelBindingRegistry()
  registry.models = models() as any
  container.instance(ModelBindingRegistry, registry)
  Facade.setFacadeApplication(container)
})

afterEach(() => {
  vi.restoreAllMocks()
  Facade.setFacadeApplication(undefined)
})

afterAll(() => {
  delete (globalThis as any).__laratype_manifest
  delete (globalThis as any).__laratype_config
  delete (globalThis as any).__laratype_configs
})

const expectRefusal = async (promise: Promise<unknown>, name: string) => {
  await expect(promise).rejects.toBeInstanceOf(InternalException)
  await expect(promise).rejects.toHaveProperty('message', message(name))
}

describe('TokenGuard with a composite or embedded primary key', () => {
  it('reads the key shapes these tests rely on from TypeORM metadata', () => {
    const columns = (metadata: EntityMetadata) => metadata.primaryColumns.map((column) => column.propertyPath)
    expect(columns(dataSource.getMetadata('SingleEmbedKey'))).toEqual(['data.region'])
    expect(columns(dataSource.getMetadata('ShadowEmbedKey'))).toEqual(['data.id'])
    expect(columns(dataSource.getMetadata('EmbedPartKey'))).toEqual(['id', 'data.region'])
  })

  describe.each(refused)('%s', (_kind, Provider, key) => {
    it('is not signed for or stored, with or without a token model', async () => {
      const signing = vi.spyOn(JWTVerification, 'sign')
      for (const tokenModel of [undefined, KeyToken]) {
        const user = Object.assign(new (Provider as any)(), key)
        await expectRefusal(guardFor(Provider, tokenModel).issueToken(user, options), Provider.name)
      }
      expect(signing).not.toHaveBeenCalled()
      expect(queries).toEqual([])
    })

    it('rejects a signed token without a token record, before any query', async () => {
      await expectRefusal(guardFor(Provider).verify(validToken(Provider.name)), Provider.name)
      expect(queries).toEqual([])
    })

    it('rejects a stored token before the user query and without a write', async () => {
      const token = validToken(Provider.name)
      serveRecord(token, Provider.name)
      await expectRefusal(guardFor(Provider, KeyToken).verify(token), Provider.name)
      // The token record lookups of the two rejection assertions, and nothing else
      expect(queries.length).toBeGreaterThan(0)
      expect(queries.every((query) => query.sql.includes('FROM `key_token`'))).toBe(true)
      expect(writes()).toEqual([])
    })

    it('answers false for an expired, other-guard or other-model token', async () => {
      const expired = sign({ guard: 'api', payload: { id: 1, type: Provider.name } }, { expiresIn: -10 })
      const otherGuard = sign({ guard: 'admin', payload: { id: 1, type: Provider.name } })
      const otherModel = sign({ guard: 'api', payload: { id: 1, type: 'Other' } })
      for (const token of [expired, otherGuard, otherModel]) {
        await expect(guardFor(Provider).verify(token)).resolves.toBe(false)
        serveRecord(token, Provider.name)
        await expect(guardFor(Provider, KeyToken).verify(token)).resolves.toBe(false)
      }
      // A record that expired is not found at all
      rowsFor = () => []
      await expect(guardFor(Provider, KeyToken).verify(validToken(Provider.name))).resolves.toBe(false)
      expect(writes()).toEqual([])
    })
  })

  describe('a subclass with a composite key under a provider with a single key', () => {
    it('is not signed for or stored', async () => {
      const signing = vi.spyOn(JWTVerification, 'sign')
      const user = Object.assign(new CompositeSubclass(), { id: 1, tenant: 2 })
      await expectRefusal(guardFor(SingleKeyBase, KeyToken).issueToken(user, options), 'CompositeSubclass')
      expect(signing).not.toHaveBeenCalled()
      expect(queries).toEqual([])
    })

    it('rejects its stored token before the user query and without a write', async () => {
      const token = validToken('CompositeSubclass')
      serveRecord(token, 'CompositeSubclass')
      await expectRefusal(guardFor(SingleKeyBase, KeyToken).verify(token), 'CompositeSubclass')
      expect(queries.every((query) => query.sql.includes('FROM `key_token`'))).toBe(true)
      expect(writes()).toEqual([])
    })
  })

  it('answers false for a value that is no token, without a query', async () => {
    const values = [
      undefined, null, 1, NaN, Infinity, {}, { length: 1e9 }, JSON.parse('{"__proto__": {"a": 1}}'),
      '', '__proto__', 'x'.repeat(100_000), '\uD800', '\u0000',
    ]
    for (const value of values) {
      await expect(guardFor(TwoNumberKey).verify(value as any)).resolves.toBe(false)
    }
    expect(queries).toEqual([])
  })

  it('keeps the no-primary-key error for a model without a primary column', async () => {
    const promise = guardFor(NoKey).verify(validToken('NoKey'))
    await expect(promise).rejects.toHaveProperty('message', '[@laratype/auth] Model NoKey does not have a primary key defined.')
  })

  it('leaves attempt() and the rehash of a composite-key model by its whole key', async () => {
    const columns = dataSource.getMetadata('OverrideKey')
    const raw = Object.fromEntries(Object.entries({ id: 1, tenant: 2, email: 'ada@example.com', password: SHA256_SECRET })
      .map(([name, value]) => [`user_${columns.findColumnWithPropertyName(name)!.databaseName}`, value]))
    rowsFor = (sql) => (/^\s*SELECT/i.test(sql) ? [raw] : [])

    const user = await guardFor(OverrideKey).attempt({ email: 'ada@example.com', password: 'secret' })

    expect(user).toMatchObject({ id: 1, tenant: 2 })
    const [update] = writes()
    expect(update!.sql).toMatch(/^UPDATE `overridekey` SET `password` = \?/)
    expect(update!.sql).toContain('`id` = ?')
    expect(update!.sql).toContain('`tenant` = ?')
  })

  describe('over HTTP', () => {
    class MeController extends Controller {
      me() {
        return { user: ContextApi.getUser() }
      }
    }

    const boot = async () => {
      const entry = (name: string, value: unknown) => ({ name, path: `app/${name}.ts`, load: async () => ({ default: value }) })
      setAppManifest({
        configs: [entry('auth', { default: { guard: 'api' }, guards: { api: { provider: TwoNumberKey, verification: 'jwt' } } })],
        models: [], routes: [], commands: [], migrations: [], seeders: [], factories: [], modules: [], lang: [],
      })
      const container = new Container({ deps: depsRegistry })
      const app = new Hono()
      container.instance(HTTP_APP, app)
      const registry = new ModelBindingRegistry()
      registry.models = models() as any
      container.instance(ModelBindingRegistry, registry)
      await bootProviders(container, [RequestKernel, PassportServiceProvider, ResponseKernel])
      app.get('/me', RequestKernel.handle({ method: 'get', path: '/me', controller: [MeController, 'me'], middleware: [AuthGuard] }))
      return app
    }

    it.each(['production', 'development'])('answers the generic 500 in %s', async (mode) => {
      vi.stubEnv('NODE_ENV', mode)
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
      const app = await boot()

      const response = await app.request('/me', { headers: { Authorization: `Bearer ${validToken('TwoNumberKey')}` } })

      vi.unstubAllEnvs()
      expect(response.status).toBe(500)
      const body = await response.text()
      expect(JSON.parse(body)).toEqual({ message: 'Server Error' })
      expect(body).not.toContain('TwoNumberKey')
      expect(body).not.toContain('primary key')
      expect(errors).toHaveBeenCalledWith(expect.objectContaining({ message: message('TwoNumberKey') }))
    })
  })
})
