// The database column value rule for TokenGuard.attempt() lookups over real TypeORM metadata and a fake query runner:
// one row per column kind, asserting the result, the query count and the bound parameters.
import 'reflect-metadata'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BaseEntity,
  Column,
  DataSource,
  Entity,
  EntitySchema,
  ILike,
  JoinColumn,
  JoinTable,
  ManyToMany,
  ManyToOne,
  OneToMany,
  OneToOne,
  PrimaryColumn,
  type EntityMetadata,
} from 'typeorm'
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
const throwingTransformer = {
  to: (value: unknown) => {
    if (value === 'boom') throw new Error('transformer failed')
    return String(value)
  },
  from: (value: unknown) => String(value),
}
const codedTransformerError = Object.assign(new Error('transformer coded failed'), { code: 'COLUMN_VALUE_TYPE' })
let thrownByTransformer: unknown
const codedThrowingTransformer = {
  to: (value: unknown) => {
    if (value === 'boom') throw codedTransformerError
    if (value === 'odd') throw thrownByTransformer
    return String(value)
  },
  from: (value: unknown) => String(value),
}
const findOperatorTransformer = {
  to: (value: unknown) => (value === 'like' ? ILike('x') : String(value)),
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
  declare throwing: string
  declare throwingCode: string
  declare operatorCode: string
  declare password: string
}

class PlainAccount extends BaseEntity {
  declare id: number
  declare email: string
  declare active: boolean
  declare password: string
}

class OwnWhereUser extends Model {
  declare id: number
  declare email: string
  declare tenantId: number
  declare password: string
  static override createQueryBuilder(alias?: string) {
    return super.createQueryBuilder(alias).where('tenantId = :tenant', { tenant: 1 })
  }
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

@Entity('attempt_fk_account')
class ForeignKeyAccount extends Model {
  @PrimaryColumn({ type: 'int' })
  id!: number

  @Column({ type: 'varchar' })
  email!: string

  @Column({ type: 'varchar', select: false })
  password!: string

  @Column({ type: 'int' })
  tenantId!: number

  @ManyToOne(() => Author)
  @JoinColumn({ name: 'tenantId' })
  tenant!: Author
}

@Entity('attempt_relation_account')
class RelationAccount extends Model {
  @PrimaryColumn({ type: 'int' })
  id!: number

  @Column({ type: 'varchar' })
  email!: string

  @Column({ type: 'varchar', select: false })
  password!: string

  @ManyToOne(() => Author)
  @JoinColumn({ name: 'bossId' })
  boss!: Author
}

@Entity('attempt_composite_boss')
class CompositeBoss extends BaseEntity {
  @PrimaryColumn({ type: 'int' })
  tenantId!: number

  @PrimaryColumn({ type: 'int' })
  id!: number
}

@Entity('attempt_composite_account')
class CompositeAccount extends Model {
  @PrimaryColumn({ type: 'int' })
  id!: number

  @Column({ type: 'varchar' })
  email!: string

  @Column({ type: 'varchar', select: false })
  password!: string

  @ManyToOne(() => CompositeBoss)
  @JoinColumn([
    { name: 'bossTenantId', referencedColumnName: 'tenantId' },
    { name: 'bossId', referencedColumnName: 'id' },
  ])
  boss!: CompositeBoss
}

class OwnerEmbed {
  @ManyToOne(() => Author)
  @JoinColumn({ name: 'ownerId' })
  owner!: Author
}

@Entity('attempt_embed_relation_account')
class EmbedRelationAccount extends Model {
  @PrimaryColumn({ type: 'int' })
  id!: number

  @Column({ type: 'varchar' })
  email!: string

  @Column({ type: 'varchar', select: false })
  password!: string

  @Column(() => OwnerEmbed)
  data!: OwnerEmbed
}

class NestedMeta {
  @Column({ type: 'int' })
  level!: number
}

class NestedData {
  @Column({ type: 'int' })
  region!: number

  @Column(() => NestedMeta)
  meta!: NestedMeta
}

@Entity('attempt_nested_embed_account')
class NestedEmbedAccount extends Model {
  @PrimaryColumn({ type: 'int' })
  id!: number

  @Column({ type: 'varchar' })
  email!: string

  @Column({ type: 'varchar', select: false })
  password!: string

  @Column(() => NestedData)
  data!: NestedData
}

@Entity('attempt_tag')
class Tag extends Model {
  @PrimaryColumn({ type: 'int' })
  id!: number

  @Column({ type: 'varchar', select: false })
  password!: string

  @ManyToMany(() => TagAccount, (account) => account.tags)
  accounts?: any
}

@Entity('attempt_tag_account')
class TagAccount extends Model {
  @PrimaryColumn({ type: 'int' })
  id!: number

  @Column({ type: 'varchar' })
  email!: string

  @Column({ type: 'varchar', select: false })
  password!: string

  @ManyToMany(() => Tag, (tag) => tag.accounts)
  @JoinTable()
  tags?: any
}

@Entity('attempt_parent')
class RelationParent extends Model {
  @PrimaryColumn({ type: 'int' })
  id!: number

  @Column({ type: 'varchar', select: false })
  password!: string

  @OneToMany(() => RelationChild, (child) => child.parent)
  children?: any

  @OneToOne(() => RelationProfile, (profile) => profile.parent)
  profile?: any
}

@Entity('attempt_child')
class RelationChild extends Model {
  @PrimaryColumn({ type: 'int' })
  id!: number

  @ManyToOne(() => RelationParent, (parent) => parent.children)
  @JoinColumn({ name: 'parentId' })
  parent!: any
}

@Entity('attempt_profile')
class RelationProfile extends Model {
  @PrimaryColumn({ type: 'int' })
  id!: number

  @Column({ type: 'varchar' })
  email!: string

  @Column({ type: 'varchar', select: false })
  password!: string

  @OneToOne(() => RelationParent, (parent) => parent.profile)
  @JoinColumn({ name: 'parentId' })
  parent!: any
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
      throwing: { type: String, transformer: throwingTransformer },
      throwingCode: { type: String, transformer: codedThrowingTransformer },
      operatorCode: { type: String, transformer: findOperatorTransformer },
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
  new EntitySchema({
    name: 'OwnWhereUser',
    tableName: 'own_where_user',
    target: OwnWhereUser,
    columns: {
      id: { type: Number, primary: true },
      email: { type: String },
      tenantId: { type: Number },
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
    entities: [
      ...schemas,
      EmbeddedAccount,
      ForeignKeyAccount,
      RelationAccount,
      Author,
      CompositeBoss,
      CompositeAccount,
      EmbedRelationAccount,
      NestedEmbedAccount,
      Tag,
      TagAccount,
      RelationParent,
      RelationChild,
      RelationProfile,
    ],
    synchronize: false,
  })
  await (dataSource as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas()
  ;(dataSource as unknown as { createQueryRunner: () => unknown }).createQueryRunner = () => runner
  for (const Provider of [
    LookupUser,
    PlainAccount,
    OwnWhereUser,
    EmbeddedAccount,
    ForeignKeyAccount,
    RelationAccount,
    Author,
    CompositeBoss,
    CompositeAccount,
    EmbedRelationAccount,
    NestedEmbedAccount,
    Tag,
    TagAccount,
    RelationParent,
    RelationChild,
    RelationProfile,
  ]) {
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
  vi.restoreAllMocks()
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

  it.each(kinds)('accepts a $kind lookup value, binds it and returns the row', async ({ kind, field, value, bound, expected }) => {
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
    expect(query.sql).toMatch(new RegExp(`WHERE \`user\`\\.\`${field}\` = \\?`))
    expect(query.sql.slice(query.sql.indexOf(' WHERE '))).not.toContain('password')
    expect(query.parameters).toEqual([bound])
    // The check and TypeORM's own where() each apply the column transformer's to()
    expect(toCalls).toBe(kind === 'transformer' ? 2 : 0)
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
      ['binary object', { payload: {} }],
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

  it('keeps the model createQueryBuilder() scope alongside the lookup fields', async () => {
    const metadata = dataSource.getMetadata(OwnWhereUser.name)
    // The row source only answers a query whose bound parameters are this row's tenant and lookup email
    rowsFor = (sql, parameters) => parameters.length === 2 && parameters[0] === 1 && parameters[1] === 'ada@example.com'
      ? rawRows(metadata, [{ id: 7, email: 'ada@example.com', tenantId: 1, password: passwordHash }])
      : []
    const user: any = await attemptAs(OwnWhereUser, { email: 'ada@example.com', password: 'secret' })
    expect(user).toMatchObject({ id: 7, email: 'ada@example.com' })
    expect(queries).toHaveLength(1)
    const query = queries[0]!
    expect(query.sql).toContain('FROM `own_where_user` `user`')
    expect(query.sql).toContain('WHERE (tenantId = ?) AND `user`.`email` = ?')
    expect(query.sql).toContain('`user`.`password`')
    expect(query.parameters).toEqual([1, 'ada@example.com'])

    queries.length = 0
    const check = vi.spyOn(Hasher.prototype, 'checkAsync')
    rowsFor = () => []
    expect(await attemptAs(OwnWhereUser, { email: 'ada@example.com', password: 'secret' })).toBeNull()
    expect(queries).toHaveLength(1)
    expect(queries[0]!.sql).toContain('WHERE (tenantId = ?) AND `user`.`email` = ?')
    expect(check).toHaveBeenCalledTimes(1)
    check.mockRestore()
  })

  it('checks a declared foreign-key column and a relation with one join column against the join column', async () => {
    const check = vi.spyOn(Hasher.prototype, 'checkAsync')
    const make = vi.spyOn(Hasher.prototype, 'makeAsync')

    const fkMetadata = dataSource.getMetadata(ForeignKeyAccount.name)
    rowsFor = () => rawRows(fkMetadata, [{ id: 7, email: 'ada@example.com', tenantId: 1, password: passwordHash }])
    const byFk: any = await attemptAs(ForeignKeyAccount, { tenantId: 1, password: 'secret' })
    expect(byFk).toMatchObject({ id: 7, tenantId: 1 })
    expect(queries).toHaveLength(1)
    expect(queries[0]!.sql).toContain('WHERE `user`.`tenantId` = ?')
    expect(queries[0]!.parameters).toEqual([1])

    queries.length = 0
    check.mockClear()
    make.mockClear()
    rowsFor = () => rawRows(fkMetadata, [{ id: 7, email: 'ada@example.com', tenantId: 1, password: passwordHash }])
    expect(await attemptAs(ForeignKeyAccount, { tenantId: 'abc', password: 'secret' })).toBeNull()
    expect(queries).toEqual([])
    expect(check).not.toHaveBeenCalled()
    expect(make).not.toHaveBeenCalled()

    // A relation name whose foreign key is also a declared column is unusable before any query
    for (const value of [1, 'abc']) {
      queries.length = 0
      expect(await attemptAs(ForeignKeyAccount, { tenant: value, password: 'secret' })).toBeNull()
      expect(queries).toEqual([])
    }
    expect(check).not.toHaveBeenCalled()
    expect(make).not.toHaveBeenCalled()

    const relationMetadata = dataSource.getMetadata(RelationAccount.name)
    rowsFor = () => rawRows(relationMetadata, [{ id: 7, email: 'ada@example.com', boss: 1, password: passwordHash }])
    const byRelation: any = await attemptAs(RelationAccount, { boss: 1, password: 'secret' })
    expect(byRelation).toMatchObject({ id: 7 })
    expect(queries).toHaveLength(1)
    expect(queries[0]!.sql).toContain('WHERE `user`.`bossId` = ?')
    expect(queries[0]!.parameters).toEqual([1])

    queries.length = 0
    check.mockClear()
    make.mockClear()
    rowsFor = () => rawRows(relationMetadata, [{ id: 7, email: 'ada@example.com', boss: 1, password: passwordHash }])
    expect(await attemptAs(RelationAccount, { boss: 'abc', password: 'secret' })).toBeNull()
    expect(queries).toEqual([])

    expect(check).not.toHaveBeenCalled()
    expect(make).not.toHaveBeenCalled()
    check.mockRestore()
    make.mockRestore()
  })

  it('resolves null for a composite relation lookup value before any query', async () => {
    const metadata = dataSource.getMetadata(CompositeAccount.name)
    const boss = metadata.relations.find((relation) => relation.propertyPath === 'boss')!
    expect(boss.joinColumns).toHaveLength(2)
    const check = vi.spyOn(Hasher.prototype, 'checkAsync')
    const make = vi.spyOn(Hasher.prototype, 'makeAsync')
    rowsFor = () => rawRows(metadata, [{ id: 7, email: 'ada@example.com', password: passwordHash }])
    for (const value of ['x', 1, true]) {
      queries.length = 0
      expect(await attemptAs(CompositeAccount, { boss: value, password: 'secret' })).toBeNull()
      expect(queries).toEqual([])
    }
    expect(check).not.toHaveBeenCalled()
    expect(make).not.toHaveBeenCalled()
  })

  it('resolves null for a relation inside an embed before any query and leaves its bare name to TypeORM', async () => {
    const metadata = dataSource.getMetadata(EmbedRelationAccount.name)
    const relation = metadata.relations.find((candidate) => candidate.propertyPath === 'data.owner')!
    expect(relation.joinColumns).toHaveLength(1)
    const check = vi.spyOn(Hasher.prototype, 'checkAsync')
    const make = vi.spyOn(Hasher.prototype, 'makeAsync')
    // The fake row source honours the bound parameter, so a dotted path that binds undefined cannot return the row
    rowsFor = (_sql, parameters) => parameters.includes(1)
      ? rawRows(metadata, [{ id: 7, email: 'ada@example.com', owner: 1, password: passwordHash }])
      : []

    for (const value of [1, 'abc']) {
      queries.length = 0
      expect(await attemptAs(EmbedRelationAccount, { 'data.owner': value, password: 'secret' })).toBeNull()
      expect(queries).toEqual([])
    }

    for (const value of [1, 'abc']) {
      queries.length = 0
      await expect(attemptAs(EmbedRelationAccount, { owner: value, password: 'secret' })).rejects.toThrow(
        'Property "owner" was not found in "EmbedRelationAccount"',
      )
      expect(queries).toEqual([])
    }
    expect(check).not.toHaveBeenCalled()
    expect(make).not.toHaveBeenCalled()
    check.mockRestore()
    make.mockRestore()
  })

  it('resolves null for a nested embed name before any query', async () => {
    const metadata = dataSource.getMetadata(NestedEmbedAccount.name)
    expect(metadata.allEmbeddeds.some((embedded) => embedded.propertyPath === 'data.meta')).toBe(true)
    const check = vi.spyOn(Hasher.prototype, 'checkAsync')
    const make = vi.spyOn(Hasher.prototype, 'makeAsync')
    rowsFor = () => rawRows(metadata, [{ id: 7, email: 'ada@example.com', password: passwordHash }])
    for (const value of [1, 'x']) {
      queries.length = 0
      expect(await attemptAs(NestedEmbedAccount, { 'data.meta': value, password: 'secret' })).toBeNull()
      expect(queries).toEqual([])
    }
    expect(check).not.toHaveBeenCalled()
    expect(make).not.toHaveBeenCalled()
  })

  it('leaves many-to-many and inverse relation names to TypeORM as before', async () => {
    const check = vi.spyOn(Hasher.prototype, 'checkAsync')
    const make = vi.spyOn(Hasher.prototype, 'makeAsync')

    const tagAccountMetadata = dataSource.getMetadata(TagAccount.name)
    rowsFor = () => rawRows(tagAccountMetadata, [{ id: 7, email: 'ada@example.com', password: passwordHash }])
    const byManyToMany: any = await attemptAs(TagAccount, { tags: 'abc', password: 'secret' })
    expect(byManyToMany).toMatchObject({ id: 7 })
    expect(queries).toHaveLength(1)
    expect(queries[0]!.sql).toContain('WHERE user.attemptTagAccountId = ?')
    expect(queries[0]!.parameters).toEqual([undefined])

    queries.length = 0
    const profileMetadata = dataSource.getMetadata(RelationProfile.name)
    rowsFor = () => rawRows(profileMetadata, [{ id: 7, email: 'ada@example.com', parent: 1, password: passwordHash }])
    const byOwningOneToOne: any = await attemptAs(RelationProfile, { parent: 1, password: 'secret' })
    expect(byOwningOneToOne).toMatchObject({ id: 7 })
    expect(queries).toHaveLength(1)
    expect(queries[0]!.sql).toContain('WHERE `user`.`parentId` = ?')
    expect(queries[0]!.parameters).toEqual([1])

    check.mockClear()
    make.mockClear()
    const inverseNames: Array<[any, string]> = [
      [Tag, 'accounts'],
      [RelationParent, 'children'],
      [RelationParent, 'profile'],
    ]
    for (const [Provider, name] of inverseNames) {
      queries.length = 0
      await expect(attemptAs(Provider, { [name]: 1, password: 'secret' })).rejects.toThrow(
        `Property "${name}" was not found in "${Provider.name}"`,
      )
      expect(queries).toEqual([])
    }
    expect(check).not.toHaveBeenCalled()
    expect(make).not.toHaveBeenCalled()
  })

  it('resolves null for a boolean or date value that does not fit and for a FindOperator transformer result', async () => {
    const metadata = dataSource.getMetadata(LookupUser.name)
    const check = vi.spyOn(Hasher.prototype, 'checkAsync')
    const make = vi.spyOn(Hasher.prototype, 'makeAsync')
    rowsFor = () => rawRows(metadata, [baseRow()])
    const cases: Array<[string, Record<string, unknown>]> = [
      ['boolean string', { active: 'true' }],
      ['date number', { born: 42 }],
      ['transformer FindOperator', { operatorCode: 'like' }],
    ]
    for (const [label, fields] of cases) {
      queries.length = 0
      expect(await attemptAs(LookupUser, { ...fields, password: 'secret' }), label).toBeNull()
      expect(queries, label).toEqual([])
    }
    expect(check).not.toHaveBeenCalled()
    expect(make).not.toHaveBeenCalled()
  })

  it('resolves null for the name of an embed and a dotted path inside an embed, and lets other names reach TypeORM', async () => {
    const metadata = dataSource.getMetadata(EmbeddedAccount.name)
    const check = vi.spyOn(Hasher.prototype, 'checkAsync')
    const make = vi.spyOn(Hasher.prototype, 'makeAsync')
    // The fake row source honours the bound parameter, so a dotted path that binds undefined cannot return the row
    rowsFor = (_sql, parameters) => parameters.includes(1)
      ? rawRows(metadata, [{ id: 7, email: 'ada@example.com', password: passwordHash }])
      : []

    for (const lookup of [{ data: 1 }, { data: {} }, { 'data.region': 'abc' }, { 'data.region': 1 }]) {
      queries.length = 0
      expect(await attemptAs(EmbeddedAccount, { ...lookup, password: 'secret' })).toBeNull()
      expect(queries).toEqual([])
    }
    expect(check).not.toHaveBeenCalled()
    expect(make).not.toHaveBeenCalled()

    for (const lookup of [{ region: 1 }, { nope: 'x' }]) {
      queries.length = 0
      await expect(attemptAs(EmbeddedAccount, { ...lookup, password: 'secret' })).rejects.toThrow(
        `Property "${Object.keys(lookup)[0]}" was not found in "EmbeddedAccount"`,
      )
      expect(queries).toEqual([])
    }
    expect(check).not.toHaveBeenCalled()
    expect(make).not.toHaveBeenCalled()

    // Known fields next to an unknown name are checked first
    queries.length = 0
    expect(await attemptAs(EmbeddedAccount, { region: 1, 'data.region': 'abc', password: 'secret' })).toBeNull()
    expect(queries).toEqual([])
    expect(check).not.toHaveBeenCalled()
    expect(make).not.toHaveBeenCalled()

    queries.length = 0
    expect(await attemptAs(EmbeddedAccount, { region: 1, 'data.region': 1, password: 'secret' })).toBeNull()
    expect(queries).toEqual([])
    check.mockRestore()
    make.mockRestore()
  })

  it('rejects when a transformer to() throws, with no query and no scrypt work', async () => {
    const metadata = dataSource.getMetadata(LookupUser.name)
    const check = vi.spyOn(Hasher.prototype, 'checkAsync')
    const make = vi.spyOn(Hasher.prototype, 'makeAsync')
    rowsFor = () => rawRows(metadata, [{ ...baseRow(), throwing: 'plain', throwingCode: 'plain' }])

    await expect(attemptAs(LookupUser, { throwing: 'boom', password: 'secret' })).rejects.toThrow('transformer failed')
    expect(queries).toEqual([])
    // A transformer error keeps its code and identity whatever code it carries, including COLUMN_VALUE_TYPE
    const coded = await attemptAs(LookupUser, { throwingCode: 'boom', password: 'secret' }).catch((error) => error)
    expect(coded).toBe(codedTransformerError)
    expect((coded as { code?: unknown }).code).toBe('COLUMN_VALUE_TYPE')
    expect(queries).toEqual([])
    expect(check).not.toHaveBeenCalled()
    expect(make).not.toHaveBeenCalled()

    const user: any = await attemptAs(LookupUser, { throwing: 'plain', password: 'secret' })
    expect(user.throwing).toBe('plain')
    expect(queries).toHaveLength(1)
    expect(queries[0]!.parameters).toEqual(['plain'])
    check.mockRestore()
    make.mockRestore()
  })

  const coded = (properties: PropertyDescriptorMap): Error =>
    Object.defineProperties(new Error('odd'), { code: { value: 'COLUMN_VALUE_TYPE', configurable: true }, ...properties })
  const unreadable: PropertyDescriptor = {
    get: () => {
      throw new Error('unreadable')
    },
  }

  it.each([
    ['an error without a message', coded({ message: { value: undefined } })],
    ['an error with a numeric message', coded({ message: { value: 42 } })],
    ['an error whose message getter throws', coded({ message: unreadable })],
    ['an error whose code getter throws', coded({ code: unreadable })],
    ['undefined', undefined],
    ['null', null],
    ['a string', 'COLUMN_VALUE_TYPE'],
    ['a plain object', { code: 'COLUMN_VALUE_TYPE', message: '[@laratype/database] where() x' }],
  ])('passes on unchanged what a transformer throws: %s', async (_label, thrown) => {
    thrownByTransformer = thrown
    const outcome = await attemptAs(LookupUser, { throwingCode: 'odd', password: 'secret' }).then(
      () => ({ resolved: true as const }),
      (error: unknown) => ({ resolved: false as const, error }),
    )
    expect(outcome.resolved).toBe(false)
    expect((outcome as { error: unknown }).error).toBe(thrown)
    expect(queries).toEqual([])
  })

  it('passes on unchanged a thrown value whose prototype cannot be read', async () => {
    const thrown = new Proxy({}, {
      getPrototypeOf: () => {
        throw new Error('unreadable')
      },
    })
    thrownByTransformer = thrown
    let caught: unknown
    try {
      await attemptAs(LookupUser, { throwingCode: 'odd', password: 'secret' })
    } catch (error) {
      caught = error
    }
    // Compared by identity alone: a matcher would read the proxy
    expect(caught === thrown).toBe(true)
    expect(queries).toEqual([])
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

    // Known fields next to the unknown name are checked first: an invalid known value resolves null, not the throw
    queries.length = 0
    expect(await attemptAs(LookupUser, { nope: 'x', email: 42, password: 'secret' })).toBeNull()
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
