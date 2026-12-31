// A8 #350: every credential written through Model is hashed asynchronously, a request value can never be stored as a
// hash, only Hash.trusted() keeps a pre-hashed value, and findOneBy() refuses the credential column in every where form
import 'reflect-metadata'
import crypto from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Hash } from '@laratype/support'
import Model from '../src/eloquent/Model'

type Row = Record<string, any>

/** The slice of a typeorm repository the Model statics reach, over arrays in memory, so the test needs no database. */
const model = () => {
  const saved: Row[] = []
  const updates: [unknown, Row][] = []
  class User extends Model {
    id!: number
    email!: string
    password!: string
    static override readonly fillable = ['email', 'password']
  }
  const columns = (['id', 'email', 'password'] as const).map((propertyName) => ({
    propertyName,
    propertyPath: propertyName,
    databaseName: propertyName,
    type: propertyName === 'id' ? Number : String,
    transformer: undefined,
    relationMetadata: undefined,
    getEntityValue: (entity: Row | null | undefined) => entity?.[propertyName],
  }))
  const metadata = {
    target: User,
    targetName: 'User',
    columns,
    primaryColumns: [columns[0]],
    relations: [],
    connection: {
      driver: { options: { type: 'mysql' }, escape: (name: string) => `\`${name}\`` },
      entityMetadatas: [],
    },
    findColumnWithPropertyPathStrict: (path: string) => columns.find((column) => column.propertyPath === path),
    findColumnWithPropertyPath: (path: string) => columns.find((column) => column.propertyPath === path),
    findRelationWithPropertyPath: () => undefined,
    findEmbeddedWithPropertyPath: () => undefined,
  }
  const repository = {
    metadata,
    save: async (data: Row | Row[]) => {
      saved.push(...(Array.isArray(data) ? data : [data]))
      return data
    },
    createQueryBuilder: () => {
      const query: any = {
        update: () => query,
        set: (data: Row) => {
          query.data = data
          return query
        },
        where: (criteria: unknown) => {
          query.criteria = criteria
          return query
        },
        execute: async () => {
          updates.push([query.criteria, query.data])
          return {}
        },
      }
      return query
    },
  };
  (User as any).getRepository = () => repository
  return { User, saved, updates }
}

describe('Model password cast', () => {
  afterEach(() => vi.restoreAllMocks())

  it('hashes a plain password on save()', async () => {
    const { User, saved } = model()
    await User.save({ email: 'ada@example.com', password: 'secret' })
    expect(saved[0]!.password).toMatch(/^\$scrypt\$N=16384,r=8,p=1\$/)
    expect(Hash.check('secret', saved[0]!.password)).toBe(true)
  })

  it('hashes a hash-shaped password: request input never chooses the stored hash', async () => {
    const { User, saved } = model()
    // A client can submit a well-formed scrypt string; it must be the password, not the credential
    const submitted = Hash.make('chosen')
    await User.save({ email: 'ada@example.com', password: submitted })
    const stored = saved[0]!.password
    expect(stored).not.toBe(submitted)
    expect(Hash.isHashed(stored)).toBe(true)
    expect(Hash.check(submitted, stored)).toBe(true)
    expect(Hash.check('chosen', stored)).toBe(false)
  })

  it('hashes a hash-shaped password on update() and updateFor()', async () => {
    const { User, updates } = model()
    const submitted = Hash.make('chosen')
    await User.update({ email: 'ada@example.com' }, { password: submitted })
    const updated = updates[0]![1].password
    expect(updated).not.toBe(submitted)
    expect(Hash.check(submitted, updated)).toBe(true)

    const row: any = Object.assign(new User(), { id: 1, email: 'ada@example.com', password: 'old' })
    row.save = async () => row
    await User.updateFor(row, { password: submitted })
    expect(row.password).not.toBe(submitted)
    expect(Hash.check(submitted, row.password)).toBe(true)
  })

  it('stores a Hash.trusted() value as it is, and only for the credential column', async () => {
    const { User, saved, updates } = model()
    const hashed = Hash.make('seed')
    await User.save({ email: 'ada@example.com', password: Hash.trusted(hashed) })
    expect(saved[0]!.password).toBe(hashed)
    expect(Hash.check('seed', saved[0]!.password)).toBe(true)

    await User.update({ email: 'ada@example.com' }, { password: Hash.trusted(hashed) })
    expect(updates[0]![1].password).toBe(hashed)

    const row: any = Object.assign(new User(), { id: 1, email: 'ada@example.com', password: 'old' })
    row.save = async () => row
    await User.updateFor(row, { password: Hash.trusted(hashed) })
    expect(row.password).toBe(hashed)

    await expect(
      User.save({ email: Hash.trusted(hashed) as any, password: 'secret' }),
    ).rejects.toThrow('Hash.trusted() is only for the "password" column, not "email"')
    expect(saved).toHaveLength(1)
  })

  it('hashes a foreign-cost $scrypt$ value as a plain password', async () => {
    const { User, saved } = model()
    const [, , , salt, key] = Hash.make('secret').split('$')
    const value = `$scrypt$N=32768,r=8,p=1$${salt}$${key}`
    await User.save({ email: 'ada@example.com', password: value })
    expect(saved[0]!.password).not.toBe(value)
    expect(Hash.check(value, saved[0]!.password)).toBe(true)
  })

  it('refuses a non-string credential before the repository, with no partial write', async () => {
    const { User, saved, updates } = model()
    for (const value of [{}, 1, null, undefined, NaN, Infinity, { length: 1e9 }, [], Buffer.from('x')]) {
      await expect(User.save({ email: 'ada@example.com', password: value as any }))
        .rejects.toThrow('[@laratype/database] User credential cast: "password" takes a string or Hash.trusted(hash)')
    }
    await expect(User.update({ email: 'ada@example.com' }, { password: 1 as any }))
      .rejects.toThrow('credential cast')
    const row: any = Object.assign(new User(), { id: 1, email: 'ada@example.com', password: 'old' })
    row.save = async () => row
    await expect(User.updateFor(row, { password: 1 as any })).rejects.toThrow('credential cast')
    expect(saved).toEqual([])
    expect(updates).toEqual([])
    expect(row.password).toBe('old')
  })

  it('hashes an array sequentially and writes nothing when one item fails', async () => {
    const { User, saved } = model()
    const makeAsync = vi.spyOn(Hash, 'makeAsync')
    let active = 0
    let most = 0
    makeAsync.mockImplementation(async (value: string) => {
      active += 1
      most = Math.max(most, active)
      await new Promise((resolve) => setTimeout(resolve, 10))
      active -= 1
      return `hashed:${value}`
    })
    await User.save([
      { email: 'a@example.com', password: 'a' },
      { email: 'b@example.com', password: 'b' },
      { email: 'c@example.com', password: 'c' },
    ])
    expect(most).toBe(1)
    expect(saved.map((row) => row.password)).toEqual(['hashed:a', 'hashed:b', 'hashed:c'])

    saved.length = 0
    await expect(User.save([{ email: 'd@example.com', password: 'd' }, { email: 'e@example.com', password: 1 as any }]))
      .rejects.toThrow('credential cast')
    expect(saved).toEqual([])
  })

  it('hashes save(), update() and updateFor() off the event loop', async () => {
    const { User } = model()
    const syncScrypt = vi.spyOn(crypto, 'scryptSync')
    const syncMake = vi.spyOn(Hash, 'make')
    const makeAsync = vi.spyOn(Hash, 'makeAsync')
    const tick = new Promise((resolve) => setTimeout(resolve, 0))
    let settled = false
    const saving = User.save({ email: 'ada@example.com', password: 'secret' }).finally(() => {
      settled = true
    })
    await tick
    expect(settled).toBe(false)
    await saving
    await User.update({ email: 'ada@example.com' }, { password: 'secret' })
    const row: any = Object.assign(new User(), { id: 1, email: 'ada@example.com', password: 'old' })
    row.save = async () => row
    await User.updateFor(row, { password: 'secret' })
    expect(makeAsync).toHaveBeenCalledTimes(3)
    expect(syncScrypt).not.toHaveBeenCalled()
    expect(syncMake).not.toHaveBeenCalled()
  })

  it('hashes empty, very long, unicode and control-character passwords', async () => {
    const { User, saved } = model()
    const values = ['', 'a'.repeat(1024 * 1024), 'pässwörd', '\u0000\u0001', '\uD800']
    for (const value of values) {
      await User.save({ email: 'edge@example.com', password: value })
    }
    for (const [index, value] of values.entries()) {
      expect(Hash.check(value, saved[index]!.password)).toBe(true)
    }
  })

  it('casts only the fillable enumerable keys: __proto__ and a hidden password never reach the credential', async () => {
    const { User, saved } = model()
    // JSON.parse() makes __proto__ an own data key; it is not fillable, so it is dropped (and no prototype is polluted)
    await User.save(JSON.parse('{"email":"ada@example.com","password":"secret","__proto__":{"password":"evil"}}'))
    expect(Hash.check('secret', saved[0]!.password)).toBe(true)
    expect(({} as any).password).toBeUndefined()

    const hidden = { email: 'hidden@example.com' }
    Object.defineProperty(hidden, 'password', { value: 'secret', enumerable: false })
    await User.save(hidden)
    expect(saved[1]!.password).toBeUndefined()
  })

  it('hashes the credential column a model declares with static passwordField', async () => {
    const { User, saved } = model()
    class Account extends Model {
      id!: number
      email!: string
      pass!: string
      static override readonly fillable = ['email', 'pass']
      static override readonly passwordField = 'pass'
    }
    ;(Account as any).getRepository = (User as any).getRepository

    await Account.save({ email: 'ada@example.com', pass: 'secret' })
    expect(saved[0]!.pass).toMatch(/^\$scrypt\$N=16384,r=8,p=1\$/)
    expect(saved[0]!.password).toBeUndefined()
    expect(Hash.check('secret', saved[0]!.pass)).toBe(true)

    const hashed = Hash.make('seed')
    await Account.save({ email: 'seed@example.com', pass: Hash.trusted(hashed) })
    expect(saved[1]!.pass).toBe(hashed)
  })
})
