// The database column value rule for TokenGuard.attempt() lookups over real TypeORM metadata and a fake query runner:
// one row per column kind, asserting the result, the query count and the bound parameters.
import 'reflect-metadata'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { BaseEntity, Column, DataSource, Entity, EntitySchema, ManyToOne, PrimaryColumn, type EntityMetadata } from 'typeorm'
import { Container, depsRegistry, Facade } from '@laratype/core'
import { Model } from '@laratype/database'
import { Hasher } from '@laratype/support'
import { TokenGuard } from '../src'

const KEY = 'attempt-lookup-types-key'

let toCalls = 0
const lowerTransformer = {
  to: (value: unknown) => {
    toCalls += 1
    return String(value).toLowerCase()
  },
  from: (value: unknown) => String(value),
}
const brokenTransformer = {
  to: (value: unknown) => (value === 'bad' ? { not: 'scalar' } : String(value)),
  from: (value: unknown) => String(value),
}

class LookupUser extends Model {
  declare id: number
  declare email: string
  declare score: number
  declare active: boolean
  declare born: string
  declare role: string
  declare uid: string
  declare payload: string
  declare code: string
  declare broken: string
  declare password: string
}

class PlainAccount extends BaseEntity {
  declare id: number
  declare email: string
  declare active: boolean
  declare password: string
}

class Region {
  @Column({ type: 'int' })
  region!: number
}

@Entity('attempt_author')
class Author extends BaseEntity {
  @PrimaryColumn({ type: 'int' })
  id!: number
}

@Entity('attempt_embedded_account')
class EmbeddedAccount extends Model {
  @PrimaryColumn({ type: 'int' })
  id!: number

  @Column({ type: 'varchar' })
  email!: string

  @Column({ type: 'varchar', select: false })
  password!: string

  @Column(() => Region)
  data!: Region

  @ManyToOne(() => Author)
  author!: Author
}

const schemas = [
  new EntitySchema({
    name: 'LookupUser',
    tableName: 'lookup_user',
    target: LookupUser,
    columns: {
      id: { type: Number, primary: true },
      email: { type: String },
      score: { type: 'int' },
      active: { type: Boolean },
      born: { type: 'date' },
      role: { type: 'enum', enum: ['admin', 'user'] },
      uid: { type: 'uuid' },
      payload: { type: 'blob' },
      code: { type: String, transformer: lowerTransformer },
      broken: { type: String, transformer: brokenTransformer },
      password: { type: String, select: false },
    },
  }),
  new EntitySchema({
    name: 'PlainAccount',
    tableName: 'plain_account',
    target: PlainAccount,
    columns: {
      id: { type: Number, primary: true },
      email: { type: String },
      active: { type: Boolean },
      password: { type: String, select: false },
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
let passwordHash: string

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
      // TokenGuard.attempt() queries with the alias "user"
      if (column) raw[`user_${column.databaseName}`] = value
    }
    return raw
  })

const guardFor = (provider: unknown) =>
  new TokenGuard('web', { provider, verification: 'jwt' } as any)

const attemptAs = (provider: unknown, fields: Record<string, unknown>) =>
  guardFor(provider).attempt(fields)

const baseRow = () => ({
  id: 7,
  email: 'ada@example.com',
  score: 42,
  active: true,
  born: '1990-01-01',
  role: 'admin',
  uid: '123e4567-e89b-12d3-a456-426614174000',
  payload: Buffer.from('bytes'),
  code: 'mixed',
  broken: 'plain',
  password: passwordHash,
})

beforeAll(async () => {
  passwordHash = new Hasher().make('secret')
  dataSource = new DataSource({
    type: 'mysql',
    host: 'localhost',
    username: 'bench',
    database: 'bench',
    entities: [...schemas, EmbeddedAccount, Author],
    synchronize: false,
  })
  await (dataSource as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas()
  ;(dataSource as unknown as { createQueryRunner: () => unknown }).createQueryRunner = () => runner
  for (const Provider of [LookupUser, PlainAccount, EmbeddedAccount, Author]) {
    ;(Provider as unknown as { dataSource: DataSource }).dataSource = dataSource
  }
})

beforeEach(() => {
  globalThis.__laratype_config = { key: KEY }
  queries.length = 0
  rowsFor = () => []
  queryFailure = undefined
  toCalls = 0
  const container = new Container({ deps: depsRegistry })
  container.instance(Hasher, new Hasher())
  Facade.setFacadeApplication(container)
})

afterEach(() => {
  Facade.setFacadeApplication(undefined)
})

afterAll(() => {
  delete (globalThis as { __laratype_config?: unknown }).__laratype_config
})

describe('TokenGuard.attempt() lookup field types over real TypeORM metadata', () => {
  const kinds = [
    { kind: 'string', field: 'email', value: 'ada@example.com', bound: 'ada@example.com', expected: 'ada@example.com' },
    { kind: 'numeric', field: 'score', value: 42, bound: 42, expected: 42 },
    { kind: 'boolean', field: 'active', value: true, bound: true, expected: true },
    { kind: 'date', field: 'born', value: '1990-01-01', bound: '1990-01-01', expected: '1990-01-01' },
    { kind: 'enum', field: 'role', value: 'admin', bound: 'admin', expected: 'admin' },
    { kind: 'uuid', field: 'uid', value: '123e4567-e89b-12d3-a456-426614174000', bound: '123e4567-e89b-12d3-a456-426614174000', expected: '123e4567-e89b-12d3-a456-426614174000' },
    { kind: 'binary', field: 'payload', value: 'bytes', bound: 'bytes', expected: 'bytes' },
    { kind: 'transformer', field: 'code', value: 'MiXeD', bound: 'mixed', expected: 'mixed' },
  ] as const

  it.each(kinds)('accepts a $kind lookup value, binds it once and returns the row', async ({ kind, field, value, bound, expected }) => {
    const metadata = dataSource.getMetadata(LookupUser.name)
    const row = { ...baseRow(), [field]: kind === 'transformer' ? 'mixed' : baseRow()[field] }
    rowsFor = () => rawRows(metadata, [row])
    const user: any = await attemptAs(LookupUser, { [field]: value, password: 'secret' })
    expect(user).not.toBeNull()
    expect(user.id).toBe(7)
    if (kind === 'binary') {
      expect(Buffer.isBuffer(user.payload)).toBe(true)
      expect(user.payload.toString()).toBe(expected)
    } else {
      expect(user[field]).toBe(expected)
    }
    // The hidden password column is selected for the check and is not part of the lookup
    expect(Object.hasOwn(user, 'password')).toBe(false)
    expect(queries).toHaveLength(1)
    const query = queries[0]!
    expect(query.sql).toContain('FROM `lookup_user` `user`')
    expect(query.sql).toContain('`user`.`password`')
    expect(query.sql).toMatch(new RegExp(`WHERE \`user\`\.\`${field}\` = \\?`))
    expect(query.sql.slice(query.sql.indexOf(' WHERE '))).not.toContain('password')
    expect(query.parameters).toEqual([bound])
    // where() applies a column transformer's to() once and binds that result
    expect(toCalls).toBe(kind === 'transformer' ? 1 : 0)
  })

  it('keeps numbers and booleans valid on columns of their type', async () => {
    const metadata = dataSource.getMetadata(LookupUser.name)
    rowsFor = () => rawRows(metadata, [baseRow()])
    const user: any = await attemptAs(LookupUser, { email: 'ada@example.com', active: true, password: 'secret' })
    expect(user).toMatchObject({ id: 7, email: 'ada@example.com', active: true })
    expect(queries).toHaveLength(1)
    expect(queries[0]!.parameters).toEqual(['ada@example.com', true])

    for (const [field, value] of [['score', true], ['score', '42'], ['active', 1], ['active', '0']] as const) {
      queries.length = 0
      const found = await attemptAs(LookupUser, { [field]: value, password: 'secret' })
      expect(found).not.toBeNull()
      expect(queries).toHaveLength(1)
      expect(queries[0]!.parameters).toEqual([value])
    }
  })

  it('answers null before any query and pays no scrypt when a lookup value does not fit its column', async () => {
    const metadata = dataSource.getMetadata(LookupUser.name)
    const check = vi.spyOn(Hasher.prototype, 'checkAsync')
    const make = vi.spyOn(Hasher.prototype, 'makeAsync')
    const refusals: Array<[string, Record<string, unknown>]> = [
      ['string number', { email: 42 }],
      ['string boolean', { email: true }],
      ['numeric exponent', { score: '1e3' }],
      ['numeric padded', { score: ' 1' }],
      ['numeric hex', { score: '0x10' }],
      ['numeric empty', { score: '' }],
      ['boolean word', { active: 'true' }],
      ['boolean number', { active: 2 }],
      ['date number', { born: 42 }],
      ['date boolean', { born: true }],
      ['enum number', { role: 1 }],
      ['uuid number', { uid: 1 }],
      ['transformer non-scalar', { broken: 'bad' }],
      ['binary object', { payload: { length: 1e9 } }],
      ['date object', { born: new Date() }],
      ['numeric NaN', { score: Number.NaN }],
      ['numeric infinity', { score: Number.POSITIVE_INFINITY }],
      ['array', { email: ['ada@example.com'] }],
      ['null', { email: null }],
      ['undefined', { email: undefined }],
    ]
    for (const [label, fields] of refusals) {
      queries.length = 0
      rowsFor = () => rawRows(metadata, [baseRow()])
      expect(await attemptAs(LookupUser, { ...fields, password: 'secret' }), label).toBeNull()
      expect(queries, label).toEqual([])
    }
    expect(check).not.toHaveBeenCalled()
    expect(make).not.toHaveBeenCalled()
    check.mockRestore()
    make.mockRestore()
  })

  it('answers null for relation and embedded lookup fields before any query', async () => {
    const metadata = dataSource.getMetadata(EmbeddedAccount.name)
    const check = vi.spyOn(Hasher.prototype, 'checkAsync')
    rowsFor = () => rawRows(metadata, [{ id: 7, email: 'ada@example.com', password: passwordHash }])
    const fields = [
      { author: 1 },
      { data: 1 },
      { 'data.region': 1 },
      { data: { region: 1 } },
      { region: 1 },
    ]
    for (const lookup of fields) {
      queries.length = 0
      expect(await attemptAs(EmbeddedAccount, { ...lookup, password: 'secret' })).toBeNull()
      expect(queries).toEqual([])
    }
    expect(check).not.toHaveBeenCalled()
    check.mockRestore()
  })

  it('applies the rule to a plain BaseEntity provider', async () => {
    const metadata = dataSource.getMetadata(PlainAccount.name)
    rowsFor = () => rawRows(metadata, [{ id: 7, email: 'ada@example.com', active: true, password: passwordHash }])
    const user: any = await attemptAs(PlainAccount, { email: 'ada@example.com', password: 'secret' })
    expect(user).toMatchObject({ id: 7, email: 'ada@example.com', active: true })
    expect(Object.hasOwn(user, 'password')).toBe(false)
    expect(queries).toHaveLength(1)
    expect(queries[0]!.parameters).toEqual(['ada@example.com'])

    queries.length = 0
    expect(await attemptAs(PlainAccount, { email: 42, password: 'secret' })).toBeNull()
    expect(queries).toEqual([])

    await expect(attemptAs(PlainAccount, { nope: 'x', password: 'secret' })).rejects.toThrow(
      'Property "nope" was not found in "PlainAccount"',
    )
    expect(queries).toEqual([])
  })

  it('keeps an unknown field name rejecting through TypeORM and a database error rejecting', async () => {
    const metadata = dataSource.getMetadata(LookupUser.name)
    const check = vi.spyOn(Hasher.prototype, 'checkAsync')
    rowsFor = () => rawRows(metadata, [baseRow()])
    await expect(attemptAs(LookupUser, { nope: 'x', password: 'secret' })).rejects.toThrow(
      'Property "nope" was not found in "LookupUser"',
    )
    expect(queries).toEqual([])
    expect(check).not.toHaveBeenCalled()

    queryFailure = new Error('database down')
    await expect(attemptAs(LookupUser, { email: 'ada@example.com', password: 'secret' })).rejects.toThrow('database down')
    expect(queries).toHaveLength(1)
    expect(queries[0]!.parameters).toEqual(['ada@example.com'])
    expect(check).not.toHaveBeenCalled()
    check.mockRestore()
  })

  it('handles __proto__, inherited and non-enumerable keys and binds long unicode strings unchanged', async () => {
    const metadata = dataSource.getMetadata(LookupUser.name)
    rowsFor = () => rawRows(metadata, [baseRow()])

    const protoFields = JSON.parse('{"__proto__":"x","password":"secret"}')
    await expect(attemptAs(LookupUser, protoFields)).rejects.toThrow('Property "__proto__" was not found in "LookupUser"')
    expect(queries).toEqual([])

    const inherited = Object.create({ email: 'ada@example.com' }) as Record<string, unknown>
    inherited.password = 'secret'
    expect(await attemptAs(LookupUser, inherited)).toBeNull()

    const nonEnumerable = Object.defineProperty({ password: 'secret' }, 'email', {
      value: 'ada@example.com',
      enumerable: false,
    })
    expect(await attemptAs(LookupUser, nonEnumerable)).toBeNull()
    expect(queries).toEqual([])

    const longEmail = `${'\u0000\uD800\n\t'.repeat(1000)}${'a'.repeat(100_000)}`
    rowsFor = () => rawRows(metadata, [{ ...baseRow(), email: longEmail }])
    const user: any = await attemptAs(LookupUser, { email: longEmail, password: 'secret' })
    expect(user.email).toBe(longEmail)
    expect(queries).toHaveLength(1)
    expect(queries[0]!.parameters).toEqual([longEmail])
  })
})
