// A login lookup applies the query scope that the model sets itself: the model's conditions stay one unit alongside
// the lookup fields, and token verification checks a row found by findOneBy() against that same scope. Real TypeORM
// metadata and a fake driver evaluate the SQL conditions with the bound parameters.
import 'reflect-metadata'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import jsonwebtoken from 'jsonwebtoken'
import { BaseEntity, Brackets, DataSource, EntitySchema, type EntityMetadata } from 'typeorm'
import { Model } from '@laratype/database'
import { Container, depsRegistry, Facade } from '@laratype/core'
import { Hasher, ModelBindingRegistry } from '@laratype/support'
import { TokenGuard } from '../src'
import { SHA256_SECRET } from './fixtures/login'

const KEY = 'login-scope-key'

const scopeKinds = ['none', 'where', 'or', 'andWhere', 'brackets', 'join', 'param', 'inherited'] as const
type ScopeKind = (typeof scopeKinds)[number]

type Target = 'user' | 'token'

class ScopeTeam extends BaseEntity {
  declare id: number
  declare name: string
}

class ScopeTokenBase extends Model {
  declare last_used_at: Date
  static saveCalls?: number
  static lastUsedAt?: Date
  override async save(): Promise<this> {
    const ModelClass = this.constructor as unknown as { saveCalls?: number; lastUsedAt?: Date }
    ModelClass.saveCalls = (ModelClass.saveCalls ?? 0) + 1
    ModelClass.lastUsedAt = this.last_used_at
    return this
  }
}

/** A token model whose override uses the alias argument, as an app's scoped token model can. */
class AliasTokenModel extends ScopeTokenBase {
  static override createQueryBuilder(alias?: string) {
    return super.createQueryBuilder(alias).where(`${alias}.revoked = 0`)
  }
}

class AliasTokenParent extends ScopeTokenBase {
  static override createQueryBuilder(alias?: string) {
    return super.createQueryBuilder(alias).where(`${alias}.revoked = 0`)
  }
}

class AliasTokenChild extends AliasTokenParent {}

const applyScope = (qb: any, kind: Exclude<ScopeKind, 'none' | 'inherited'>, target: Target): any => {
  switch (kind) {
    case 'where':
      return qb.where('tenantId = :tenant', { tenant: 1 })
    case 'or':
      return qb.where('tenantId = :tenant', { tenant: 1 }).orWhere('active = :active', { active: true })
    case 'andWhere':
      return qb.where('tenantId = :tenant', { tenant: 1 }).andWhere('active = :active', { active: true })
    case 'brackets':
      return qb.where(new Brackets((sub: any) =>
        sub.where('tenantId = :tenant', { tenant: 1 }).orWhere('active = :active', { active: true })))
    case 'join':
      return qb.innerJoin(`${qb.alias}.team`, 'team').where('team.id = :team', { team: 1 })
    case 'param':
      return target === 'token'
        ? qb.where('tenantId = :token', { token: 1 })
        : qb.where('tenantId = :email', { email: 1 })
  }
}

const makeScopedClass = (name: string, kind: ScopeKind, target: Target, Base: typeof Model): any => {
  const Scoped: any = kind === 'inherited'
    ? class extends (target === 'token' ? InheritedTokenBase : InheritedUserBase) {}
    : class extends Base {}
  Object.defineProperty(Scoped, 'name', { value: name })
  if (kind !== 'none' && kind !== 'inherited') {
    Scoped.createQueryBuilder = function (alias?: string) {
      const qb = Base.createQueryBuilder.call(this, alias)
      return applyScope(qb, kind, target)
    }
  }
  return Scoped
}

class InheritedUserBase extends Model {
  static override createQueryBuilder(alias?: string) {
    return super.createQueryBuilder(alias).where('tenantId = :tenant', { tenant: 1 })
  }
}

class InheritedTokenBase extends ScopeTokenBase {
  static override createQueryBuilder(alias?: string) {
    return super.createQueryBuilder(alias).where('tenantId = :tenant', { tenant: 1 })
  }
}

class WithDeletedUser extends Model {
  static override createQueryBuilder(alias?: string) {
    return super.createQueryBuilder(alias).withDeleted().where('tenantId = :tenant', { tenant: 1 })
  }
}

class SelectUser extends Model {
  static override createQueryBuilder(alias?: string) {
    return super.createQueryBuilder(alias).select('user.id').where('tenantId = :tenant', { tenant: 1 })
  }
}

Object.defineProperty(WithDeletedUser, 'name', { value: 'ScopeWithDeletedUser' })
Object.defineProperty(SelectUser, 'name', { value: 'ScopeSelectUser' })

interface Fixture {
  kind: ScopeKind
  User: any
  CompositeUser: any
  Token: any
  userTable: string
  compositeTable: string
  tokenTable: string
  userMetadata: EntityMetadata
  compositeMetadata: EntityMetadata
  tokenMetadata: EntityMetadata
}

const userSchema = (name: string, tableName: string, target: any, composite: boolean) =>
  new EntitySchema({
    name,
    tableName,
    target,
    columns: {
      id: { type: Number, primary: true },
      tenantId: { type: Number, primary: composite },
      email: { type: String },
      active: { type: Boolean },
      password: { type: String, select: false },
      deletedAt: { type: Date, deleteDate: true, nullable: true },
    },
    relations: {
      team: { type: 'many-to-one', target: 'ScopeTeam', joinColumn: { name: 'teamId' }, nullable: true, eager: false },
    },
  })

const tokenSchema = (name: string, tableName: string, target: any) =>
  new EntitySchema({
    name,
    tableName,
    target,
    columns: {
      id: { type: Number, primary: true },
      token: { type: String },
      expires_at: { type: Date },
      verification_type: { type: String },
      tokenable_type: { type: String },
      tokenable_id: { type: Number },
      last_used_at: { type: Date, nullable: true },
      tenantId: { type: Number },
      active: { type: Boolean },
      revoked: { type: Boolean },
    },
    relations: {
      team: { type: 'many-to-one', target: 'ScopeTeam', joinColumn: { name: 'teamId' }, nullable: true, eager: false },
    },
  })

const withDeletedSchema = userSchema('ScopeWithDeletedUser', 'scope_user_with_deleted', WithDeletedUser, false)
const selectSchema = userSchema('ScopeSelectUser', 'scope_user_select', SelectUser, false)
const aliasTokenSchema = tokenSchema('AliasTokenModel', 'scope_alias_token', AliasTokenModel)
const aliasChildTokenSchema = tokenSchema('AliasTokenChild', 'scope_alias_token_child', AliasTokenChild)

const made: Array<{ kind: ScopeKind; User: any; CompositeUser: any; Token: any; userTable: string; compositeTable: string; tokenTable: string; schemas: EntitySchema[] }> = []
for (const kind of scopeKinds) {
  const suffix = kind.toLowerCase()
  const userName = `ScopeUser_${suffix}`
  const compositeName = `ScopeCompositeUser_${suffix}`
  const tokenName = `ScopeToken_${suffix}`
  const userTable = `scope_user_${suffix}`
  const compositeTable = `scope_composite_${suffix}`
  const tokenTable = `scope_token_${suffix}`
  const User = makeScopedClass(userName, kind, 'user', Model)
  const CompositeUser = makeScopedClass(compositeName, kind, 'user', Model)
  const Token = makeScopedClass(tokenName, kind, 'token', ScopeTokenBase)
  made.push({
    kind,
    User,
    CompositeUser,
    Token,
    userTable,
    compositeTable,
    tokenTable,
    schemas: [
      userSchema(userName, userTable, User, false),
      userSchema(compositeName, compositeTable, CompositeUser, true),
      tokenSchema(tokenName, tokenTable, Token),
    ],
  })
}

const teamSchema = new EntitySchema({
  name: 'ScopeTeam',
  tableName: 'scope_team',
  target: ScopeTeam,
  columns: { id: { type: Number, primary: true }, name: { type: String } },
})

const allClasses = [
  ...made.flatMap(({ User, CompositeUser, Token }) => [User, CompositeUser, Token]),
  WithDeletedUser,
  SelectUser,
  ScopeTeam,
  AliasTokenModel,
  AliasTokenChild,
]

interface QueryRecord { sql: string; parameters: unknown[] }
let queries: QueryRecord[] = []
let tables: Record<string, Array<Record<string, unknown>>> = {}
let dataSource: DataSource
let fixtures: Fixture[] = []
let passwordHash = ''
const future = () => new Date(Date.now() + 60_000)

const equal = (left: unknown, right: unknown): boolean => {
  if (left instanceof Date && right instanceof Date) return left.getTime() === right.getTime()
  if (left instanceof Date && typeof right === 'string') return left.getTime() === new Date(right).getTime()
  if (right instanceof Date && typeof left === 'string') return new Date(left).getTime() === right.getTime()
  if (left === right) return true
  if (left === null || left === undefined || right === null || right === undefined) return false
  return String(left) === String(right)
}

const compare = (left: unknown, right: unknown, operator: string): boolean => {
  if (left === null || left === undefined || right === null || right === undefined) return false
  let a: number | string = left instanceof Date ? left.getTime() : (left as number | string)
  let b: number | string = right instanceof Date ? right.getTime() : (right as number | string)
  if (typeof a === 'number' && typeof b === 'string' && /^-?\d+(\.\d+)?$/.test(b)) b = Number(b)
  if (typeof b === 'number' && typeof a === 'string' && /^-?\d+(\.\d+)?$/.test(a)) a = Number(a)
  switch (operator) {
    case '=': return equal(left, right)
    case '!=':
    case '<>': return !equal(left, right)
    case '<': return a < b
    case '<=': return a <= b
    case '>': return a > b
    case '>=': return a >= b
    default: return false
  }
}

const like = (value: unknown, pattern: unknown): boolean => {
  if (value === null || value === undefined) return false
  const source = String(pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.')
  return new RegExp(`^${source}$`, 'i').test(String(value))
}

/** A small evaluator for the WHERE conditions TypeORM generates in these tests, with bound parameters. */
const evaluate = (sql: string, parameters: unknown[], env: Record<string, Record<string, unknown>>, mainAlias: string): boolean => {
  type Token = { type: 'lparen' | 'rparen' | 'comma' | 'param' | 'op' | 'ident' | 'number' | 'string' | 'word'; value?: string | number }
  const tokens: Token[] = []
  let index = 0
  const readQuoted = (quote: string): string => {
    let out = ''
    index += 1
    while (index < sql.length) {
      if (sql[index] === quote) {
        if (sql[index + 1] === quote) {
          out += quote
          index += 2
          continue
        }
        index += 1
        return out
      }
      out += sql[index]
      index += 1
    }
    return out
  }
  while (index < sql.length) {
    const char = sql[index]!
    if (/\s/.test(char)) {
      index += 1
      continue
    }
    if (char === '(') { tokens.push({ type: 'lparen' }); index += 1; continue }
    if (char === ')') { tokens.push({ type: 'rparen' }); index += 1; continue }
    if (char === ',') { tokens.push({ type: 'comma' }); index += 1; continue }
    if (char === '?') { tokens.push({ type: 'param' }); index += 1; continue }
    if (char === "'") { tokens.push({ type: 'string', value: readQuoted("'") }); continue }
    if (char === '`' || /[A-Za-z_]/.test(char)) {
      const parts: string[] = []
      while (index < sql.length) {
        if (sql[index] === '`') parts.push(readQuoted('`'))
        else {
          const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(sql.slice(index))
          if (!match) break
          parts.push(match[0])
          index += match[0].length
        }
        if (sql[index] === '.' || (/\s/.test(sql[index] ?? '') && sql.slice(index).match(/^\s*\./) !== null)) {
          index += (/\s*\./.exec(sql.slice(index))![0]).length
          continue
        }
        break
      }
      const value = parts.join('.')
      if (parts.length === 1 && /^(AND|OR|NOT|IS|NULL|IN|LIKE|TRUE|FALSE)$/i.test(value)) {
        tokens.push({ type: 'word', value: value.toUpperCase() })
      } else {
        tokens.push({ type: 'ident', value })
      }
      continue
    }
    if (char === '-' && /\d/.test(sql[index + 1] ?? '') || /\d/.test(char)) {
      const match = /^-?\d+(\.\d+)?/.exec(sql.slice(index))!
      tokens.push({ type: 'number', value: Number(match[0]) })
      index += match[0].length
      continue
    }
    const operator = ['<=', '>=', '!=', '<>', '='].find((candidate) => sql.startsWith(candidate, index))
      ?? (char === '<' || char === '>' ? char : undefined)
    if (operator) {
      tokens.push({ type: 'op', value: operator })
      index += operator.length
      continue
    }
    index += 1
  }

  let position = 0
  let parameterIndex = 0
  const peek = (): Token | undefined => tokens[position]
  const next = (): Token => tokens[position++]!
  const resolveIdentifier = (name: string): unknown => {
    const parts = name.split('.')
    const column = parts[parts.length - 1]!
    const aliasName = parts.length > 1 ? parts[0]! : mainAlias
    const aliasKey = Object.keys(env).find((key) => key.toLowerCase() === aliasName.toLowerCase())
    const row = aliasKey === undefined ? undefined : env[aliasKey]
    if (row === undefined) return undefined
    if (column in row) return row[column]
    const key = Object.keys(row).find((candidate) => candidate.toLowerCase() === column.toLowerCase())
    return key === undefined ? undefined : row[key]
  }
  const operand = (): unknown => {
    const token = next()
    if (token.type === 'param') return parameters[parameterIndex++]
    if (token.type === 'number') return token.value
    if (token.type === 'string') return token.value
    if (token.type === 'ident') return resolveIdentifier(token.value as string)
    if (token.type === 'word' && token.value === 'NULL') return null
    if (token.type === 'word' && token.value === 'TRUE') return true
    if (token.type === 'word' && token.value === 'FALSE') return false
    throw new Error(`unsupported operand ${JSON.stringify(token)} in ${sql}`)
  }
  const parseOr = (): boolean => {
    let result = parseAnd()
    while (peek()?.type === 'word' && peek()?.value === 'OR') {
      next()
      const right = parseAnd()
      result = result || right
    }
    return result
  }
  const parseAnd = (): boolean => {
    let result = parseNot()
    while (peek()?.type === 'word' && peek()?.value === 'AND') {
      next()
      const right = parseNot()
      result = result && right
    }
    return result
  }
  const parseNot = (): boolean => {
    if (peek()?.type === 'word' && peek()?.value === 'NOT') {
      next()
      return !parseNot()
    }
    return parsePrimary()
  }
  const parsePrimary = (): boolean => {
    if (peek()?.type === 'lparen') {
      next()
      const result = parseOr()
      if (peek()?.type === 'rparen') next()
      return result
    }
    const left = operand()
    const token = peek()
    if (token?.type === 'word' && token.value === 'IS') {
      next()
      let negated = false
      if (peek()?.type === 'word' && peek()?.value === 'NOT') {
        next()
        negated = true
      }
      if (peek()?.type === 'word' && peek()?.value === 'NULL') next()
      const isNull = left === null || left === undefined
      return negated ? !isNull : isNull
    }
    let negated = false
    if (token?.type === 'word' && token.value === 'NOT') {
      next()
      negated = true
    }
    const keyword = peek()
    if (keyword?.type === 'word' && keyword.value === 'IN') {
      next()
      if (peek()?.type === 'lparen') next()
      const values: unknown[] = []
      while (peek() !== undefined && peek()?.type !== 'rparen') {
        if (peek()?.type === 'comma') {
          next()
          continue
        }
        values.push(operand())
      }
      if (peek()?.type === 'rparen') next()
      const found = values.some((value) => equal(left, value))
      return negated ? !found : found
    }
    if (keyword?.type === 'word' && keyword.value === 'LIKE') {
      next()
      const pattern = operand()
      const found = like(left, pattern)
      return negated ? !found : found
    }
    const op = peek()
    if (op?.type !== 'op') throw new Error(`expected comparison in ${sql}`)
    next()
    const right = operand()
    return compare(left, right, op.value as string)
  }
  if (tokens.length === 0) return true
  const result = parseOr()
  return result
}

const evaluateSelect = (sql: string, parameters: unknown[]): Array<Record<string, unknown>> => {
  const from = /FROM\s+`([^`]+)`\s+`([^`]+)`/i.exec(sql)
  if (!from) return []
  const mainTable = from[1]!
  const mainAlias = from[2]!
  const whereMatch = /\sWHERE\s+(.+?)(?=\s+ORDER\s+BY\s+|\s+LIMIT\s+|\s+GROUP\s+BY\s+|$)/i.exec(sql)
  const where = whereMatch?.[1] ?? ''
  const joins: Array<{ table: string; alias: string; on: string }> = []
  const joinPattern = /\b(?:(?:INNER|LEFT|RIGHT|CROSS)\s+)?JOIN\s+`([^`]+)`\s+`([^`]+)`\s+ON\s+(.+?)(?=\s+(?:(?:INNER|LEFT|RIGHT|CROSS)\s+)?JOIN\s+|\s+WHERE\s+|\s+ORDER\s+BY\s+|\s+LIMIT\s+|$)/gi
  for (const match of sql.matchAll(joinPattern)) {
    joins.push({ table: match[1]!, alias: match[2]!, on: match[3]! })
  }
  let envs: Array<Record<string, Record<string, unknown>>> = [{ [mainAlias]: {} }]
  envs = (tables[mainTable] ?? []).map((row) => ({ [mainAlias]: row }))
  for (const join of joins) {
    const joined: Array<Record<string, Record<string, unknown>>> = []
    for (const env of envs) {
      for (const candidate of tables[join.table] ?? []) {
        const candidateEnv = { ...env, [join.alias]: candidate }
        if (evaluate(join.on, parameters, candidateEnv, mainAlias)) joined.push(candidateEnv)
      }
    }
    envs = joined
  }
  const matching = envs.filter((env) => where.length === 0 || evaluate(where, parameters, env, mainAlias))
  return matching.map((env) => {
    const raw: Record<string, unknown> = {}
    for (const [alias, row] of Object.entries(env)) {
      for (const [key, value] of Object.entries(row)) raw[`${alias}_${key}`] = value
    }
    return raw
  })
}

const runner = {
  isTransactionActive: false,
  broadcaster: { broadcast: async () => {} },
  release: async () => {},
  query: async (sql: string, parameters: unknown[] = [], useStructuredResult = false) => {
    queries.push({ sql, parameters })
    const trimmed = sql.trimStart()
    const records = /^(UPDATE|DELETE|INSERT)\b/i.test(trimmed) ? [] : evaluateSelect(sql, parameters)
    if (useStructuredResult) return { records, raw: records, affected: records.length }
    return records
  },
}

const guardFor = (provider: unknown, tokenModel?: unknown) =>
  new TokenGuard('api', { provider, verification: 'jwt' } as any, tokenModel as any)

const sign = (id: unknown, type: string) =>
  jsonwebtoken.sign({ guard: 'api', payload: { id, type } }, KEY)

const signUnique = (id: unknown, type: string, jti: string) =>
  jsonwebtoken.sign({ guard: 'api', payload: { id, type }, jti }, KEY)

const userRow = (overrides: Record<string, unknown> = {}) => ({
  id: 7,
  tenantId: 1,
  email: 'ada@example.com',
  active: true,
  teamId: 1,
  deletedAt: null,
  password: passwordHash,
  ...overrides,
})

const tokenRecordRow = (type: string, overrides: Record<string, unknown> = {}) => ({
  id: 1,
  token: 'stored.token',
  expires_at: future(),
  verification_type: 'jwt',
  tokenable_type: type,
  tokenable_id: 7,
  last_used_at: null,
  tenantId: 1,
  active: true,
  teamId: 1,
  ...overrides,
})

const seed = (fixture: Fixture, userRows = [
  userRow({ id: 9, email: 'other@example.com', active: false }),
  userRow(),
  userRow({ id: 8, tenantId: 2, email: 'bob@example.com', active: false, teamId: 2 }),
]) => {
  tables = {
    scope_team: [{ id: 1, name: 'core' }, { id: 2, name: 'other' }],
    [fixture.userTable]: userRows,
    [fixture.compositeTable]: userRows,
    [fixture.tokenTable]: [
      tokenRecordRow(fixture.User.name, { id: 2, token: 'other.token', tenantId: 2, active: false, teamId: 2, tokenable_id: 8 }),
      tokenRecordRow(fixture.User.name),
    ],
  }
}

const tokenModelFor = (fixture: Fixture) => fixture.Token

const performTokenVerify = async (fixture: Fixture, id: number, viaRecord: boolean) => {
  const Token = tokenModelFor(fixture)
  Token.saveCalls = 0
  Token.lastUsedAt = undefined
  const token = sign(id, fixture.User.name)
  const guard = guardFor(fixture.User, viaRecord ? Token : undefined)
  if (viaRecord) {
    tables[fixture.tokenTable] = [
      tokenRecordRow(fixture.User.name, { id: 2, token: 'other.token', tenantId: 2, active: false, teamId: 2, tokenable_id: 8 }),
      tokenRecordRow(fixture.User.name, { token, tokenable_id: id }),
    ]
  }
  return { result: await guard.verify(token), Token, token }
}

beforeAll(async () => {
  passwordHash = new Hasher().make('secret')
  dataSource = new DataSource({
    type: 'mysql',
    host: 'localhost',
    username: 'bench',
    database: 'bench',
    entities: [
      teamSchema,
      ...made.flatMap(({ schemas }) => schemas),
      withDeletedSchema,
      selectSchema,
      aliasTokenSchema,
      aliasChildTokenSchema,
    ],
    synchronize: false,
  })
  await (dataSource as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas()
  ;(dataSource as unknown as { createQueryRunner: () => unknown }).createQueryRunner = () => runner
  for (const Provider of allClasses) {
    ;(Provider as unknown as { dataSource: DataSource }).dataSource = dataSource
  }
  fixtures = made.map(({ kind, User, CompositeUser, Token, userTable, compositeTable, tokenTable }) => ({
    kind,
    User,
    CompositeUser,
    Token,
    userTable,
    compositeTable,
    tokenTable,
    userMetadata: dataSource.getMetadata(User.name),
    compositeMetadata: dataSource.getMetadata(CompositeUser.name),
    tokenMetadata: dataSource.getMetadata(Token.name),
  }))
})

beforeEach(() => {
  globalThis.__laratype_config = { key: KEY }
  queries = []
  tables = {}
  const container = new Container({ deps: depsRegistry })
  container.instance(Hasher, new Hasher())
  const registry = new ModelBindingRegistry()
  const models: Record<string, unknown> = {}
  for (const { User, CompositeUser, Token } of made) {
    models[User.name] = User
    models[CompositeUser.name] = CompositeUser
    models[Token.name] = Token
  }
  registry.models = models as any
  container.instance(ModelBindingRegistry, registry)
  Facade.setFacadeApplication(container)
})

afterEach(() => {
  vi.restoreAllMocks()
  Facade.setFacadeApplication(undefined)
})

afterAll(() => {
  delete (globalThis as { __laratype_config?: unknown }).__laratype_config
})

const attemptAs = (Provider: unknown, fields: Record<string, unknown>) =>
  guardFor(Provider).attempt(fields)

const expectScopeSql = (sql: string, kind: ScopeKind) => {
  if (kind === 'none') return
  if (kind === 'or' || kind === 'brackets') {
    expect(sql).toContain('tenantId = ? OR active = ?')
  } else if (kind === 'andWhere') {
    expect(sql).toContain('tenantId = ? AND active = ?')
  } else if (kind === 'join') {
    expect(sql).toContain('INNER JOIN `scope_team` `team`')
    expect(sql).toContain('`team`.`id` = ?')
  } else if (kind === 'param') {
    expect(sql).toContain('tenantId = ?')
  } else {
    expect(sql).toContain('tenantId = ?')
  }
}

describe('the model query scope of TokenGuard login and token verification', () => {
  it.each(scopeKinds)('keeps the model scope beside the lookup fields for %s', async (kind) => {
    const fixture = fixtures.find((candidate) => candidate.kind === kind)!
    seed(fixture)
    const metadata = fixture.userMetadata
    const inside = await attemptAs(fixture.User, { email: 'ada@example.com', password: 'secret' })
    expect(inside).toMatchObject({ id: 7, email: 'ada@example.com' })
    expect(queries).toHaveLength(1)
    expect(queries[0]!.sql).toContain(`FROM \`${fixture.userTable}\` \`user\``)
    expect(queries[0]!.sql).toContain('`user`.`email` = ?')
    expectScopeSql(queries[0]!.sql, kind)
    if (kind === 'none') {
      expect(queries[0]!.parameters).toEqual(['ada@example.com'])
    } else if (kind === 'or' || kind === 'brackets') {
      expect(queries[0]!.parameters).toEqual([1, true, 'ada@example.com'])
    } else if (kind === 'andWhere') {
      expect(queries[0]!.parameters).toEqual([1, true, 'ada@example.com'])
    } else if (kind === 'join') {
      expect(queries[0]!.parameters).toEqual([1, 'ada@example.com'])
    } else if (kind === 'param') {
      expect(queries[0]!.parameters).toEqual([1, 'ada@example.com'])
    } else {
      expect(queries[0]!.parameters).toEqual([1, 'ada@example.com'])
    }
    expect(metadata.columns.length).toBeGreaterThan(0)

    queries = []
    const check = vi.spyOn(Hasher.prototype, 'checkAsync')
    const outside = await attemptAs(fixture.User, {
      email: kind === 'none' ? 'nobody@example.com' : 'bob@example.com',
      password: 'secret',
    })
    expect(outside).toBeNull()
    expect(queries).toHaveLength(1)
    expectScopeSql(queries[0]!.sql, kind)
    expect(queries[0]!.sql).toContain('`user`.`email` = ?')
    expect(check).toHaveBeenCalledTimes(1)
  })

  it.each(scopeKinds)('applies the model scope to token verification for %s, with and without a record', async (kind) => {
    const fixture = fixtures.find((candidate) => candidate.kind === kind)!
    seed(fixture)

    if (kind === 'none') {
      queries = []
      const missing = await guardFor(fixture.User).verify(sign(999, fixture.User.name))
      expect(missing).toBe(false)
      expect(queries).toHaveLength(1)
    } else {
      queries = []
      const outside = await guardFor(fixture.User).verify(sign(8, fixture.User.name))
      expect(outside).toBe(false)
      expect(queries).toHaveLength(2)
      expectScopeSql(queries[1]!.sql, kind)
      expect(queries[1]!.sql).toContain('`user`.`id` = ?')
      expect(queries[1]!.sql.slice(queries[1]!.sql.indexOf(' WHERE '))).not.toContain('`user`.`email`')
    }

    queries = []
    const inside = await guardFor(fixture.User).verify(sign(7, fixture.User.name))
    expect(inside).toMatchObject({ id: 7, email: 'ada@example.com' })
    expect(queries).toHaveLength(kind === 'none' ? 1 : 2)
    if (kind !== 'none') {
      expect(queries[1]!.sql).toContain('`user`.`id` = ?')
      expectScopeSql(queries[1]!.sql, kind)
    }

    queries = []
    const withRecordInside = await performTokenVerify(fixture, 7, true)
    expect(withRecordInside.result).toMatchObject({ id: 7, email: 'ada@example.com' })
    expect(withRecordInside.Token.saveCalls).toBe(1)
    expect(withRecordInside.Token.lastUsedAt).toBeInstanceOf(Date)
    expect(queries).toHaveLength(kind === 'none' ? 2 : 3)
    expect(queries[0]!.sql).toContain(`FROM \`${fixture.tokenTable}\``)
    expect(queries[0]!.sql).toContain('token = ?')
    expectScopeSql(queries[0]!.sql, kind)
    if (kind === 'param') {
      expect(queries[0]!.parameters[0]).toBe(1)
      expect(queries[0]!.parameters[1]).toBe(withRecordInside.token)
    }

    if (kind !== 'none') {
      queries = []
      const withRecordOutside = await performTokenVerify(fixture, 8, true)
      expect(withRecordOutside.result).toBe(false)
      expect(withRecordOutside.Token.saveCalls).toBe(0)
      expect(queries).toHaveLength(3)
      expectScopeSql(queries[2]!.sql, kind)

      // A token record outside the token model's own scope never loads the user
      queries = []
      const token = sign(7, fixture.User.name)
      tables[fixture.tokenTable] = [
        tokenRecordRow(fixture.User.name, { id: 2, token, tenantId: 2, active: false, teamId: 2, tokenable_id: 7 }),
      ]
      const Token = fixture.Token
      Token.saveCalls = 0
      const declined = await guardFor(fixture.User, Token).verify(token)
      expect(declined).toBe(false)
      expect(Token.saveCalls).toBe(0)
      expect(queries).toHaveLength(1)
      expectScopeSql(queries[0]!.sql, kind)
    }
  })

  it.each(scopeKinds)('checks the model scope for a composite key for %s', async (kind) => {
    const fixture = fixtures.find((candidate) => candidate.kind === kind)!
    seed(fixture)

    queries = []
    const login = await attemptAs(fixture.CompositeUser, { email: 'ada@example.com', password: 'secret' })
    expect(login).toMatchObject({ id: 7, tenantId: 1, email: 'ada@example.com' })
    expect(queries).toHaveLength(1)
    expectScopeSql(queries[0]!.sql, kind)

    queries = []
    const loginOutside = await attemptAs(fixture.CompositeUser, {
      email: kind === 'none' ? 'nobody@example.com' : 'bob@example.com',
      password: 'secret',
    })
    expect(loginOutside).toBeNull()
    expect(queries).toHaveLength(1)

    queries = []
    const verified = await guardFor(fixture.CompositeUser).verify(sign(7, fixture.CompositeUser.name))
    expect(verified).toMatchObject({ id: 7, tenantId: 1, email: 'ada@example.com' })
    expect(queries).toHaveLength(kind === 'none' ? 1 : 2)
    if (kind !== 'none') {
      expect(queries[1]!.sql).toContain('`user`.`id` = ?')
      expect(queries[1]!.sql).toContain('`user`.`tenantId` = ?')
      expectScopeSql(queries[1]!.sql, kind)

      queries = []
      const verifiedOutside = await guardFor(fixture.CompositeUser).verify(sign(8, fixture.CompositeUser.name))
      expect(verifiedOutside).toBe(false)
      expect(queries).toHaveLength(2)
      expect(queries[1]!.sql).toContain('`user`.`id` = ?')
      expect(queries[1]!.sql).toContain('`user`.`tenantId` = ?')
      expectScopeSql(queries[1]!.sql, kind)
    }

    const Token = fixture.Token
    Token.saveCalls = 0
    const compositeToken = sign(7, fixture.CompositeUser.name)
    tables[fixture.tokenTable] = [tokenRecordRow(fixture.CompositeUser.name, { token: compositeToken, tokenable_id: 7 })]
    queries = []
    const withRecord = await guardFor(fixture.CompositeUser, Token).verify(compositeToken)
    expect(withRecord).toMatchObject({ id: 7, tenantId: 1 })
    expect(Token.saveCalls).toBe(1)
    expect(queries).toHaveLength(kind === 'none' ? 2 : 3)
    if (kind !== 'none') {
      expect(queries[2]!.sql).toContain('`user`.`id` = ?')
      expect(queries[2]!.sql).toContain('`user`.`tenantId` = ?')
    }

    if (kind !== 'none') {
      queries = []
      Token.saveCalls = 0
      const outsideToken = sign(8, fixture.CompositeUser.name)
      tables[fixture.tokenTable] = [tokenRecordRow(fixture.CompositeUser.name, { token: outsideToken, tokenable_id: 8 })]
      const withRecordOutside = await guardFor(fixture.CompositeUser, Token).verify(outsideToken)
      expect(withRecordOutside).toBe(false)
      expect(Token.saveCalls).toBe(0)
      expect(queries).toHaveLength(3)
    }
  })

  it('answers false without an extra query when the loaded row has no complete composite key', async () => {
    const fixture = fixtures.find((candidate) => candidate.kind === 'where')!
    tables = {
      scope_team: [{ id: 1, name: 'core' }],
      [fixture.compositeTable]: [
        { id: 7, email: 'ada@example.com', active: true, teamId: 1, deletedAt: null, password: passwordHash },
      ],
    }
    queries = []
    expect(await guardFor(fixture.CompositeUser).verify(sign(7, fixture.CompositeUser.name))).toBe(false)
    expect(queries).toHaveLength(1)

    const Token = fixture.Token
    Token.saveCalls = 0
    const token = sign(7, fixture.CompositeUser.name)
    tables[fixture.tokenTable] = [tokenRecordRow(fixture.CompositeUser.name, { token, tokenable_id: 7 })]
    queries = []
    expect(await guardFor(fixture.CompositeUser, Token).verify(token)).toBe(false)
    expect(Token.saveCalls).toBe(0)
    expect(queries).toHaveLength(2)
  })

  it.each(scopeKinds)('does not rehash a 0.5 sha256 hash outside the scope for %s', async (kind) => {
    const fixture = fixtures.find((candidate) => candidate.kind === kind)!
    seed(fixture, [
      userRow({ password: SHA256_SECRET }),
      userRow({ id: 8, tenantId: 2, email: 'bob@example.com', active: false, teamId: 2, password: SHA256_SECRET }),
    ])
    const check = vi.spyOn(Hasher.prototype, 'checkAsync')
    const make = vi.spyOn(Hasher.prototype, 'makeAsync')

    queries = []
    const rehashed = await attemptAs(fixture.User, { email: 'ada@example.com', password: 'secret' })
    expect(rehashed).toMatchObject({ id: 7 })
    expect(queries.some((query) => query.sql.trimStart().startsWith('UPDATE'))).toBe(true)
    expect(make.mock.calls).toContainEqual(['secret'])

    queries = []
    check.mockClear()
    make.mockClear()
    const email = kind === 'none' ? 'nobody@example.com' : 'bob@example.com'
    const refused = await attemptAs(fixture.User, { email, password: 'secret' })
    expect(refused).toBeNull()
    expect(queries).toHaveLength(1)
    expect(queries.some((query) => query.sql.trimStart().startsWith('UPDATE'))).toBe(false)
    expect(make.mock.calls.filter(([value]) => value === 'secret')).toEqual([])
    expect(check).toHaveBeenCalledTimes(1)
  })

  it('keeps withDeleted() and selects the model sets on its query builder', async () => {
    const deletedAt = new Date()
    tables = {
      scope_team: [{ id: 1, name: 'core' }],
      scope_user_with_deleted: [
        userRow({ id: 10, email: 'gone@example.com', active: true, deletedAt }),
      ],
      scope_user_select: [userRow()],
    }
    queries = []
    const withDeleted = await attemptAs(WithDeletedUser, { email: 'gone@example.com', password: 'secret' })
    expect(withDeleted).toMatchObject({ id: 10, email: 'gone@example.com' })
    expect(queries).toHaveLength(1)
    expect(queries[0]!.sql).not.toContain('deletedAt IS NULL')
    expect(queries[0]!.sql).toContain('(tenantId = ?) AND `user`.`email` = ?')

    queries = []
    const selected = await attemptAs(SelectUser, { email: 'ada@example.com', password: 'secret' })
    expect(selected).toMatchObject({ id: 7 })
    expect(queries).toHaveLength(1)
    expect(queries[0]!.sql).toContain('`user`.`id` AS `user_id`')
    expect(queries[0]!.sql).toContain('`user`.`password` AS `user_password`')
    expect(queries[0]!.sql.slice(queries[0]!.sql.indexOf('SELECT'), queries[0]!.sql.indexOf(' FROM '))).not.toContain('user_email')
  })

  it('passes the token model the alias TypeORM uses by default, keeping its SQL the same', async () => {
    const fixture = fixtures.find((candidate) => candidate.kind === 'none')!
    const token = signUnique(7, fixture.User.name, 'default-alias')
    tables = {
      scope_team: [{ id: 1, name: 'core' }],
      [fixture.userTable]: [userRow()],
      [fixture.tokenTable]: [tokenRecordRow(fixture.User.name, { token, tokenable_id: 7 })],
    }
    const expectedSql = fixture.Token.createQueryBuilder()
      .where('token = :token and expires_at > :expires_at', { token, expires_at: new Date() })
      .getQueryAndParameters()[0]
    queries = []
    fixture.Token.saveCalls = 0
    const result = await guardFor(fixture.User, fixture.Token).verify(token)
    expect(result).toMatchObject({ id: 7, email: 'ada@example.com' })
    expect(fixture.Token.saveCalls).toBe(1)
    expect(queries).toHaveLength(2)
    expect(queries[0]!.sql).toBe(expectedSql)
    expect(queries[0]!.sql).toContain(`FROM \`${fixture.tokenTable}\` \`${fixture.Token.name}\``)
    expect(queries[0]!.parameters[0]).toBe(token)
  })

  it.each([
    ['the model', AliasTokenModel, 'scope_alias_token'],
    ['a parent class', AliasTokenChild, 'scope_alias_token_child'],
  ])('passes the default alias to a token model override that uses it on %s', async (_label, Token, tokenTable) => {
    const fixture = fixtures.find((candidate) => candidate.kind === 'none')!
    const liveToken = signUnique(7, fixture.User.name, `live-${Token.name}`)
    const revokedToken = signUnique(7, fixture.User.name, `revoked-${Token.name}`)
    tables = {
      scope_team: [{ id: 1, name: 'core' }],
      [fixture.userTable]: [userRow()],
      [tokenTable]: [
        tokenRecordRow(fixture.User.name, { token: liveToken, tokenable_id: 7, revoked: 0 }),
        tokenRecordRow(fixture.User.name, { token: revokedToken, tokenable_id: 7, revoked: 1 }),
      ],
    }
    Token.saveCalls = 0
    queries = []
    const live = await guardFor(fixture.User, Token).verify(liveToken)
    expect(live).toMatchObject({ id: 7, email: 'ada@example.com' })
    expect(Token.saveCalls).toBe(1)
    expect(queries).toHaveLength(2)
    expect(queries[0]!.sql).toContain(`FROM \`${tokenTable}\` \`${Token.name}\``)
    expect(queries[0]!.sql).toContain('`revoked` = 0')
    expect(queries[0]!.sql).not.toContain('undefined')

    Token.saveCalls = 0
    queries = []
    const revoked = await guardFor(fixture.User, Token).verify(revokedToken)
    expect(revoked).toBe(false)
    expect(Token.saveCalls).toBe(0)
    expect(queries).toHaveLength(1)
    expect(queries[0]!.sql).toContain('`revoked` = 0')
    expect(queries[0]!.sql).not.toContain('undefined')
  })
})
