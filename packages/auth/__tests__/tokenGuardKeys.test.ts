// A10 #464: TokenGuard.verify() uses findOneBy over real TypeORM metadata and a fake query runner, so each key type,
// refusal and error runs through the guarded lookup with its actual SQL and query count.
import 'reflect-metadata'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import jsonwebtoken from 'jsonwebtoken'
import { BaseEntity, DataSource, EntitySchema, type EntityMetadata } from 'typeorm'
import { Model } from '@laratype/database'
import { Container, depsRegistry, Facade } from '@laratype/core'
import { ModelBindingRegistry } from '@laratype/support'
import { TokenGuard } from '../src'

const KEY = 'a10-token-guard-key'

const keyTransformer = {
  to: (value: unknown) => String(value),
  from: (value: unknown) => String(value),
}

const codedTransformerError = Object.assign(new Error('key transformer failed'), { code: 'COLUMN_VALUE_TYPE' })
const codedKeyTransformer = {
  to: (_value: unknown) => {
    throw codedTransformerError
  },
  from: (value: unknown) => String(value),
}

class PlainUser extends BaseEntity {
  declare id: number
  declare name: string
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

class BooleanUser extends Model {
  declare id: boolean
  declare name: string
}

class CodedUser extends Model {
  declare id: string
  declare name: string
}

class CustomLookupUser {
  declare id: number
  declare name: string
  static getRepository = () => ({ metadata: { primaryColumns: [{ propertyName: 'id' }] } })
  static findOneBy = vi.fn(async (where: { id?: unknown }) =>
    where.id === 7 ? Object.assign(new CustomLookupUser(), { id: 7, name: 'Grace' }) : null)
}

const schemas = [
  new EntitySchema({
    name: 'PlainUser',
    tableName: 'plain_user',
    target: PlainUser,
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
  new EntitySchema({
    name: 'BooleanUser',
    tableName: 'boolean_user',
    target: BooleanUser,
    columns: { id: { type: Boolean, primary: true }, name: { type: String } },
  }),
  new EntitySchema({
    name: 'CodedUser',
    tableName: 'coded_user',
    target: CodedUser,
    columns: {
      id: { type: String, primary: true, transformer: codedKeyTransformer },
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

const signToken = (id: unknown, type: string, present = true) =>
  jsonwebtoken.sign({ guard: 'api', payload: present ? { id, type } : { type } }, KEY)

const guardFor = (provider: unknown, tokenModel?: unknown) =>
  new TokenGuard('api', { provider, verification: 'jwt' } as any, tokenModel as any)

const tokenRecord = (type: string, id: unknown) => {
  const record: any = {
    token: 'stored.token',
    expires_at: new Date(Date.now() + 60_000),
    verification_type: 'jwt',
    tokenable_type: type,
    tokenable_id: id,
    save: vi.fn(),
  }
  const tokenModel = {
    createQueryBuilder: () => {
      const query = { where: () => query, getOne: async () => record }
      return query
    },
  }
  return { record, tokenModel }
}

const verifyAs = async (Provider: any, id: unknown, viaRecord: boolean) => {
  if (!viaRecord) {
    const result = await guardFor(Provider).verify(signToken(id, Provider.name))
    return { result, record: undefined as any }
  }
  const { record, tokenModel } = tokenRecord(Provider.name, id)
  const result = await guardFor(Provider, tokenModel).verify(signToken(id, Provider.name))
  return { result, record }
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
  for (const Provider of [PlainUser, CompositeUser, OverrideUser, IntUser, StringUser, TransformerUser, BooleanUser, CodedUser]) {
    ;(Provider as unknown as { dataSource: DataSource }).dataSource = dataSource
  }
})

beforeEach(() => {
  globalThis.__laratype_config = { key: KEY }
  queries.length = 0
  rowsFor = () => []
  queryFailure = undefined
  CustomLookupUser.findOneBy.mockClear()
  const container = new Container({ deps: depsRegistry })
  const registry = new ModelBindingRegistry()
  registry.models = { PlainUser, CompositeUser, OverrideUser, IntUser, StringUser, TransformerUser, BooleanUser, CodedUser, CustomLookupUser }
  container.instance(ModelBindingRegistry, registry)
  Facade.setFacadeApplication(container)
})

afterEach(() => {
  Facade.setFacadeApplication(undefined)
})

afterAll(() => {
  delete (globalThis as { __laratype_config?: unknown }).__laratype_config
})

describe('TokenGuard.verify() lookups over real TypeORM metadata (A10)', () => {
  it('keeps a plain BaseEntity lookup with an empty table and several rows on both paths', async () => {
    for (const viaRecord of [false, true]) {
      queries.length = 0
      serveRows(PlainUser, [])
      const empty = await verifyAs(PlainUser, 7, viaRecord)
      expect(empty.result).toBe(false)
      if (empty.record) expect(empty.record.save).not.toHaveBeenCalled()
      expect(queries).toHaveLength(1)
      expect(queries[0]!.sql).toContain('FROM `plain_user` `PlainUser`')
      expect(queries[0]!.sql).toMatch(/`PlainUser`\.`id` = \?/)
      expect(queries[0]!.parameters).toEqual([7])

      queries.length = 0
      serveRows(PlainUser, [
        { id: 1, name: 'Ada' },
        { id: 7, name: 'Grace' },
        { id: 8, name: 'Lin' },
      ])
      const found = await verifyAs(PlainUser, 7, viaRecord)
      expect(found.result).toMatchObject({ id: 7, name: 'Grace' })
      if (found.record) expect(found.record.save).toHaveBeenCalledOnce()
      expect(queries).toHaveLength(1)
      expect(queries[0]!.parameters).toEqual([7])
    }
  })

  it('keeps a composite-key Model lookup on its first primary column and ignores an override of primaryKey', async () => {
    for (const viaRecord of [false, true]) {
      queries.length = 0
      serveRows(CompositeUser, [
        { id: 1, tenantId: 't1', name: 'Ada' },
        { id: 7, tenantId: 't2', name: 'Grace' },
      ])
      const found = await verifyAs(CompositeUser, 7, viaRecord)
      expect(found.result).toMatchObject({ id: 7, tenantId: 't2', name: 'Grace' })
      expect(queries).toHaveLength(1)
      expect(queries[0]!.sql).toContain('FROM `composite_user` `CompositeUser`')
      expect(queries[0]!.sql).toMatch(/`CompositeUser`\.`id` = \?/)
      expect(queries[0]!.parameters).toEqual([7])
    }

    for (const viaRecord of [false, true]) {
      queries.length = 0
      serveRows(OverrideUser, [{ id: 7, slug: 'ada', name: 'Wrong' }])
      const refused = await verifyAs(OverrideUser, 'ada', viaRecord)
      expect(refused.result).toBe(false)
      if (refused.record) expect(refused.record.save).not.toHaveBeenCalled()
      expect(queries).toEqual([])
    }
  })

  it('looks up a model that overrides primaryKey by its metadata key, never the string form on another row', async () => {
    const metadata = dataSource.getMetadata(OverrideUser.name)
    const raw = rawRows(metadata, [
      { id: 7, slug: 'ada', name: 'Grace' },
      { id: 8, slug: '7', name: 'Other' },
    ])
    const idKey = `${metadata.name}_${metadata.findColumnWithPropertyName('id')!.databaseName}`
    const slugKey = `${metadata.name}_${metadata.findColumnWithPropertyName('slug')!.databaseName}`
    const serve = (rows: Array<Record<string, unknown>>) => {
      rowsFor = (sql, parameters) => {
        const parameter = parameters[0]
        return /`OverrideUser`\.`id` = \?/.test(sql)
          ? rows.filter((row) => String(row[idKey]) === String(parameter))
          : rows.filter((row) => String(row[slugKey]) === String(parameter))
      }
    }
    for (const viaRecord of [false, true]) {
      queries.length = 0
      serve(raw)
      const found = await verifyAs(OverrideUser, 7, viaRecord)
      expect(found.result).toMatchObject({ id: 7, slug: 'ada', name: 'Grace' })
      expect(found.result).not.toMatchObject({ id: 8, slug: '7', name: 'Other' })
      if (found.record) expect(found.record.save).toHaveBeenCalledOnce()
      expectOneQuery(OverrideUser, /`OverrideUser`\.`id` = \?/, [7])
      expect(queries[0]!.sql).not.toContain('`slug` = ?')

      // Only the row whose overridden key is "7" exists: the numeric id must not match it
      queries.length = 0
      serve(raw.filter((row) => String(row[idKey]) !== '7'))
      const missing = await verifyAs(OverrideUser, 7, viaRecord)
      expect(missing.result).toBe(false)
      if (missing.record) expect(missing.record.save).not.toHaveBeenCalled()
      expectOneQuery(OverrideUser, /`OverrideUser`\.`id` = \?/, [7])
    }
  })

  it('looks up int and string keys with the guarded findOneBy and retries a numeric id on a string key once', async () => {
    for (const viaRecord of [false, true]) {
      queries.length = 0
      serveRows(IntUser, [
        { id: 1, name: 'Ada' },
        { id: 7, name: 'Grace' },
        { id: 8, name: 'Lin' },
      ])
      const found = await verifyAs(IntUser, 7, viaRecord)
      expect(found.result).toMatchObject({ id: 7, name: 'Grace' })
      expectOneQuery(IntUser, /`IntUser`\.`id` = \?/, [7])

      queries.length = 0
      serveRows(StringUser, [
        { id: '1', name: 'Ada' },
        { id: '7', name: 'Grace' },
        { id: '8', name: 'Lin' },
      ])
      const byString = await verifyAs(StringUser, 7, viaRecord)
      expect(byString.result).toMatchObject({ id: '7', name: 'Grace' })
      expectOneQuery(StringUser, /`StringUser`\.`id` = \?/, ['7'])

      queries.length = 0
      serveRows(IntUser, [{ id: 1, name: 'Ada' }, { id: 7, name: 'Grace' }])
      const decimal = await verifyAs(IntUser, '7', viaRecord)
      expect(decimal.result).toMatchObject({ id: 7, name: 'Grace' })
      expectOneQuery(IntUser, /`IntUser`\.`id` = \?/, ['7'])
    }
  })

  it('does not retry after an empty result, including a transformer key with a deleted user', async () => {
    for (const viaRecord of [false, true]) {
      queries.length = 0
      serveRows(IntUser, [{ id: 1, name: 'Ada' }])
      const missing = await verifyAs(IntUser, 7, viaRecord)
      expect(missing.result).toBe(false)
      if (missing.record) expect(missing.record.save).not.toHaveBeenCalled()
      expect(queries).toHaveLength(1)
      expect(queries[0]!.parameters).toEqual([7])

      queries.length = 0
      serveRows(TransformerUser, [])
      const deleted = await verifyAs(TransformerUser, 7, viaRecord)
      expect(deleted.result).toBe(false)
      if (deleted.record) expect(deleted.record.save).not.toHaveBeenCalled()
      expectOneQuery(TransformerUser, /`TransformerUser`\.`id` = \?/, ['7'])
    }
  })

  it('denies an id that does not fit or has another type before any query, and denies a second refusal', async () => {
    for (const viaRecord of [false, true]) {
      for (const id of ['abc', true, { id: 7 }, null]) {
        queries.length = 0
        serveRows(IntUser, [{ id: 7, name: 'Grace' }])
        const { result, record } = await verifyAs(IntUser, id, viaRecord)
        expect(result, `${String(id)}`).toBe(false)
        if (record) expect(record.save).not.toHaveBeenCalled()
        expect(queries, `${String(id)}`).toEqual([])
      }
      queries.length = 0
      const absent = await guardFor(IntUser).verify(signToken(undefined, 'IntUser', false))
      expect(absent).toBe(false)
      expect(queries).toEqual([])

      queries.length = 0
      serveRows(BooleanUser, [{ id: '7', name: 'Wrong' }])
      const secondRefusal = await verifyAs(BooleanUser, 7, viaRecord)
      expect(secondRefusal.result).toBe(false)
      if (secondRefusal.record) expect(secondRefusal.record.save).not.toHaveBeenCalled()
      expect(queries).toEqual([])
    }
  })

  it('keeps a findOneBy override working on both paths', async () => {
    for (const viaRecord of [false, true]) {
      CustomLookupUser.findOneBy.mockClear()
      const found = await verifyAs(CustomLookupUser, 7, viaRecord)
      expect(found.result).toMatchObject({ id: 7, name: 'Grace' })
      expect(CustomLookupUser.findOneBy).toHaveBeenCalledWith({ id: 7 })
      expect(CustomLookupUser.findOneBy).toHaveBeenCalledTimes(1)
      if (found.record) expect(found.record.save).toHaveBeenCalledOnce()
    }
  })

  it('passes a column transformer error through unchanged whatever its code is', async () => {
    for (const viaRecord of [false, true]) {
      queries.length = 0
      const tokenRecordForTest = viaRecord ? tokenRecord(CodedUser.name, 7) : undefined
      const token = signToken(7, CodedUser.name)
      await expect(
        guardFor(CodedUser, tokenRecordForTest?.tokenModel).verify(token),
      ).rejects.toBe(codedTransformerError)
      expect((codedTransformerError as { code?: unknown }).code).toBe('COLUMN_VALUE_TYPE')
      if (tokenRecordForTest) expect(tokenRecordForTest.record.save).not.toHaveBeenCalled()
    }
  })

  it('rejects a database error on the first lookup and on the retry', async () => {
    for (const viaRecord of [false, true]) {
      queries.length = 0
      serveRows(IntUser, [{ id: 7, name: 'Grace' }])
      queryFailure = new Error('database down')
      const firstRecord = viaRecord ? tokenRecord(IntUser.name, 7) : undefined
      await expect(
        guardFor(IntUser, firstRecord?.tokenModel).verify(signToken(7, IntUser.name)),
      ).rejects.toThrow('database down')
      if (firstRecord) expect(firstRecord.record.save).not.toHaveBeenCalled()
      expect(queries).toHaveLength(1)
      expect(queries[0]!.parameters).toEqual([7])

      queries.length = 0
      serveRows(StringUser, [{ id: '7', name: 'Grace' }])
      queryFailure = new Error('database down on retry')
      const retriedRecord = viaRecord ? tokenRecord(StringUser.name, 7) : undefined
      await expect(
        guardFor(StringUser, retriedRecord?.tokenModel).verify(signToken(7, StringUser.name)),
      ).rejects.toThrow('database down on retry')
      if (retriedRecord) expect(retriedRecord.record.save).not.toHaveBeenCalled()
      expect(queries).toHaveLength(1)
      expect(queries[0]!.parameters).toEqual(['7'])
    }
  })
})
