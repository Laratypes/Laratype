// verify() updates only `last_used_at` of the record it used. Real SQL on an in-memory node:sqlite database; some
// cases change the record inside the user lookup, after the record lookup.
import 'reflect-metadata'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import jsonwebtoken from 'jsonwebtoken'
import { type BaseEntity, DataSource, EntitySchema, type Logger, type SelectQueryBuilder } from 'typeorm'
import { Model } from '@laratype/database'
import { Container, depsRegistry, Facade } from '@laratype/core'
import { InternalException, ModelBindingRegistry } from '@laratype/support'
import { TokenGuard } from '../src'
import { SqliteDatabase } from './fixtures/sqlite'

const KEY = 'token-last-used-at-key'

class User extends Model {
  declare id: number
}

/** The columns of the token entity schemas below, as the repository writes of the cases name them. */
class TokenRecord extends Model {
  declare id: number
  declare shard: number
  declare token: string
  declare expires_at: Date
  declare verification_type: string
  declare tokenable_type: string
  declare tokenable_id: number
  declare revoked: number
  declare last_used_at: Date | null
  declare updated_at: Date
}

// TypeScript accepts an override of createQueryBuilder() only when it is generic and has no `this` parameter, so the
// overrides below restate the builder's entity type
/** A token model whose own scope leaves revoked records out. */
class Token extends TokenRecord {
  static override createQueryBuilder<T extends BaseEntity>(alias?: string) {
    return super.createQueryBuilder(alias).where(`${alias}.revoked = 0`) as unknown as SelectQueryBuilder<T>
  }
}

class CompositeToken extends TokenRecord {}

/** A token model whose query does not select its primary key. */
class UnkeyedToken extends TokenRecord {
  static override createQueryBuilder<T extends BaseEntity>(alias?: string) {
    return super.createQueryBuilder(alias).select([`${alias}.token`, `${alias}.verification_type`,
      `${alias}.tokenable_type`, `${alias}.tokenable_id`]) as unknown as SelectQueryBuilder<T>
  }
}

/** A composite token model whose query selects one part of its key. */
class HalfKeyedToken extends TokenRecord {
  static override createQueryBuilder<T extends BaseEntity>(alias?: string) {
    return super.createQueryBuilder(alias).select([`${alias}.shard`, `${alias}.token`, `${alias}.verification_type`,
      `${alias}.tokenable_type`, `${alias}.tokenable_id`]) as unknown as SelectQueryBuilder<T>
  }
}

class UnstampedToken extends TokenRecord {}
class FrozenStampToken extends TokenRecord {}
class EmbeddedStampToken extends TokenRecord {}

/** The two models above, read without their primary key. */
class UnkeyedFrozenStampToken extends TokenRecord {
  static override createQueryBuilder<T extends BaseEntity>(alias?: string) {
    return UnkeyedToken.createQueryBuilder.call(this, alias) as SelectQueryBuilder<T>
  }
}
class UnkeyedEmbeddedStampToken extends TokenRecord {
  static override createQueryBuilder<T extends BaseEntity>(alias?: string) {
    return UnkeyedToken.createQueryBuilder.call(this, alias) as SelectQueryBuilder<T>
  }
}

const columns = {
  token: { type: String },
  expires_at: { type: Date },
  verification_type: { type: String },
  tokenable_type: { type: String },
  tokenable_id: { type: Number },
}

const stamped = {
  ...columns,
  revoked: { type: Number, default: 0 },
  last_used_at: { type: Date, nullable: true },
  updated_at: { type: Date, updateDate: true },
} as const

const id = { type: Number, primary: true } as const
const composite = { shard: { type: Number, primary: true }, id }

const frozen = { ...columns, last_used_at: { type: Date, nullable: true, update: false } } as const

const usage = new EntitySchema({ name: 'Usage', columns: { last_used_at: { type: Date, nullable: true } } })

const tokenModels = [
  Token, CompositeToken, UnkeyedToken, HalfKeyedToken, UnstampedToken,
  FrozenStampToken, EmbeddedStampToken, UnkeyedFrozenStampToken, UnkeyedEmbeddedStampToken,
]

const schema = (target: any, own: Record<string, any>, embeddeds?: Record<string, any>) =>
  new EntitySchema({ name: target.name, tableName: target.name, target, columns: own, embeddeds })

const embedded = { usage: { schema: usage, prefix: false } }

const queries: string[] = []
const logger: Logger = {
  logQuery: (query) => void queries.push(query),
  logQueryError: () => {},
  logQuerySlow: () => {},
  logSchemaBuild: () => {},
  logMigration: () => {},
  log: () => {},
}

let dataSource: DataSource

beforeAll(async () => {
  dataSource = new DataSource({
    type: 'better-sqlite3',
    database: ':memory:',
    driver: SqliteDatabase,
    logger,
    logging: true,
    synchronize: true,
    entities: [
      schema(User, { id }),
      schema(Token, { id, ...stamped }),
      schema(CompositeToken, { ...composite, ...stamped }),
      schema(UnkeyedToken, { id, ...stamped }),
      schema(HalfKeyedToken, { ...composite, ...stamped }),
      schema(UnstampedToken, { id, ...columns }),
      schema(FrozenStampToken, { id, ...frozen }),
      schema(UnkeyedFrozenStampToken, { id, ...frozen }),
      schema(EmbeddedStampToken, { id, ...columns }, embedded),
      schema(UnkeyedEmbeddedStampToken, { id, ...columns }, embedded),
    ],
  })
  await dataSource.initialize()
  for (const model of [User, ...tokenModels]) model.useDataSource(dataSource)
  await dataSource.getRepository(User).insert({ id: 7 })
})

beforeEach(() => {
  globalThis.__laratype_config = { key: KEY }
  const container = new Container({ deps: depsRegistry })
  const registry = new ModelBindingRegistry()
  registry.models = { User } as any
  container.instance(ModelBindingRegistry, registry)
  Facade.setFacadeApplication(container)
})

afterEach(async () => {
  vi.restoreAllMocks()
  Facade.setFacadeApplication(undefined)
  for (const model of tokenModels) await dataSource.getRepository(model).clear()
})

afterAll(async () => {
  delete (globalThis as { __laratype_config?: unknown }).__laratype_config
  await dataSource.destroy()
})

const sign = () => jsonwebtoken.sign({ guard: 'api', payload: { id: 7, type: 'User' } }, KEY)

const guardFor = (tokenModel: unknown) =>
  new TokenGuard('api', { provider: User, verification: 'jwt' } as any, tokenModel as any)

const lastYear = new Date('2025-01-01T00:00:00.000Z')

const record = (token: string, key: Record<string, number>, stamp = true) => ({
  ...key,
  token,
  expires_at: new Date(Date.now() + 60_000),
  verification_type: 'jwt',
  tokenable_type: 'User',
  tokenable_id: 7,
  ...(stamp ? { last_used_at: lastYear } : {}),
})

const rows = (model: { name: string }) => dataSource.query(`SELECT * FROM "${model.name}" ORDER BY "id"`)

/** Runs `change` between the record lookup and the write. */
const during = (change: () => Promise<unknown>) => {
  const find = User.findOneBy
  vi.spyOn(User, 'findOneBy').mockImplementation(async function (this: typeof User, where: any) {
    await change()
    return find.call(this, where)
  } as any)
}

describe('the last_used_at write of TokenGuard.verify()', () => {
  it('writes last_used_at and the update date in one statement', async () => {
    const token = sign()
    await dataSource.getRepository(Token).insert(record(token, { id: 1 }))
    const [before] = await rows(Token)
    queries.length = 0

    expect(await guardFor(Token).verify(token)).toMatchObject({ id: 7 })

    const writes = queries.filter((query) => !query.startsWith('SELECT'))
    expect(writes).toHaveLength(1)
    expect(writes[0]).toMatch(/^UPDATE "Token" SET "last_used_at" = \?, "updated_at" = CURRENT_TIMESTAMP WHERE "id" = /)
    const [after] = await rows(Token)
    expect(after.last_used_at).not.toBe(before.last_used_at)
    expect({ ...after, last_used_at: 0, updated_at: 0 }).toEqual({ ...before, last_used_at: 0, updated_at: 0 })
  })

  it.each([
    ['an expiry shortened', () => dataSource.getRepository(Token).update({ id: 1 }, { expires_at: lastYear })],
    ['a revoked column set', () => dataSource.getRepository(Token).update({ id: 1 }, { revoked: 1 })],
    ['the record deleted', () => dataSource.getRepository(Token).delete({ id: 1 })],
  ])('updates no other column with %s after the lookup, and the next verify() answers false', async (_label, change) => {
    const token = sign()
    await dataSource.getRepository(Token).insert(record(token, { id: 1 }))
    let stored: any[] = []
    during(async () => {
      await change()
      stored = await rows(Token)
    })

    await guardFor(Token).verify(token)

    const after = await rows(Token)
    const own = (list: any[]) => list.map(({ last_used_at, updated_at, ...row }) => row)
    expect(own(after)).toEqual(own(stored))
    vi.restoreAllMocks()
    expect(await guardFor(Token).verify(token)).toBe(false)
  })

  it('addresses the record by every column of a composite primary key', async () => {
    const token = sign()
    await dataSource.getRepository(CompositeToken).insert([
      record(token, { shard: 1, id: 1 }),
      record('other', { shard: 2, id: 1 }),
      record('another', { shard: 1, id: 2 }),
    ])
    const before = await rows(CompositeToken)

    await guardFor(CompositeToken).verify(token)

    const after = await rows(CompositeToken)
    const changed = after.filter((row: any, index: number) => row.last_used_at !== before[index].last_used_at)
    expect(changed).toMatchObject([{ shard: 1, id: 1, token }])
  })

  it('writes a record whose key part is 0', async () => {
    const token = sign()
    await dataSource.getRepository(CompositeToken).insert(record(token, { shard: 0, id: 0 }))

    await guardFor(CompositeToken).verify(token)

    const [after] = await rows(CompositeToken)
    expect(after.last_used_at).not.toContain('2025-01-01')
  })

  it.each([
    ['no primary key', UnkeyedToken, [{ id: 1 }, { id: 2 }]],
    ['one part of its primary key', HalfKeyedToken, [{ shard: 1, id: 1 }, { shard: 1, id: 2 }]],
  ])('refuses a record read with %s before any write', async (_label, model, keys) => {
    const token = sign()
    const repository = dataSource.getRepository(model)
    await repository.insert(keys.map((key, index) => record(index === 0 ? token : 'other', key as any)))
    const before = await rows(model)
    queries.length = 0

    const verified = guardFor(model).verify(token)

    await expect(verified).rejects.toBeInstanceOf(InternalException)
    await expect(verified).rejects.toHaveProperty('message',
      `[@laratype/auth] Model ${model.name} read a token record without its primary key; a token model's query must select every primary column.`)
    expect(queries.filter((query) => !query.startsWith('SELECT'))).toEqual([])
    expect(await rows(model)).toEqual(before)
  })

  it.each([
    ['a last_used_at column that is not updatable', FrozenStampToken],
    ['last_used_at only inside an embed', EmbeddedStampToken],
    ['a column that is not updatable, read without the key', UnkeyedFrozenStampToken],
    ['an embedded column, read without the key', UnkeyedEmbeddedStampToken],
  ])('writes nothing for a token model with %s', async (_label, model) => {
    const token = sign()
    await dataSource.getRepository(model).insert(record(token, { id: 1 }, false))
    const before = await rows(model)
    queries.length = 0

    expect(await guardFor(model).verify(token)).toMatchObject({ id: 7 })

    expect(queries.filter((query) => !query.startsWith('SELECT'))).toEqual([])
    expect(await rows(model)).toEqual(before)
  })

  it('writes nothing for a token model without a last_used_at column', async () => {
    const token = sign()
    await dataSource.getRepository(UnstampedToken).insert(record(token, { id: 1 }, false))
    queries.length = 0

    expect(await guardFor(UnstampedToken).verify(token)).toMatchObject({ id: 7 })
    expect(queries.filter((query) => !query.startsWith('SELECT'))).toEqual([])
  })
})
