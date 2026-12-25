// A8 #350 follow-up round 2 and A9 #444: a nested entity in findOneBy() is matched by its primary key only, and every
// where shape that TypeORM would skip is refused before the query. Real TypeORM metadata (buildMetadatas(), no database)
// resolves the relations, and a repository stub records the where object the override hands to TypeORM.
import 'reflect-metadata'
import crypto from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { BaseEntity, DataSource, EntitySchema, Equal, IsNull, Not } from 'typeorm'
import { Hash, Hasher } from '@laratype/support'
import Model from '../src/eloquent/Model'

class PkUser extends Model {
  declare id: number
  declare email: string
  declare password: string | null
  declare resetToken: string | null
  declare avatar: Uint8Array | null
  declare meta: unknown
  declare amount: unknown
  declare createdAt: Date | null
}

class PkPost extends Model {
  declare id: number
  declare title: string
  declare ownerId: number | null
  declare author: PkUser
}

class PkComment extends Model {
  declare id: number
  declare post: PkPost
}

class PkTag extends BaseEntity {
  declare id: number
  declare label: string
  declare owner: PkUser
}

class PkNote extends Model {
  declare id: number
  declare tag: PkTag
}

class PkTranslation extends Model {
  declare id: number
  declare locale: string
  declare text: string
}

class PkArticle extends Model {
  declare id: number
  declare translation: PkTranslation
}

class PkSecretUser extends Model {
  static override readonly passwordField = 'secret'
  declare id: number
  declare email: string
  declare secret: string
}

class PkSecretPost extends Model {
  declare id: number
  declare author: PkSecretUser
}

/** A class outside the Model hierarchy, standing in for a second copy of the package. */
class ForeignAuthor {
  declare id: number
  declare name: string
}

class PkForeignPost extends Model {
  declare id: number
  declare author: ForeignAuthor
}

class PkNode extends Model {
  declare id: number
  declare label: string
  declare parent: PkNode | null
}

class PkAudit {
  declare label: string
  declare author: PkUser
}

class PkAuditedPost extends Model {
  declare id: number
  declare audit: PkAudit
}

const userSchema = new EntitySchema({
  name: 'PkUser',
  target: PkUser,
  columns: {
    id: { type: Number, primary: true },
    email: { type: String },
    password: { type: String, nullable: true },
    resetToken: { type: String, nullable: true },
    avatar: { type: 'blob', nullable: true },
    meta: { type: 'simple-json', nullable: true },
    amount: {
      type: 'decimal',
      nullable: true,
      transformer: { to: (value: unknown) => value, from: (value: unknown) => value },
    },
    createdAt: { type: 'datetime', nullable: true },
  },
})

const postSchema = new EntitySchema({
  name: 'PkPost',
  target: PkPost,
  columns: {
    id: { type: Number, primary: true },
    title: { type: String, nullable: true },
    ownerId: { type: Number, nullable: true },
  },
  relations: {
    author: { type: 'many-to-one', target: 'PkUser', joinColumn: { name: 'authorId', referencedColumnName: 'id' } },
  },
})

const commentSchema = new EntitySchema({
  name: 'PkComment',
  target: PkComment,
  columns: {
    id: { type: Number, primary: true },
  },
  relations: {
    post: { type: 'many-to-one', target: 'PkPost', joinColumn: { name: 'postId', referencedColumnName: 'id' } },
  },
})

const tagSchema = new EntitySchema({
  name: 'PkTag',
  target: PkTag,
  columns: {
    id: { type: Number, primary: true },
    label: { type: String, nullable: true },
  },
  relations: {
    owner: { type: 'many-to-one', target: 'PkUser', joinColumn: { name: 'ownerId', referencedColumnName: 'id' } },
  },
})

const noteSchema = new EntitySchema({
  name: 'PkNote',
  target: PkNote,
  columns: {
    id: { type: Number, primary: true },
  },
  relations: {
    tag: { type: 'many-to-one', target: 'PkTag', joinColumn: { name: 'tagId', referencedColumnName: 'id' } },
  },
})

const translationSchema = new EntitySchema({
  name: 'PkTranslation',
  target: PkTranslation,
  columns: {
    id: { type: Number, primary: true },
    locale: { type: String, primary: true },
    text: { type: String, nullable: true },
  },
})

const articleSchema = new EntitySchema({
  name: 'PkArticle',
  target: PkArticle,
  columns: {
    id: { type: Number, primary: true },
  },
  relations: {
    translation: {
      type: 'many-to-one',
      target: 'PkTranslation',
      joinColumn: [
        { name: 'translationId', referencedColumnName: 'id' },
        { name: 'translationLocale', referencedColumnName: 'locale' },
      ],
    },
  },
})

const secretUserSchema = new EntitySchema({
  name: 'PkSecretUser',
  target: PkSecretUser,
  columns: {
    id: { type: Number, primary: true },
    email: { type: String },
    secret: { type: String },
  },
})

const secretPostSchema = new EntitySchema({
  name: 'PkSecretPost',
  target: PkSecretPost,
  columns: {
    id: { type: Number, primary: true },
  },
  relations: {
    author: {
      type: 'many-to-one',
      target: 'PkSecretUser',
      joinColumn: { name: 'secretAuthorId', referencedColumnName: 'id' },
    },
  },
})

const foreignAuthorSchema = new EntitySchema({
  name: 'ForeignAuthor',
  target: ForeignAuthor,
  columns: {
    id: { type: Number, primary: true },
    name: { type: String, nullable: true },
  },
})

const foreignPostSchema = new EntitySchema({
  name: 'PkForeignPost',
  target: PkForeignPost,
  columns: {
    id: { type: Number, primary: true },
  },
  relations: {
    author: {
      type: 'many-to-one',
      target: 'ForeignAuthor',
      joinColumn: { name: 'foreignAuthorId', referencedColumnName: 'id' },
    },
  },
})

const nodeSchema = new EntitySchema({
  name: 'PkNode',
  target: PkNode,
  columns: {
    id: { type: Number, primary: true },
    label: { type: String, nullable: true },
  },
  relations: {
    parent: { type: 'many-to-one', target: 'PkNode', joinColumn: { name: 'parentId', referencedColumnName: 'id' } },
  },
})

const auditSchema = new EntitySchema({
  name: 'PkAudit',
  columns: {
    label: { type: String, nullable: true },
  },
  relations: {
    author: {
      type: 'many-to-one',
      target: 'PkUser',
      joinColumn: { name: 'auditAuthorId', referencedColumnName: 'id' },
    },
  },
})

const auditedPostSchema = new EntitySchema({
  name: 'PkAuditedPost',
  target: PkAuditedPost,
  columns: {
    id: { type: Number, primary: true },
  },
  embeddeds: {
    audit: { schema: auditSchema, prefix: 'audit' },
  },
})

const passwordMessage = 'findOneBy() cannot look a user up by password'
const keyMessage =
  '[@laratype/database] findOneBy() takes a nested entity only by its primary key: save or load it first'

interface Lookup {
  readonly entity: string
  readonly where: unknown
}

const lookups: Lookup[] = []
let dataSource: DataSource

/** Records the where the override hands to TypeORM, with the entity's real metadata behind it. */
const lastWhere = (entity: string): unknown => {
  const lookup = lookups.at(-1)
  expect(lookup?.entity).toBe(entity)
  return lookup?.where
}

/** A plain where nested `levels` containers deep (the root counts as one). */
const nestedWhere = (levels: number): Record<string, unknown> => {
  let where: Record<string, unknown> = { id: 1 }
  for (let depth = 1; depth < levels; depth += 1) where = { a: where }
  return where
}

beforeAll(async () => {
  dataSource = new DataSource({
    type: 'mysql',
    host: 'localhost',
    username: 'bench',
    database: 'bench',
    entities: [
      userSchema,
      postSchema,
      commentSchema,
      tagSchema,
      noteSchema,
      translationSchema,
      articleSchema,
      secretUserSchema,
      secretPostSchema,
      foreignAuthorSchema,
      foreignPostSchema,
      nodeSchema,
      auditedPostSchema,
    ],
    synchronize: false,
  })
  // No connect: buildMetadatas() gives the entities their primary-column and relation metadata
  await (dataSource as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas()
  const entities = [
    PkUser,
    PkPost,
    PkComment,
    PkTag,
    PkNote,
    PkTranslation,
    PkArticle,
    PkSecretUser,
    PkSecretPost,
    ForeignAuthor,
    PkForeignPost,
    PkNode,
    PkAuditedPost,
  ] as const
  for (const entity of entities) {
    const target = entity as unknown as { new (): object; readonly name: string; getRepository: () => unknown }
    target.getRepository = () => ({
      metadata: dataSource.getMetadata(entity as never),
      create: (data: unknown) => Object.assign(new target(), data),
      findOneBy: async (where: unknown) => {
        lookups.push({ entity: target.name, where })
        return null
      },
    })
  }
})

beforeEach(() => {
  lookups.length = 0
})

afterAll(async () => {
  if (dataSource?.isInitialized) await dataSource.destroy()
})

describe('Model.findOneBy() where rules (A8 and A9)', () => {
  it('refuses an unsaved entity with a hash-shaped password: no primary key', async () => {
    const author = PkUser.create({
      email: 'ada@example.com',
      password: crypto.createHash('sha256').update('guess').digest('hex'),
    })
    await expect(PkPost.findOneBy({ author } as never)).rejects.toThrow(keyMessage)
    expect(lookups).toEqual([])
  })

  it('refuses an unsaved entity that carries another column, such as a reset token', async () => {
    const author = PkUser.create({ resetToken: 'guess' })
    await expect(PkPost.findOneBy({ author } as never)).rejects.toThrow(keyMessage)
    expect(lookups).toEqual([])
  })

  it('rewrites a loaded parent to its primary key, without descending into its relations', async () => {
    const author = Object.assign(new PkUser(), { id: 9, password: 'hunter2' })
    const post = Object.assign(new PkPost(), { id: 7, author })
    await expect(PkComment.findOneBy({ post } as never)).resolves.toBeNull()
    expect(lastWhere('PkComment')).toEqual({ post: { id: 7 } })
  })

  it('rewrites a plain TypeORM BaseEntity carrier to its primary key', async () => {
    const owner = Object.assign(new PkUser(), { password: 'hunter2' })
    const tag = Object.assign(new PkTag(), { id: 3, owner })
    await expect(PkNote.findOneBy({ tag } as never)).resolves.toBeNull()
    expect(lastWhere('PkNote')).toEqual({ tag: { id: 3 } })
  })

  it('refuses an entity without a full primitive primary key', async () => {
    const cases: readonly unknown[] = [
      PkUser.create({}),
      Object.assign(PkUser.create({}), { id: undefined }),
      Object.assign(PkUser.create({}), { id: null }),
      Object.assign(new PkUser(), { id: { value: 1 } }),
      Object.assign(new PkUser(), { id: [1] }),
      Object.assign(new PkUser(), { id: NaN }),
      Object.assign(new PkUser(), { id: Infinity }),
      Object.assign(new PkUser(), { id: { length: 1e9 } }),
    ]
    for (const author of cases) {
      await expect(PkPost.findOneBy({ author } as never)).rejects.toThrow(keyMessage)
    }
    expect(lookups).toEqual([])
  })

  it('accepts long and unicode primary-key strings', async () => {
    for (const id of ['x'.repeat(4096), 'pässwörd']) {
      const author = Object.assign(new PkUser(), { id })
      await expect(PkPost.findOneBy({ author } as never)).resolves.toBeNull()
      expect(lastWhere('PkPost')).toEqual({ author: { id } })
    }
  })

  it('keeps every leaf of a composite primary key, and refuses a partial one', async () => {
    const translation = Object.assign(new PkTranslation(), { id: 1, locale: 'en' })
    await expect(PkArticle.findOneBy({ translation } as never)).resolves.toBeNull()
    expect(lastWhere('PkArticle')).toEqual({ translation: { id: 1, locale: 'en' } })

    const partial: unknown = Object.assign(new PkTranslation(), { id: 1 })
    await expect(PkArticle.findOneBy({ translation: partial } as never)).rejects.toThrow(keyMessage)
  })

  it('leaves a FindOperator value untouched', async () => {
    const equal = Equal(5)
    await expect(PkPost.findOneBy({ id: equal } as never)).resolves.toBeNull()
    const where = lastWhere('PkPost') as { id: unknown }
    expect(where.id).toBe(equal)
  })

  it('resolves a loaded user with a 0.5 sha256 hash through its primary key', async () => {
    const author = Object.assign(new PkUser(), {
      id: 7,
      password: crypto.createHash('sha256').update('legacy').digest('hex'),
    })
    await expect(PkPost.findOneBy({ author } as never)).resolves.toBeNull()
    expect(lastWhere('PkPost')).toEqual({ author: { id: 7 } })
  })

  it('resolves a custom-Hasher hash through its primary key (isHashed() is not consulted)', async () => {
    class RejectingHasher extends Hasher {
      override isHashed(): boolean {
        return false
      }
    }
    const restore = Hash.fake(new RejectingHasher())
    try {
      const author = Object.assign(new PkUser(), { id: 8, password: 'not-this-hashers-format' })
      await expect(PkPost.findOneBy({ author } as never)).resolves.toBeNull()
      expect(lastWhere('PkPost')).toEqual({ author: { id: 8 } })
    } finally {
      restore()
    }
  })

  it('rewrites an entity class outside the Model hierarchy to its primary key', async () => {
    const author = Object.assign(new ForeignAuthor(), { id: 11, name: 'ada' })
    await expect(PkForeignPost.findOneBy({ author } as never)).resolves.toBeNull()
    expect(lastWhere('PkForeignPost')).toEqual({ author: { id: 11 } })
  })

  it('terminates on an entity whose relation points back to itself', async () => {
    const node = Object.assign(new PkNode(), { id: 1 })
    node.parent = node
    await expect(PkNode.findOneBy({ parent: node } as never)).resolves.toBeNull()
    expect(lastWhere('PkNode')).toEqual({ parent: { id: 1 } })
  })

  it('checks a plain relation object against the target model credential field', async () => {
    await expect(PkSecretPost.findOneBy({ author: { secret: 'x' } } as never)).rejects.toThrow(passwordMessage)
    // A plain BaseEntity target has no static passwordField: the default is "password"
    await expect(PkNote.findOneBy({ tag: { password: 'x' } } as never)).rejects.toThrow(passwordMessage)
    // The outer model's own static passwordField is checked too
    await expect(PkSecretUser.findOneBy({ secret: 'x' } as never)).rejects.toThrow(passwordMessage)
    await expect(PkSecretUser.findOneBy([{ secret: 'x' }] as never)).rejects.toThrow(passwordMessage)
    expect(lookups).toEqual([])
  })

  it('rewrites a nested entity inside a plain relation object', async () => {
    const author = Object.assign(new PkUser(), { id: 5, password: 'hunter2' })
    const post = Object.assign(new PkPost(), { id: 7 })
    await expect(PkComment.findOneBy({ post: { author } } as never)).resolves.toBeNull()
    expect(lastWhere('PkComment')).toEqual({ post: { author: { id: 5 } } })
    // The same, through a loaded parent whose relation name sits under a plain where object
    await expect(PkComment.findOneBy({ post } as never)).resolves.toBeNull()
    expect(lastWhere('PkComment')).toEqual({ post: { id: 7 } })
  })

  it('keeps the credential walk on plain and class-instance where containers', async () => {
    class Where {
      email = 'ada@example.com'
      password = 'secret'
    }
    class Criteria {
      author = { email: 'ada@example.com', password: 'secret' }
    }
    await expect(PkUser.findOneBy(new Where() as never)).rejects.toThrow(passwordMessage)
    await expect(PkPost.findOneBy(new Criteria() as never)).rejects.toThrow(passwordMessage)
    await expect(PkUser.findOneBy([new Where()] as never)).rejects.toThrow(passwordMessage)
    expect(lookups).toEqual([])
  })

  it('walks a class-instance container on a non-relation key', async () => {
    class CredentialWhere {
      email = 'ada@example.com'
      password = 'secret'
    }
    await expect(PkUser.findOneBy({ credentials: new CredentialWhere() } as never)).rejects.toThrow(passwordMessage)

    class QueryContainer {
      id = 7
    }
    await expect(PkUser.findOneBy({ credentials: new QueryContainer() } as never)).resolves.toBeNull()
    expect(lastWhere('PkUser')).toEqual({ credentials: { id: 7 } })
  })

  it('passes a value-type object on a transformer or json column key through unchanged', async () => {
    const avatar = new Uint8Array([1, 2])
    await expect(PkUser.findOneBy({ avatar } as never)).resolves.toBeNull()
    expect((lastWhere('PkUser') as { avatar: unknown }).avatar).toBe(avatar)

    const meta = { nested: { id: 1 } }
    await expect(PkUser.findOneBy({ meta } as never)).resolves.toBeNull()
    expect((lastWhere('PkUser') as { meta: unknown }).meta).toBe(meta)

    const map = new Map([['a', 1]])
    await expect(PkUser.findOneBy({ meta: map } as never)).resolves.toBeNull()
    expect((lastWhere('PkUser') as { meta: unknown }).meta).toBe(map)

    const set = new Set([1])
    await expect(PkUser.findOneBy({ meta: set } as never)).resolves.toBeNull()
    expect((lastWhere('PkUser') as { meta: unknown }).meta).toBe(set)

    class Decimal {
      constructor(readonly value: string) {}
    }
    const decimal = new Decimal('1.5')
    await expect(PkUser.findOneBy({ amount: decimal } as never)).resolves.toBeNull()
    expect((lastWhere('PkUser') as { amount: unknown }).amount).toBe(decimal)

    const date = new Date('2026-01-01T00:00:00.000Z')
    await expect(PkUser.findOneBy({ createdAt: date } as never)).resolves.toBeNull()
    expect((lastWhere('PkUser') as { createdAt: unknown }).createdAt).toBe(date)

    const buffer = Buffer.from('x')
    await expect(PkUser.findOneBy({ avatar: buffer } as never)).resolves.toBeNull()
    expect((lastWhere('PkUser') as { avatar: unknown }).avatar).toBe(buffer)
  })

  it('refuses a non-primitive value on a plain scalar column', async () => {
    for (const ownerId of [{ id: 1 }, { a: { b: 1 } }]) {
      await expect(PkPost.findOneBy({ ownerId } as never)).rejects.toThrow(
        '`ownerId` is a column, not a relation: pass the column value, not an object',
      )
    }
    expect(lookups).toEqual([])
  })

  it('refuses an entity on a column key and keys a relation key', async () => {
    const user = Object.assign(new PkUser(), { id: 1, resetToken: 'g' })
    await expect(PkPost.findOneBy({ ownerId: user } as never)).rejects.toThrow(
      '`ownerId` is a column, not a relation: pass the key value, not an entity',
    )
    await expect(PkPost.findOneBy({ author: user } as never)).resolves.toBeNull()
    expect(lastWhere('PkPost')).toEqual({ author: { id: 1 } })
  })

  it('refuses a credential key nested in a value on a column key', async () => {
    class Payload {
      nested = { password: 'secret' }
    }
    await expect(PkUser.findOneBy({ meta: new Payload() } as never)).rejects.toThrow(passwordMessage)
    class CredentialPayload {
      password = 'secret'
    }
    await expect(PkUser.findOneBy({ meta: new CredentialPayload() } as never)).rejects.toThrow(passwordMessage)
  })

  it('passes an array on a transformer column through with every element', async () => {
    class Decimal {
      constructor(readonly value: string) {}
    }
    const date = new Date(0)
    const decimal = new Decimal('1.5')
    const amounts = [date, decimal]
    await expect(PkUser.findOneBy({ amount: amounts } as never)).resolves.toBeNull()
    const where = lastWhere('PkUser') as { amount: unknown[] }
    expect(where.amount).toBe(amounts)
    expect(where.amount[0]).toBe(date)
    expect(where.amount[1]).toBe(decimal)
  })

  it('passes an array on a json column through with every object element', async () => {
    const entries = [{ label: 'first' }, { label: 'second' }]
    await expect(PkUser.findOneBy({ meta: entries } as never)).resolves.toBeNull()
    const where = lastWhere('PkUser') as { meta: unknown[] }
    expect(where.meta).toBe(entries)
    expect(where.meta[0]).toBe(entries[0])
    expect(where.meta[1]).toBe(entries[1])
  })

  it('treats a json or transformer object value as one condition, not a nested where', async () => {
    const meta = { nested: null, list: [null] }
    await expect(PkUser.findOneBy({ meta } as never)).resolves.toBeNull()
    expect((lastWhere('PkUser') as { meta: unknown }).meta).toBe(meta)

    const empty = {}
    await expect(PkUser.findOneBy({ meta: empty } as never)).resolves.toBeNull()
    expect((lastWhere('PkUser') as { meta: unknown }).meta).toBe(empty)

    const array = [null, { id: 1 }]
    await expect(PkUser.findOneBy({ meta: array } as never)).resolves.toBeNull()
    expect((lastWhere('PkUser') as { meta: unknown }).meta).toBe(array)

    await expect(PkPost.findOneBy({ author: { meta } } as never)).resolves.toBeNull()
    expect(lastWhere('PkPost')).toEqual({ author: { meta } })

    const amount = { value: null }
    await expect(PkUser.findOneBy({ amount } as never)).resolves.toBeNull()
    expect((lastWhere('PkUser') as { amount: unknown }).amount).toBe(amount)
  })

  it('refuses a credential key inside an array on a json column', async () => {
    await expect(PkUser.findOneBy({ meta: [{ password: 'secret' }] } as never)).rejects.toThrow(passwordMessage)
    expect(lookups).toEqual([])
  })

  it('refuses a credential key added to a typed array on a json column', async () => {
    const view = Object.assign(new Uint8Array(1), { password: 'x' })
    await expect(PkUser.findOneBy({ meta: view } as never)).rejects.toThrow(passwordMessage)
    expect(lookups).toEqual([])
  })

  it('walks a class-instance embedded value', async () => {
    class CredentialAudit {
      password = 'secret'
    }
    await expect(PkAuditedPost.findOneBy({ audit: new CredentialAudit() } as never)).rejects.toThrow(passwordMessage)

    const user = Object.assign(new PkUser(), { id: 1 })
    class AuditContainer {
      author = user
    }
    await expect(PkAuditedPost.findOneBy({ audit: new AuditContainer() } as never)).resolves.toBeNull()
    expect(lastWhere('PkAuditedPost')).toEqual({ audit: { author: { id: 1 } } })
  })

  it('reduces a relation inside an embedded to its primary key', async () => {
    const user = Object.assign(new PkUser(), { id: 1, resetToken: 'g' })
    await expect(PkAuditedPost.findOneBy({ audit: { author: user } } as never)).resolves.toBeNull()
    expect(lastWhere('PkAuditedPost')).toEqual({ audit: { author: { id: 1 } } })
    expect(JSON.stringify(lastWhere('PkAuditedPost'))).not.toContain('resetToken')
  })

  it('refuses an embedded relation entity without a full primary key', async () => {
    const user = Object.assign(new PkUser(), { resetToken: 'g' })
    await expect(PkAuditedPost.findOneBy({ audit: { author: user } } as never)).rejects.toThrow(keyMessage)
  })

  it('refuses a JSON __proto__ credential container and a non-enumerable credential key', async () => {
    await expect(PkUser.findOneBy(JSON.parse('{"__proto__":{"password":"secret"}}') as never)).rejects.toThrow(
      passwordMessage,
    )
    expect(({} as { password?: string }).password).toBeUndefined()
    const hidden: { email: string; password?: string } = { email: 'ada@example.com' }
    Object.defineProperty(hidden, 'password', { value: 'secret', enumerable: false })
    await expect(PkUser.findOneBy(hidden as never)).rejects.toThrow(passwordMessage)
  })

  it('still refuses a loaded entity passed as the top-level where', async () => {
    const loaded = Object.assign(new PkUser(), { id: 1, email: 'ada@example.com', password: Hash.make('loaded') })
    await expect(PkUser.findOneBy(loaded as never)).rejects.toThrow(passwordMessage)
    expect(lookups).toEqual([])
  })

  it('does not walk a non-plain where value, such as a large Buffer', async () => {
    const email = Buffer.alloc(1024 * 1024)
    await expect(PkUser.findOneBy({ email } as never)).resolves.toBeNull()
    expect((lastWhere('PkUser') as { email: unknown }).email).toBe(email)
  })

  it('refuses a root where that sets no condition', async () => {
    const empty = '[@laratype/database] findOneBy() takes at least one condition: an empty where matches any row'
    for (const where of [undefined, null, {}] as const) {
      await expect(PkUser.findOneBy(where as never)).rejects.toThrow(empty)
    }
    await expect(PkUser.findOneBy([] as never)).rejects.toThrow(empty)
    for (const where of [42, 'ada'] as const) {
      await expect(PkUser.findOneBy(where as never)).rejects.toThrow(
        '[@laratype/database] findOneBy() takes a where object, got',
      )
    }
    expect(lookups).toEqual([])
  })

  it('refuses a root array element that is not a where object', async () => {
    for (const where of [[true], [0], ['ada'], [['id']]] as const) {
      await expect(PkUser.findOneBy(where as never)).rejects.toThrow(
        '[@laratype/database] findOneBy() takes a where object at "[0]", got',
      )
    }
    await expect(PkUser.findOneBy([null] as never)).rejects.toThrow(
      '[@laratype/database] findOneBy() cannot filter "[0]" with null',
    )
    await expect(PkUser.findOneBy([undefined] as never)).rejects.toThrow(
      '[@laratype/database] findOneBy() cannot filter "[0]" with undefined',
    )
    expect(lookups).toEqual([])
  })

  it('never mutates the caller where, in the object and array forms', async () => {
    const author = Object.assign(new PkUser(), {
      id: 7,
      email: 'ada@example.com',
      password: 'stored',
      resetToken: 'stale',
    })
    const where = { email: 'ada@example.com', author }
    await expect(PkPost.findOneBy(where as never)).resolves.toBeNull()
    expect(where.author).toBe(author)
    expect(author.password).toBe('stored')
    expect(author.resetToken).toBe('stale')
    expect(lastWhere('PkPost')).not.toBe(where)
    expect(lastWhere('PkPost')).toEqual({ email: 'ada@example.com', author: { id: 7 } })

    const list = [{ author }]
    await expect(PkPost.findOneBy(list as never)).resolves.toBeNull()
    expect(list[0]!.author).toBe(author)
    expect(lastWhere('PkPost')).toEqual([{ author: { id: 7 } }])
  })

  it('refuses an empty relation array and an array element with no set condition', async () => {
    for (const author of [[], [{}]]) {
      await expect(PkPost.findOneBy({ author } as never)).rejects.toThrow(keyMessage)
    }
    expect(lookups).toEqual([])
  })

  it('refuses a null, undefined or hole in a relation array', async () => {
    for (const author of [[{ id: null }], [{ id: undefined }], [{ id: 1 }, { id: null }]]) {
      await expect(PkPost.findOneBy({ author } as never)).rejects.toThrow(
        '[@laratype/database] findOneBy() cannot filter "author.id" with',
      )
    }
    await expect(PkPost.findOneBy({ author: new Array(1) } as never)).rejects.toThrow(
      '[@laratype/database] findOneBy() cannot filter "author" with undefined',
    )
    // A hole between two set elements is not skipped: the index-based copy reads it as undefined
    const sparse: unknown[] = [{ id: 1 }]
    sparse[2] = { id: 3 }
    await expect(PkPost.findOneBy({ author: sparse } as never)).rejects.toThrow(
      '[@laratype/database] findOneBy() cannot filter "author" with undefined',
    )
    expect(lookups).toEqual([])
  })

  it('keeps a relation array whose elements all have a set condition', async () => {
    await expect(PkPost.findOneBy({ author: [{ id: 1 }, { id: 2 }] } as never)).resolves.toBeNull()
    expect(lastWhere('PkPost')).toEqual({ author: [{ id: 1 }, { id: 2 }] })

    const notEqual = Not(1)
    await expect(PkPost.findOneBy({ author: [{ id: notEqual }] } as never)).resolves.toBeNull()
    const where = lastWhere('PkPost') as { author: Array<{ id: unknown }> }
    expect(where.author[0]!.id).toBe(notEqual)
  })

  it('caps the where at 32 nested containers and refuses a deeper one', async () => {
    await expect(PkPost.findOneBy(nestedWhere(32) as never)).resolves.toBeNull()
    const capped = '[@laratype/database] findOneBy() cannot rewrite a where nested deeper than 32 levels'
    await expect(PkPost.findOneBy(nestedWhere(33) as never)).rejects.toThrow(capped)
    // The cap is checked before deep recursion, so 16,000 levels cannot overflow the stack
    await expect(PkPost.findOneBy(nestedWhere(16000) as never)).rejects.toThrow(capped)
  })

  it('counts a relation object once toward the depth cap', async () => {
    const relationChain = (levels: number): Record<string, unknown> => {
      let where: Record<string, unknown> = { id: 1 }
      for (let depth = 1; depth < levels; depth += 1) where = { parent: where }
      return where
    }
    await expect(PkNode.findOneBy(relationChain(32) as never)).resolves.toBeNull()
    const capped = '[@laratype/database] findOneBy() cannot rewrite a where nested deeper than 32 levels'
    await expect(PkNode.findOneBy(relationChain(33) as never)).rejects.toThrow(capped)
    const cyclic: Record<string, unknown> = {}
    cyclic.parent = cyclic
    await expect(PkNode.findOneBy(cyclic as never)).rejects.toThrow(
      '[@laratype/database] findOneBy() cannot rewrite a cyclic where: a where object cannot contain itself',
    )
  })

  it('reduces a relation array entity to its primary key', async () => {
    const post = Object.assign(new PkPost(), { id: 1, title: 'g' })
    await expect(PkComment.findOneBy({ post: [post] } as never)).resolves.toBeNull()
    expect(lastWhere('PkComment')).toEqual({ post: [{ id: 1 }] })
  })

  it('never lets a relation array entity contribute a non-key column', async () => {
    const user = Object.assign(new PkUser(), { id: 1, resetToken: 'g' })
    await expect(PkPost.findOneBy({ author: [user] } as never)).resolves.toBeNull()
    expect(lastWhere('PkPost')).toEqual({ author: [{ id: 1 }] })
    expect(JSON.stringify(lastWhere('PkPost'))).not.toContain('resetToken')
  })

  it('resolves a loaded relation array entity by its key, not by its credential', async () => {
    const loaded = Object.assign(new PkUser(), { id: 1, password: Hash.make('loaded') })
    await expect(PkPost.findOneBy({ author: [loaded] } as never)).resolves.toBeNull()
    expect(lastWhere('PkPost')).toEqual({ author: [{ id: 1 }] })
  })

  it('refuses a relation array entity without a full primary key', async () => {
    const post = Object.assign(new PkPost(), { title: 'g' })
    await expect(PkComment.findOneBy({ post: [post] } as never)).rejects.toThrow(keyMessage)
    expect(lookups).toEqual([])
  })

  it('reduces a mixed relation array to a key per element', async () => {
    const user = Object.assign(new PkUser(), { id: 1, resetToken: 'g' })
    await expect(PkPost.findOneBy({ author: [user, { id: 2 }] } as never)).resolves.toBeNull()
    expect(lastWhere('PkPost')).toEqual({ author: [{ id: 1 }, { id: 2 }] })
  })

  it('keeps every use of a shared where object, in an array and at two keys', async () => {
    const c = { author: { id: 7 } }
    await expect(PkPost.findOneBy([c, c] as never)).resolves.toBeNull()
    expect(lastWhere('PkPost')).toEqual([c, c])

    const shared = { id: 7 }
    await expect(PkPost.findOneBy({ a: shared, b: shared } as never)).resolves.toBeNull()
    expect(lastWhere('PkPost')).toEqual({ a: shared, b: shared })
  })

  it('throws on a real cyclic where object instead of returning an empty branch', async () => {
    const cyclic: Record<string, unknown> = { id: 1 }
    cyclic.self = cyclic
    await expect(PkPost.findOneBy(cyclic as never)).rejects.toThrow(
      '[@laratype/database] findOneBy() cannot rewrite a cyclic where: a where object cannot contain itself',
    )
    expect(lookups).toEqual([])
  })

  it('refuses a relation where object whose leaves TypeORM would all skip', async () => {
    const nullMessage = '[@laratype/database] findOneBy() cannot filter "author.id" with'
    for (const where of [{ author: { id: null } }, { author: { id: undefined } }]) {
      await expect(PkPost.findOneBy(where as never)).rejects.toThrow(nullMessage)
    }
    await expect(PkPost.findOneBy({ author: {} } as never)).rejects.toThrow(keyMessage)
    await expect(PkComment.findOneBy({ post: { author: { id: null } } } as never)).rejects.toThrow(
      '[@laratype/database] findOneBy() cannot filter "post.author.id" with null',
    )
    expect(lookups).toEqual([])

    await expect(PkPost.findOneBy({ author: { id: 7 } } as never)).resolves.toBeNull()
    expect(lastWhere('PkPost')).toEqual({ author: { id: 7 } })

    const notEqual = Not(7)
    await expect(PkPost.findOneBy({ author: { id: notEqual } } as never)).resolves.toBeNull()
    const where = lastWhere('PkPost') as { author: { id: unknown } }
    expect(where.author.id).toBe(notEqual)
  })

  it('refuses a null or undefined at the root of a column, relation or embedded key', async () => {
    for (const id of [null, undefined]) {
      await expect(PkPost.findOneBy({ id } as never)).rejects.toThrow(
        `[@laratype/database] findOneBy() cannot filter "id" with ${id === null ? 'null' : 'undefined'}`,
      )
    }
    for (const author of [null, undefined]) {
      await expect(PkPost.findOneBy({ author } as never)).rejects.toThrow(
        `[@laratype/database] findOneBy() cannot filter "author" with ${author === null ? 'null' : 'undefined'}`,
      )
    }
    await expect(PkAuditedPost.findOneBy({ audit: { label: null } } as never)).rejects.toThrow(
      '[@laratype/database] findOneBy() cannot filter "audit.label" with null',
    )
    await expect(PkAuditedPost.findOneBy({ audit: { author: undefined } } as never)).rejects.toThrow(
      '[@laratype/database] findOneBy() cannot filter "audit.author" with undefined',
    )
    expect(lookups).toEqual([])
  })

  it('keeps TypeORM IsNull() on a column and a relation', async () => {
    const column = IsNull()
    await expect(PkPost.findOneBy({ title: column } as never)).resolves.toBeNull()
    expect((lastWhere('PkPost') as { title: unknown }).title).toBe(column)
    const relation = IsNull()
    await expect(PkPost.findOneBy({ author: relation } as never)).resolves.toBeNull()
    expect((lastWhere('PkPost') as { author: unknown }).author).toBe(relation)
  })

  it('refuses a top-level credential key before reading the model metadata', async () => {
    class PkUninitialised extends Model {
      declare id: number
      declare password: string
    }
    ;(PkUninitialised as unknown as { getRepository: () => never }).getRepository = () => {
      throw new Error('DataSource is not initialized')
    }
    await expect(PkUninitialised.findOneBy({ password: 'secret' } as never)).rejects.toThrow(passwordMessage)
    await expect(PkUninitialised.findOneBy([{ password: 'secret' }] as never)).rejects.toThrow(passwordMessage)
  })

  it('builds the rewritten where as a plain object, keeping a __proto__ key as data', async () => {
    const where = JSON.parse('{"__proto__":{"id":1}}') as Record<string, unknown>
    await expect(PkPost.findOneBy(where as never)).resolves.toBeNull()
    const rewritten = lastWhere('PkPost') as Record<string, unknown>
    expect(Object.getPrototypeOf(rewritten)).toBe(Object.prototype)
    expect(Object.prototype.hasOwnProperty.call(rewritten, '__proto__')).toBe(true)
    expect(({} as { id?: number }).id).toBeUndefined()
  })

  it('refuses a shared value that would expand past the node budget', async () => {
    let under: Record<string, unknown> = { label: 'leaf' }
    for (let level = 0; level < 11; level += 1) under = { a: under, b: under }
    await expect(PkUser.findOneBy({ meta: under } as never)).resolves.toBeNull()

    let over: Record<string, unknown> = { label: 'leaf' }
    for (let level = 0; level < 13; level += 1) over = { a: over, b: over }
    await expect(PkUser.findOneBy({ meta: over } as never)).rejects.toThrow(
      '[@laratype/database] findOneBy() cannot rewrite a where with more than 10000 objects',
    )

    // The rewrite itself: a self-relation array whose shared parent expands on every level
    let relationTree: Record<string, unknown> = { id: 1 }
    for (let level = 0; level < 6; level += 1) relationTree = { parent: [relationTree, relationTree, relationTree, relationTree] }
    await expect(PkNode.findOneBy(relationTree as never)).resolves.toBeNull()

    let wideTree: Record<string, unknown> = { id: 1 }
    for (let level = 0; level < 7; level += 1) wideTree = { parent: [wideTree, wideTree, wideTree, wideTree] }
    await expect(PkNode.findOneBy(wideTree as never)).rejects.toThrow(
      '[@laratype/database] findOneBy() cannot rewrite a where with more than 10000 objects',
    )
  })
})
