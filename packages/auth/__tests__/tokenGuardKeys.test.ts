// A10 #464: TokenGuard.verify() loads the user through Model.find(id) with real primary-key metadata, so a numeric
// token id finds a string key, a decimal string finds a numeric key, an id that cannot fit is a miss before any query
// and a repository error still rejects.
import 'reflect-metadata'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import jsonwebtoken from 'jsonwebtoken'
import { DataSource, EntitySchema } from 'typeorm'
import { Model } from '@laratype/database'
import { Container, depsRegistry, Facade } from '@laratype/core'
import { ModelBindingRegistry } from '@laratype/support'
import { TokenGuard } from '../src'

const KEY = 'a10-token-guard-key'

class StringUser extends Model {
  declare id: string
  declare email: string
}

class NumericUser extends Model {
  declare id: number
  declare email: string
}

const stringUserSchema = new EntitySchema({
  name: 'StringUser',
  tableName: 'string_user',
  target: StringUser,
  columns: {
    id: { type: String, primary: true },
    email: { type: String },
  },
})

const numericUserSchema = new EntitySchema({
  name: 'NumericUser',
  tableName: 'numeric_user',
  target: NumericUser,
  columns: {
    id: { type: Number, primary: true },
    email: { type: String },
  },
})

interface Controls {
  lookups: Array<{ where?: Record<string, unknown> }>
  row: unknown
  error?: Error
}

const controls: Record<'StringUser' | 'NumericUser', Controls> = {
  StringUser: { lookups: [], row: null },
  NumericUser: { lookups: [], row: null },
}

const signToken = (id: unknown, type: 'StringUser' | 'NumericUser', guard = 'api') =>
  jsonwebtoken.sign({ guard, payload: { id, type } }, KEY)

const tokenRecord = (overrides: Record<string, unknown> = {}) => {
  const record: any = {
    token: 'stored.token',
    expires_at: new Date(Date.now() + 60_000),
    verification_type: 'jwt',
    tokenable_type: 'StringUser',
    tokenable_id: '7',
    save: vi.fn(),
    ...overrides,
  }
  const tokenModel = {
    createQueryBuilder: () => {
      const query = { where: () => query, getOne: async () => record }
      return query
    },
  }
  return { record, tokenModel }
}

const guardFor = (provider: typeof Model, tokenModel?: unknown) =>
  new TokenGuard('api', { provider, verification: 'jwt' } as any, tokenModel as any)

let dataSource: DataSource

beforeAll(async () => {
  dataSource = new DataSource({
    type: 'mysql',
    host: 'localhost',
    username: 'bench',
    database: 'bench',
    entities: [stringUserSchema, numericUserSchema],
    synchronize: false,
  })
  await (dataSource as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas()
  for (const ModelClass of [StringUser, NumericUser] as const) {
    const repository = dataSource.getRepository(ModelClass.name)
    const control = controls[ModelClass.name]
    const stub = {
      metadata: repository.metadata,
      manager: repository.manager,
      findOne: async (options: { where?: Record<string, unknown> }) => {
        control.lookups.push(options)
        if (control.error) throw control.error
        return control.row
      },
    }
    ;(ModelClass as unknown as { getRepository: () => unknown }).getRepository = () => stub
  }
})

beforeEach(() => {
  globalThis.__laratype_config = { key: KEY }
  for (const control of Object.values(controls)) {
    control.lookups.length = 0
    control.row = null
    delete control.error
  }
  const container = new Container({ deps: depsRegistry })
  const registry = new ModelBindingRegistry()
  registry.models = { StringUser, NumericUser }
  container.instance(ModelBindingRegistry, registry)
  Facade.setFacadeApplication(container)
})

afterEach(() => {
  Facade.setFacadeApplication(undefined)
})

afterAll(() => {
  delete (globalThis as { __laratype_config?: unknown }).__laratype_config
})

describe('TokenGuard.verify() primary-key lookup types (A10)', () => {
  it('looks a numeric token id up as String(id) on a string key (no token record)', async () => {
    controls.StringUser.row = Object.assign(new StringUser(), { id: '7', email: 'ada@example.test' })
    const guard = guardFor(StringUser)

    await expect(guard.verify(signToken(7, 'StringUser'))).resolves.toMatchObject({
      id: '7',
      email: 'ada@example.test',
    })
    expect(controls.StringUser.lookups).toHaveLength(1)
    expect(controls.StringUser.lookups[0]?.where).toEqual({ id: '7' })
  })

  it('tries find(id) first and retries find(String(id)) only after a null finite numeric id', async () => {
    const stringFind = vi.spyOn(StringUser, 'find')
    const numericFind = vi.spyOn(NumericUser, 'find')
    try {
      controls.NumericUser.row = Object.assign(new NumericUser(), { id: 7, email: 'grace@example.test' })
      await guardFor(NumericUser).verify(signToken(7, 'NumericUser'))
      expect(numericFind.mock.calls.map(([id]) => id)).toEqual([7])

      numericFind.mockClear()
      controls.NumericUser.row = Object.assign(new NumericUser(), { id: 7, email: 'grace@example.test' })
      await guardFor(NumericUser).verify(signToken('7', 'NumericUser'))
      expect(numericFind.mock.calls.map(([id]) => id)).toEqual(['7'])

      numericFind.mockClear()
      controls.NumericUser.row = null
      await expect(guardFor(NumericUser).verify(signToken(7, 'NumericUser'))).resolves.toBe(false)
      expect(numericFind.mock.calls.map(([id]) => id)).toEqual([7, '7'])

      controls.StringUser.row = Object.assign(new StringUser(), { id: '7', email: 'ada@example.test' })
      await guardFor(StringUser).verify(signToken(7, 'StringUser'))
      expect(stringFind.mock.calls.map(([id]) => id)).toEqual([7, '7'])
      expect(controls.StringUser.lookups).toHaveLength(1)
      expect(controls.StringUser.lookups[0]?.where).toEqual({ id: '7' })
    } finally {
      stringFind.mockRestore()
      numericFind.mockRestore()
    }
  })

  it('keeps a decimal string token id on a numeric key (no token record)', async () => {
    controls.NumericUser.row = Object.assign(new NumericUser(), { id: 7, email: 'grace@example.test' })
    const guard = guardFor(NumericUser)

    await expect(guard.verify(signToken('7', 'NumericUser'))).resolves.toMatchObject({
      id: 7,
      email: 'grace@example.test',
    })
    expect(controls.NumericUser.lookups).toHaveLength(1)
    expect(controls.NumericUser.lookups[0]?.where).toEqual({ id: '7' })
  })

  it('answers false with no query for an id that cannot fit a numeric key (no token record)', async () => {
    const guard = guardFor(NumericUser)

    for (const id of ['abc', { id: 7 }, true]) {
      await expect(guard.verify(signToken(id, 'NumericUser'))).resolves.toBe(false)
    }
    expect(controls.NumericUser.lookups).toEqual([])
  })

  it('rejects when the lookup query fails (no token record)', async () => {
    controls.NumericUser.error = new Error('database down')
    const guard = guardFor(NumericUser)

    await expect(guard.verify(signToken(7, 'NumericUser'))).rejects.toThrow('database down')
    expect(controls.NumericUser.lookups).toHaveLength(1)
  })

  it('looks a numeric tokenable_id up as String(id) on a string key (token record)', async () => {
    controls.StringUser.row = Object.assign(new StringUser(), { id: '7', email: 'ada@example.test' })
    const { record, tokenModel } = tokenRecord({ tokenable_type: 'StringUser', tokenable_id: 7 })
    const guard = guardFor(StringUser, tokenModel)

    await expect(guard.verify(signToken(7, 'StringUser'))).resolves.toMatchObject({
      id: '7',
      email: 'ada@example.test',
    })
    expect(controls.StringUser.lookups).toHaveLength(1)
    expect(controls.StringUser.lookups[0]?.where).toEqual({ id: '7' })
    expect(record.save).toHaveBeenCalledOnce()
    expect(record.last_used_at).toBeInstanceOf(Date)
  })

  it('keeps a decimal string tokenable_id on a numeric key (token record)', async () => {
    controls.NumericUser.row = Object.assign(new NumericUser(), { id: 7, email: 'grace@example.test' })
    const { record, tokenModel } = tokenRecord({ tokenable_type: 'NumericUser', tokenable_id: '7' })
    const guard = guardFor(NumericUser, tokenModel)

    await expect(guard.verify(signToken('7', 'NumericUser'))).resolves.toMatchObject({
      id: 7,
      email: 'grace@example.test',
    })
    expect(controls.NumericUser.lookups).toHaveLength(1)
    expect(controls.NumericUser.lookups[0]?.where).toEqual({ id: '7' })
    expect(record.save).toHaveBeenCalledOnce()
  })

  it('answers false with no query and no save for an id that cannot fit a numeric key (token record)', async () => {
    for (const id of ['abc', { id: 7 }, true]) {
      const { record, tokenModel } = tokenRecord({ tokenable_type: 'NumericUser', tokenable_id: id })
      const guard = guardFor(NumericUser, tokenModel)

      await expect(guard.verify(signToken('7', 'NumericUser'))).resolves.toBe(false)
      expect(record.save).not.toHaveBeenCalled()
    }
    expect(controls.NumericUser.lookups).toEqual([])
  })

  it('rejects and does not save the record when the lookup query fails (token record)', async () => {
    controls.NumericUser.error = new Error('database down')
    const { record, tokenModel } = tokenRecord({ tokenable_type: 'NumericUser', tokenable_id: 7 })
    const guard = guardFor(NumericUser, tokenModel)

    await expect(guard.verify(signToken(7, 'NumericUser'))).rejects.toThrow('database down')
    expect(controls.NumericUser.lookups).toHaveLength(1)
    expect(record.save).not.toHaveBeenCalled()
  })
})
