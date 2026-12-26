// A lookup keeps its own parameter values when the model's query brings in parameters of its own, at any depth.
// Real TypeORM metadata and query builders run the SQL on an in-memory node:sqlite database.
import 'reflect-metadata'
import { createRequire } from 'node:module'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import jsonwebtoken from 'jsonwebtoken'
import { BaseEntity, DataSource, EntitySchema, In, SelectQueryBuilder } from 'typeorm'
import { Model } from '@laratype/database'
import { Container, depsRegistry, Facade } from '@laratype/core'
import { Hasher, ModelBindingRegistry } from '@laratype/support'
import { TokenGuard } from '../src'

const KEY = 'login-scope-cte-key'
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')

/** The part of the `better-sqlite3` API TypeORM calls, over node:sqlite. */
class SqliteDatabase {
  private readonly db = new DatabaseSync(':memory:')
  exec(sql: string) {
    this.db.exec(sql)
  }
  pragma(source: string) {
    return this.db.prepare(`PRAGMA ${source}`).all()
  }
  prepare(sql: string) {
    const statement = this.db.prepare(sql)
    const bind = (values: unknown[]) => values.map((value) => (typeof value === 'boolean' ? Number(value) : value)) as any[]
    return {
      reader: statement.columns().length > 0,
      all: (...values: unknown[]) => statement.all(...bind(values)).map((row) => ({ ...row })),
      run: (...values: unknown[]) => statement.run(...bind(values)),
    }
  }
  close() {
    this.db.close()
  }
}

class CteTeam extends BaseEntity {
  declare id: number
  declare name: string
}

type Builder = SelectQueryBuilder<any>
type Scope = (qb: Builder) => Builder

/** The ids of the teams whose users may log in: team 1. */
const teams = (where: object = { id: 1 }): Builder =>
  CteTeam.getRepository().createQueryBuilder('team').select('team.id', 'id').where(where)

const namedTeams = (name: string, value = 1): Builder =>
  CteTeam.getRepository().createQueryBuilder('team').select('team.id', 'id').where(`team.id = :${name}`, { [name]: value })

const inAllowed: Scope = (qb) => qb.andWhere(`${qb.alias}.teamId IN (SELECT id FROM allowed)`)

const scopes: Record<string, Scope> = {
  cte: (qb) => inAllowed(qb.addCommonTableExpression(teams(), 'allowed')),
  twoCtes: (qb) =>
    inAllowed(qb.addCommonTableExpression(teams(), 'allowed').addCommonTableExpression(teams(), 'again')),
  cteWithSubQuery: (qb) =>
    inAllowed(qb.addCommonTableExpression(
      teams().andWhere((inner) => `team.id IN ${inner.subQuery().select('t.id').from(CteTeam, 't').where({ id: 1 }).getQuery()}`),
      'allowed',
    )),
  cteWithJoinedCte: (qb) =>
    inAllowed(qb.addCommonTableExpression(
      teams().innerJoin(
        (inner) => inner.addCommonTableExpression(teams(), 'deep').select('t.id', 'id').from(CteTeam, 't').where('t.id IN (SELECT id FROM deep)'),
        'joined',
        'joined.id = team.id',
      ),
      'allowed',
    )),
  cteNamedToken: (qb) => inAllowed(qb.addCommonTableExpression(namedTeams('token'), 'allowed')),
  cteNamedExpiry: (qb) => inAllowed(qb.addCommonTableExpression(namedTeams('expires_at'), 'allowed')),
  cteNamedGenerated: (qb) => inAllowed(qb.addCommonTableExpression(namedTeams('orm_param_0'), 'allowed')),
  cteWithPagedJoin: (qb) =>
    inAllowed(qb.addCommonTableExpression(teams(), 'allowed').leftJoin(CteTeam, 'other', 'other.id = 0').take(10)),
  join: (qb) =>
    qb.innerJoin(
      (inner) => inner.select('t.id', 'id').from(CteTeam, 't').where({ id: 1 }),
      'allowed',
      `allowed.id = ${qb.alias}.teamId`,
    ),
  whereSubQuery: (qb) =>
    qb.andWhere((inner) => `${qb.alias}.teamId IN ${inner.subQuery().select('t.id').from(CteTeam, 't').where({ id: 1 }).getQuery()}`),
  whereExists: (qb) => qb.andWhereExists(teams().andWhere(`team.id = ${qb.alias}.teamId`)),
  whereIn: (qb) => qb.andWhere({ teamId: In([1]) }),
  selectSubQuery: (qb) =>
    qb.addSelect((inner) => inner.select('t.id').from(CteTeam, 't').where({ id: 1 }), 'picked')
      .andWhere(`${qb.alias}.teamId = 1`),
}

interface Fixture {
  User: any
  Token: any
  userSchema: EntitySchema
  tokenSchema: EntitySchema
}

interface UserShape {
  composite?: boolean
  softDeletes?: boolean
}

const makeFixture = (name: string, scope: Scope, scoped: 'user' | 'token', shape: UserShape = {}): Fixture => {
  class User extends Model {}
  class Token extends Model {
    override async save(): Promise<this> {
      return this
    }
  }
  const userName = `CteUser_${name}_${scoped}`
  const tokenName = `CteToken_${name}_${scoped}`
  Object.defineProperty(User, 'name', { value: userName })
  Object.defineProperty(Token, 'name', { value: tokenName })
  const target: any = scoped === 'user' ? User : Token
  target.createQueryBuilder = function (alias?: string) {
    return scope(Model.createQueryBuilder.call(this, alias) as unknown as Builder)
  }
  return {
    User,
    Token,
    userSchema: new EntitySchema({
      name: userName,
      tableName: userName,
      target: User,
      columns: {
        id: { type: Number, primary: true },
        email: { type: String },
        nickname: { type: String, nullable: true },
        teamId: { type: Number, primary: shape.composite },
        password: { type: String, select: false },
        ...(shape.softDeletes ? { deletedAt: { type: Date, deleteDate: true, nullable: true } } : {}),
      },
    }),
    tokenSchema: new EntitySchema({
      name: tokenName,
      tableName: tokenName,
      target: Token,
      columns: {
        id: { type: Number, primary: true },
        token: { type: String },
        expires_at: { type: Date },
        verification_type: { type: String },
        tokenable_type: { type: String },
        tokenable_id: { type: Number },
        last_used_at: { type: Date, nullable: true },
        teamId: { type: Number },
      },
    }),
  }
}

const userScoped = Object.fromEntries(Object.entries(scopes).map(([name, scope]) => [name, makeFixture(name, scope, 'user')]))
const tokenScoped = Object.fromEntries(Object.entries(scopes).map(([name, scope]) => [name, makeFixture(name, scope, 'token')]))
const inTeam: Scope = (qb) => qb.where(`${qb.alias}.teamId = 1`)
const joined: Scope = (qb) => inTeam(qb).innerJoin(CteTeam, 'team', `team.id = ${qb.alias}.teamId`)

const checkedScopes: Record<string, [Scope, UserShape?]> = {
  // The override ignores the alias argument
  ownAlias: [(qb) => inTeam(CteTeam.getRepository().manager.connection
    .createQueryBuilder().select('member').from(qb.expressionMap.mainAlias!.target, 'member') as Builder)],
  aggregate: [(qb) => inTeam(qb).addSelect(`COUNT(${qb.alias}.id)`, 'total')],
  groupBy: [(qb) => inTeam(qb).groupBy(`${qb.alias}.teamId`)],
  softDeleted: [inTeam, { softDeletes: true }],
  withDeleted: [(qb) => inTeam(qb).withDeleted(), { softDeletes: true }],
  skip: [(qb) => inTeam(qb).skip(1)],
  skipWithJoin: [(qb) => joined(qb).skip(1)],
  takeNone: [(qb) => inTeam(qb).take(0)],
  takeNoneWithJoin: [(qb) => joined(qb).take(0)],
  take: [(qb) => inTeam(qb).take(10)],
  takeWithJoin: [(qb) => joined(qb).take(10)],
  compositeKey: [inTeam, { composite: true }],
}
const checked = Object.fromEntries(Object.entries(checkedScopes).map(
  ([name, [scope, shape]]) => [name, makeFixture(name, scope, 'user', shape)],
))
const ownWhere: Scope = (qb) => qb.where({ teamId: 1 })
const sharedNames: Record<string, Scope> = {
  ownAndCte: (qb) => ownWhere(qb).addCommonTableExpression(teams({ id: 2 }), 'allowed'),
  ownStringAndCte: (qb) =>
    qb.where(`${qb.alias}.teamId = :team`, { team: 1 }).addCommonTableExpression(namedTeams('team', 2), 'allowed'),
  twoCtes: (qb) => qb.addCommonTableExpression(teams(), 'allowed').addCommonTableExpression(teams({ id: 2 }), 'again'),
}
const sameValue: Scope = (qb) =>
  inAllowed(qb.where(`${qb.alias}.teamId = :team`, { team: 1 }).addCommonTableExpression(namedTeams('team'), 'allowed'))
const fixturesFor = (scoped: 'user' | 'token') => Object.fromEntries(
  Object.entries({ ...sharedNames, sameValue }).map(([name, scope]) => [name, makeFixture(`shared_${name}`, scope, scoped)]),
)
const sharedUser = fixturesFor('user')
const sharedToken = fixturesFor('token')
const plain = makeFixture('plain', (qb) => qb.where(`${qb.alias}.teamId = 1`), 'user')
const all = [userScoped, tokenScoped, checked, sharedUser, sharedToken, { plain }].flatMap((group) => Object.values(group))

let dataSource: DataSource
let passwordHash = ''

// User 1 and 3 are in scope (team 1), user 2 is not
const users = [
  { id: 1, teamId: 1, email: 'first@example.com' },
  { id: 2, teamId: 2, email: 'outside@example.com' },
  { id: 3, teamId: 1, email: 'third@example.com' },
]

beforeAll(async () => {
  passwordHash = new Hasher().make('secret')
  dataSource = new DataSource({
    type: 'better-sqlite3',
    database: ':memory:',
    driver: SqliteDatabase,
    entities: [
      new EntitySchema({
        name: 'CteTeam',
        tableName: 'cte_team',
        target: CteTeam,
        columns: { id: { type: Number, primary: true }, name: { type: String } },
      }),
      ...all.flatMap(({ userSchema, tokenSchema }) => [userSchema, tokenSchema]),
    ],
    synchronize: true,
  })
  await dataSource.initialize()
  CteTeam.useDataSource(dataSource)
  for (const { User, Token } of all) {
    User.useDataSource(dataSource)
    Token.useDataSource(dataSource)
  }
  await dataSource.getRepository(CteTeam).insert([{ id: 1, name: 'core' }, { id: 2, name: 'other' }])
  for (const { User } of all) {
    await dataSource.getRepository(User).insert(users.map((user) => ({ ...user, password: passwordHash })))
  }
  for (const { User } of [checked.softDeleted!, checked.withDeleted!]) {
    await dataSource.getRepository(User).softDelete(3)
  }
})

beforeEach(() => {
  globalThis.__laratype_config = { key: KEY }
  const container = new Container({ deps: depsRegistry })
  container.instance(Hasher, new Hasher())
  const registry = new ModelBindingRegistry()
  registry.models = Object.fromEntries(all.flatMap(({ User, Token }) => [[User.name, User], [Token.name, Token]])) as any
  container.instance(ModelBindingRegistry, registry)
  Facade.setFacadeApplication(container)
})

afterEach(() => {
  vi.restoreAllMocks()
  Facade.setFacadeApplication(undefined)
})

afterAll(async () => {
  delete (globalThis as { __laratype_config?: unknown }).__laratype_config
  await dataSource.destroy()
})

const guardFor = (provider: unknown, tokenModel?: unknown) =>
  new TokenGuard('api', { provider, verification: 'jwt' } as any, tokenModel as any)

const sign = (id: number, type: string) => jsonwebtoken.sign({ guard: 'api', payload: { id, type } }, KEY)

const verifyByRecord = async (fixture: Fixture, id: number, expiresIn = 60_000) => {
  const token = sign(id, fixture.User.name)
  const records = dataSource.getRepository(fixture.Token)
  await records.clear()
  await records.insert({
    id: 1,
    token,
    expires_at: new Date(Date.now() + expiresIn),
    verification_type: 'jwt',
    tokenable_type: fixture.User.name,
    tokenable_id: id,
    teamId: 1,
  })
  return guardFor(fixture.User, fixture.Token).verify(token)
}

describe.each(Object.keys(scopes))('login lookups with a model query scope: %s', (name) => {
  it('attempt() looks up the given values', async () => {
    const guard = guardFor(userScoped[name]!.User)
    for (const { id, email, teamId } of users) {
      const expected = teamId === 1 ? id : null
      expect((await guard.attempt({ email, password: 'secret' }) as any)?.id ?? null).toBe(expected)
      expect((await guard.attempt({ id, password: 'secret' }) as any)?.id ?? null).toBe(expected)
    }
  })

  it('verify() checks the scope of the user it returns', async () => {
    const { User } = userScoped[name]!
    for (const { id, teamId } of users) {
      const result: any = await guardFor(User).verify(sign(id, User.name))
      expect(result && result.id).toBe(teamId === 1 ? id : false)
    }
  })

  it('verify() looks up the given token record', async () => {
    const result: any = await verifyByRecord(tokenScoped[name]!, 3)
    expect(result && result.id).toBe(3)
    const { User, Token } = tokenScoped[name]!
    expect(await guardFor(User, Token).verify(sign(1, User.name))).toBe(false)
    expect(await verifyByRecord(tokenScoped[name]!, 3, -60_000)).toBe(false)
  })
})

describe('a model query with a data-modifying common table expression', () => {
  it.each(['insert', 'update', 'delete'])('refuses both lookups: %s', async (queryType) => {
    const { User } = userScoped.cte!
    const scoped = User.createQueryBuilder
    User.createQueryBuilder = function (alias?: string) {
      const qb = scoped.call(this, alias)
      qb.expressionMap.commonTableExpressions[0].queryBuilder.expressionMap.queryType = queryType
      return qb
    }
    try {
      const guard = guardFor(User)
      const refusal = 'insert, update or delete common table expression'
      await expect(guard.attempt({ id: 3, password: 'secret' })).rejects.toThrow(refusal)
      await expect(guard.verify(sign(3, User.name))).rejects.toThrow(refusal)
    } finally {
      User.createQueryBuilder = scoped
    }
  })
})

describe('the verify() scope check', () => {
  const answers = async ({ User }: Fixture) => {
    const out: boolean[] = []
    for (const { id } of users) out.push((await guardFor(User).verify(sign(id, User.name))) !== false)
    return out
  }

  // Answers for users 1 (in scope), 2 (out of scope) and 3 (in scope, soft-deleted in the softDeletes models)
  it.each([
    ['ownAlias', [true, false, true]],
    ['aggregate', [true, false, true]],
    ['groupBy', [true, false, true]],
    ['softDeleted', [true, false, false]],
    ['withDeleted', [true, false, false]],
    ['skip', [false, false, false]],
    ['skipWithJoin', [false, false, false]],
    ['takeNone', [false, false, false]],
    ['takeNoneWithJoin', [true, false, true]],
    ['take', [true, false, true]],
    ['takeWithJoin', [true, false, true]],
  ])('keeps the model query scope: %s', async (name, expected) => {
    expect(await answers(checked[name]!)).toEqual(expected)
  })

  it('refuses a composite-key model, which attempt() still logs in', async () => {
    const { User } = checked.compositeKey!
    await expect(guardFor(User).verify(sign(1, User.name))).rejects.toThrow('composite or embedded primary key')
    expect(await guardFor(User).attempt({ id: 1, password: 'secret' })).not.toBeNull()
    expect(await guardFor(User).attempt({ id: 2, password: 'secret' })).toBeNull()
  })

  it('lets attempt() reach a soft-deleted user only with withDeleted()', async () => {
    const credentials = { id: 3, password: 'secret' }
    expect(await guardFor(checked.softDeleted!.User).attempt(credentials)).toBeNull()
    expect(await guardFor(checked.withDeleted!.User).attempt(credentials)).not.toBeNull()
  })
})

describe('a model query whose conditions share a parameter name', () => {
  const refusal = 'two conditions share a parameter name'

  it.each(Object.keys(sharedNames))('refuses every lookup when the values differ: %s', async (name) => {
    const { User } = sharedUser[name]!
    const guard = guardFor(User)
    await expect(guard.attempt({ id: 1, password: 'secret' })).rejects.toThrow(refusal)
    await expect(guard.verify(sign(1, User.name))).rejects.toThrow(refusal)
    await expect(verifyByRecord(sharedToken[name]!, 1)).rejects.toThrow(refusal)
  })

  it('keeps one name with one value', async () => {
    const { User } = sharedUser.sameValue!
    expect(await guardFor(User).attempt({ id: 1, password: 'secret' })).not.toBeNull()
    expect(await guardFor(User).verify(sign(2, User.name))).toBe(false)
    expect(await verifyByRecord(sharedToken.sameValue!, 1)).not.toBe(false)
  })

  it('accepts distinct names on every lookup of the same model', async () => {
    const guard = guardFor(userScoped.cte!.User)
    expect(await guard.attempt({ id: 1, password: 'secret' })).not.toBeNull()
    expect(await guard.attempt({ id: 1, password: 'secret' })).not.toBeNull()
  })

  it('generates the SQL once for a model query without a common table expression', async () => {
    const getQuery = vi.spyOn(SelectQueryBuilder.prototype, 'getQuery')
    await guardFor(plain.User).attempt({ id: 1, password: 'secret' })
    expect(getQuery).toHaveBeenCalledTimes(1)
  })
})
