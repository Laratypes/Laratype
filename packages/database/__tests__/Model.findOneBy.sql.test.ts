// A9 #444: every where shape findOneBy() accepts is shown as the SQL it runs, or as its refusal (docs/v1/database.md ›
// Model). A mysql DataSource builds the metadata and the statement without a connection (mysql2 is a devDependency),
// and the model's repository is a real one whose findOneBy() records the query builder the rewrite hands to TypeORM.
import "reflect-metadata";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  DataSource,
  EntitySchema,
  And,
  Any,
  ArrayContainedBy,
  ArrayContains,
  ArrayOverlap,
  Between,
  Equal,
  FindOperator,
  In,
  IsNull,
  LessThan,
  LessThanOrEqual,
  MoreThan,
  MoreThanOrEqual,
  Not,
  Or,
  type SelectQueryBuilder,
} from "typeorm";
import { format } from "mysql2";
import Model from "../src/eloquent/Model";

class SqlUser extends Model {
  declare id: number;
  declare code: string;
  declare keyBytes: Uint8Array | null;
  declare email: string;
  declare password: string | null;
  declare resetToken: string | null;
}

class SqlPost extends Model {
  declare id: number;
  declare title: string | null;
  declare ownerId: number | null;
  declare avatar: Uint8Array | null;
  declare meta: unknown;
  declare amount: unknown;
  declare createdAt: Date | null;
  declare author: SqlUser;
  declare owner: SqlUser;
  declare binaryOwner: SqlUser;
  declare comments: SqlComment[];
}

class SqlComment extends Model {
  declare id: number;
  declare post: SqlPost;
}

class SqlTranslation extends Model {
  declare id: number;
  declare locale: string;
  declare text: string | null;
}

class SqlArticle extends Model {
  declare id: number;
  declare translation: SqlTranslation;
}

class SqlAudit {
  declare label: string | null;
  declare author: SqlUser;
}

class SqlAuditedPost extends Model {
  declare id: number;
  declare audit: SqlAudit;
}

const userSchema = new EntitySchema({
  name: "SqlUser",
  tableName: "sql_user",
  target: SqlUser,
  columns: {
    id: { type: Number, primary: true },
    code: { type: String, unique: true },
    keyBytes: { type: "varbinary", nullable: true, unique: true },
    email: { type: String },
    password: { type: String, nullable: true },
    resetToken: { type: String, nullable: true },
  },
});

const commentSchema = new EntitySchema({
  name: "SqlComment",
  tableName: "sql_comment",
  target: SqlComment,
  columns: {
    id: { type: Number, primary: true },
  },
  relations: {
    post: {
      type: "many-to-one",
      target: "SqlPost",
      joinColumn: { name: "postId", referencedColumnName: "id" },
    },
  },
});

const postSchema = new EntitySchema({
  name: "SqlPost",
  tableName: "sql_post",
  target: SqlPost,
  columns: {
    id: { type: Number, primary: true },
    title: { type: String, nullable: true },
    ownerId: { type: Number, nullable: true },
    avatar: { type: "blob", nullable: true },
    meta: { type: "simple-json", nullable: true },
    amount: {
      type: "decimal",
      nullable: true,
      transformer: { to: (value: unknown) => value, from: (value: unknown) => value },
    },
    createdAt: { type: "datetime", nullable: true },
  },
  relations: {
    author: {
      type: "many-to-one",
      target: "SqlUser",
      joinColumn: { name: "authorId", referencedColumnName: "id" },
    },
    owner: {
      type: "many-to-one",
      target: "SqlUser",
      joinColumn: { name: "ownerCode", referencedColumnName: "code" },
    },
    binaryOwner: {
      type: "many-to-one",
      target: "SqlUser",
      joinColumn: { name: "binaryOwnerKey", referencedColumnName: "keyBytes" },
    },
    comments: { type: "one-to-many", target: "SqlComment", inverseSide: "post" },
  },
});

const translationSchema = new EntitySchema({
  name: "SqlTranslation",
  tableName: "sql_translation",
  target: SqlTranslation,
  columns: {
    id: { type: Number, primary: true },
    locale: { type: String, primary: true },
    text: { type: String, nullable: true },
  },
});

const articleSchema = new EntitySchema({
  name: "SqlArticle",
  tableName: "sql_article",
  target: SqlArticle,
  columns: {
    id: { type: Number, primary: true },
  },
  relations: {
    translation: {
      type: "many-to-one",
      target: "SqlTranslation",
      joinColumn: [
        { name: "translationId", referencedColumnName: "id" },
        { name: "translationLocale", referencedColumnName: "locale" },
      ],
    },
  },
});

const auditSchema = new EntitySchema({
  name: "SqlAudit",
  columns: {
    label: { type: String, nullable: true },
  },
  relations: {
    author: {
      type: "many-to-one",
      target: "SqlUser",
      joinColumn: { name: "auditAuthorId", referencedColumnName: "id" },
    },
  },
});

const auditedPostSchema = new EntitySchema({
  name: "SqlAuditedPost",
  tableName: "sql_audited_post",
  target: SqlAuditedPost,
  columns: {
    id: { type: Number, primary: true },
  },
  embeddeds: {
    audit: { schema: auditSchema, prefix: "audit" },
  },
});

const queries: SelectQueryBuilder<unknown>[] = [];
let dataSource: DataSource;

/** The SQL the last accepted where built, with mysql2's parameter formatting. */
const lastSql = (): string => {
  const query = queries.at(-1);
  expect(query).toBeDefined();
  const [sql, parameters] = query!.getQueryAndParameters();
  return format(sql, parameters, false, "Z");
};

/** The message of a refused lookup; the test fails when the lookup is accepted. */
const refusedMessage = async (lookup: Promise<unknown>): Promise<string> => {
  try {
    await lookup;
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("the where was accepted");
};

const passwordMessage = "findOneBy() cannot look a user up by password";
const relationMessage = "is a relation: pass an entity, a plain object or a FindOperator";

/** A real repository, with findOneBy() replaced by a real query builder that records the where TypeORM receives. */
const attach = (entity: typeof Model): void => {
  const repository = dataSource.getRepository(entity.name);
  repository.findOneBy = async (where: unknown) => {
    queries.push(repository.createQueryBuilder(entity.name).setFindOptions({ where: where as never, take: 1 }));
    return null;
  };
  (entity as unknown as { getRepository: () => unknown }).getRepository = () => repository;
};

beforeAll(async () => {
  dataSource = new DataSource({
    type: "mysql",
    host: "localhost",
    username: "bench",
    database: "bench",
    entities: [userSchema, postSchema, commentSchema, translationSchema, articleSchema, auditedPostSchema],
    synchronize: false,
  });
  // buildMetadatas is protected; the query builder needs the metadata, not a connection
  await (dataSource as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas();
  attach(SqlUser);
  attach(SqlPost);
  attach(SqlComment);
  attach(SqlTranslation);
  attach(SqlArticle);
  attach(SqlAuditedPost);
});

beforeEach(() => {
  queries.length = 0;
});

afterAll(async () => {
  if (dataSource?.isInitialized) await dataSource.destroy();
});

describe("Model.findOneBy() where shapes over real SQL (A9)", () => {
  it("matches a relation by a plain key object", async () => {
    await expect(SqlPost.findOneBy({ author: { id: 7 } } as never)).resolves.toBeNull();
    const sql = lastSql();
    expect(sql).toContain("LEFT JOIN `sql_user`");
    expect(sql).toContain("= 7");
  });

  it("matches a relation by a loaded entity through its key only, never its credential", async () => {
    const author = Object.assign(new SqlUser(), { id: 7, password: "hunter2", resetToken: "secret" });
    await expect(SqlPost.findOneBy({ author } as never)).resolves.toBeNull();
    const sql = lastSql();
    expect(sql).toContain("= 7");
    expect(sql).not.toContain("hunter2");
    expect(sql).not.toContain("secret");
  });

  it("matches a relation array of entities and key objects as one OR of keys", async () => {
    const first = Object.assign(new SqlUser(), { id: 7, password: "hunter2" });
    await expect(SqlPost.findOneBy({ author: [first, { id: 8 }] } as never)).resolves.toBeNull();
    const sql = lastSql();
    expect(sql).toContain("LEFT JOIN `sql_user`");
    expect(sql).toContain("= 7");
    expect(sql).toContain("= 8");
    expect(sql).toContain(" OR ");
    expect(sql).not.toContain("hunter2");
  });

  it("refuses a primitive on a relation key, before any query", async () => {
    for (const author of [5, true, "7", new Date(0), Buffer.from("x"), new Map(), [1]]) {
      const message = await refusedMessage(SqlPost.findOneBy({ author } as never));
      expect(message).toContain(relationMessage);
    }
    expect(await refusedMessage(SqlComment.findOneBy({ post: [1] } as never))).toContain(relationMessage);
    expect(await refusedMessage(SqlPost.findOneBy({ comments: [1] } as never))).toContain(relationMessage);
    expect(queries).toEqual([]);
  });

  it("refuses a Date or Buffer with a credential expando on a relation key (A9 security)", async () => {
    const date = Object.assign(new Date(0), { password: "hash" });
    const buffer = Object.assign(Buffer.from("x"), { password: "hash" });
    for (const author of [date, buffer]) {
      const message = await refusedMessage(SqlPost.findOneBy({ author } as never));
      expect(message).toContain(relationMessage);
    }
    expect(queries).toEqual([]);
    // The same leaf on a column key still passes unchanged
    const createdAt = new Date("2026-01-01T00:00:00.000Z");
    await expect(SqlPost.findOneBy({ createdAt } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("'2026-01-01 ");
  });

  it("rewrites a FindOperator that wraps an entity to the join column key", async () => {
    const author = Object.assign(new SqlUser(), { id: 7, password: "hunter2", resetToken: "secret" });
    const other = Object.assign(new SqlUser(), { id: 8, password: "hunter2" });
    const cases: Array<[unknown, string[]]> = [
      [In([author]), ["`authorId` IN (7)"]],
      [In([author, other]), ["`authorId` IN (7, 8)"]],
      [Not(author), ["`authorId` != 7"]],
      [Equal(author), ["`authorId` = 7"]],
      [Not(Equal(author)), ["NOT(", "`authorId` = 7"]],
      [And(Equal(author), Not(other)), ["`authorId` = 7", "`authorId` != 8"]],
      [Between(author, other), ["`authorId` BETWEEN 7 AND 8"]],
    ];
    for (const [operator, expected] of cases) {
      await expect(SqlPost.findOneBy({ author: operator } as never)).resolves.toBeNull();
      const sql = lastSql();
      for (const part of expected) expect(sql).toContain(part);
      expect(sql).not.toContain("[object Object]");
      expect(sql).not.toContain("hunter2");
      expect(sql).not.toContain("secret");
    }
  });

  it("rewrites a key object inside a relation operator and refuses anything but the key", async () => {
    await expect(SqlPost.findOneBy({ author: In([{ id: 7 }]) } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("`authorId` IN (7)");

    const message = await refusedMessage(SqlPost.findOneBy({ author: In([{ email: "ada" }]) } as never));
    expect(message).toContain("takes the related row's primary key, not a where object");
    expect(queries).toHaveLength(1);
  });

  it("rewrites Any and ArrayContains operators that wrap an entity", async () => {
    const author = Object.assign(new SqlUser(), { id: 7, password: "hunter2" });
    for (const operator of [Any([author]), ArrayContains([author]), ArrayContainedBy([author]), ArrayOverlap([author])]) {
      await expect(SqlPost.findOneBy({ author: operator } as never)).resolves.toBeNull();
      const sql = lastSql();
      expect(sql).not.toContain("[object Object]");
      expect(sql).not.toContain("hunter2");
    }
  });

  it("refuses an entity or key object in a relation operator whose join column references another column", async () => {
    const owner = Object.assign(new SqlUser(), { id: 7, code: "ada", password: "hunter2" });
    for (const operator of [
      Equal(owner),
      In([owner]),
      Not(Equal(owner)),
      Equal({ id: 7 }),
      In([{ id: 7 }]),
      Equal({ code: "ada" }),
    ]) {
      const message = await refusedMessage(SqlPost.findOneBy({ owner: operator } as never));
      expect(message).toContain("takes the related row's primary key, not a where object");
    }
    expect(queries).toEqual([]);
    // A scalar operator value still binds the referenced join column
    await expect(SqlPost.findOneBy({ owner: Equal("ada") } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("`ownerCode` = 'ada'");
  });

  it("refuses a multi-value operator whose value is not an array", async () => {
    const author = Object.assign(new SqlUser(), { id: 7 });
    for (const operator of [In(new Set([author]) as never), In(new Set([7]) as never)]) {
      const message = await refusedMessage(SqlPost.findOneBy({ author: operator } as never));
      expect(message).toContain(relationMessage);
    }
    for (const operator of [In(new Set([1]) as never), In("ab" as never)]) {
      expect(await refusedMessage(SqlPost.findOneBy({ id: operator } as never))).toContain(
        "`id` is a column, not a relation: pass the column value, not an object",
      );
    }
    expect(queries).toEqual([]);
  });

  it("refuses an entity or key object in a to-many comparison operator, keeping a number", async () => {
    const comment = Object.assign(new SqlComment(), { id: 3 });
    for (const operator of [
      LessThan(comment),
      LessThanOrEqual(comment),
      MoreThan(comment),
      MoreThanOrEqual(comment),
      LessThan({ id: 3 } as never),
      MoreThanOrEqual({ id: 3 } as never),
    ]) {
      const message = await refusedMessage(SqlPost.findOneBy({ comments: operator } as never));
      expect(message).toContain("takes the related row's primary key, not a where object");
    }
    expect(queries).toEqual([]);
    await expect(SqlPost.findOneBy({ comments: LessThan(5) } as never)).resolves.toBeNull();
    const sql = lastSql();
    expect(sql).toContain("COUNT(*)");
    expect(sql).toContain("< 5");
  });

  it("allows a view in a relation operator only as a Uint8Array on a binary join column", async () => {
    const u16 = new Uint16Array([1]);
    const view = new DataView(new ArrayBuffer(1));
    const bytes = new Uint8Array([1, 2]);
    for (const operator of [Equal(u16), Equal(view), Equal(bytes), In([u16]), In([view]), In([bytes])]) {
      const message = await refusedMessage(SqlPost.findOneBy({ author: operator } as never));
      expect(message).toContain(relationMessage);
    }
    expect(queries).toEqual([]);

    await expect(SqlPost.findOneBy({ binaryOwner: Equal(bytes) } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("X'0102'");
    await expect(SqlPost.findOneBy({ binaryOwner: In([bytes]) } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("X'0102'");
    for (const operator of [Equal(u16), Equal(view), In([u16]), In([view])]) {
      const message = await refusedMessage(SqlPost.findOneBy({ binaryOwner: operator } as never));
      expect(message).toContain(relationMessage);
    }
    // A Date or Buffer is a scalar, but the integer join column refuses both (A10 #464)
    for (const value of [new Date(0), Buffer.from([1])]) {
      const message = await refusedMessage(SqlPost.findOneBy({ author: Equal(value) } as never));
      expect(message).toContain('"author" is a numeric column');
    }
    await expect(SqlPost.findOneBy({ binaryOwner: Equal(Buffer.from([1])) } as never)).resolves.toBeNull();
  });

  it("keeps IsNull() on a relation and a column", async () => {
    await expect(SqlPost.findOneBy({ author: IsNull() } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("`authorId` IS NULL");
    await expect(SqlPost.findOneBy({ title: IsNull() } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("`title` IS NULL");
  });

  it("refuses an operator entity without a full key and a composite key operator", async () => {
    const noKey = Object.assign(new SqlUser(), { email: "ada@example.com" });
    expect(await refusedMessage(SqlPost.findOneBy({ author: In([noKey]) } as never))).toContain(
      "takes a nested entity only by its primary key",
    );
    const translation = Object.assign(new SqlTranslation(), { id: 1, locale: "en" });
    expect(await refusedMessage(SqlArticle.findOneBy({ translation: In([translation]) } as never))).toContain(
      "takes the related row's primary key, not a where object",
    );
    expect(queries).toEqual([]);
  });

  it("refuses null and undefined at every level", async () => {
    const empty = "takes at least one condition: an empty where matches any row";
    for (const where of [undefined, null, {}, []] as const) {
      expect(await refusedMessage(SqlPost.findOneBy(where as never))).toContain(empty);
    }
    for (const [where, path] of [
      [{ id: null }, "id"],
      [{ id: undefined }, "id"],
      [{ author: null }, "author"],
      [{ author: undefined }, "author"],
      [{ author: { id: null } }, "author.id"],
      [{ author: { id: undefined } }, "author.id"],
      [{ comments: [{ post: null }] }, "comments.post"],
      [{ id: In(null as never) }, "id"],
      [{ id: In(undefined as never) }, "id"],
      [{ author: In(null as never) }, "author"],
      [{ author: Equal(undefined as never) }, "author"],
    ] as const) {
      const message = await refusedMessage(SqlPost.findOneBy(where as never));
      expect(message).toContain(`cannot filter "${path}" with`);
    }
    expect(await refusedMessage(SqlAuditedPost.findOneBy({ audit: { label: null } } as never))).toContain(
      'cannot filter "audit.label" with',
    );
    expect(await refusedMessage(SqlAuditedPost.findOneBy({ audit: { author: undefined } } as never))).toContain(
      'cannot filter "audit.author" with',
    );
    expect(queries).toEqual([]);
  });

  it("refuses a hole in a relation array as an unset value", async () => {
    expect(await refusedMessage(SqlPost.findOneBy({ author: new Array(1) } as never))).toContain(
      'cannot filter "author" with undefined',
    );
    const sparse: unknown[] = [{ id: 1 }];
    sparse[2] = { id: 3 };
    expect(await refusedMessage(SqlPost.findOneBy({ author: sparse } as never))).toContain(
      'cannot filter "author" with undefined',
    );
    expect(queries).toEqual([]);
  });

  it("refuses an empty or conditionless relation array", async () => {
    for (const author of [[], [{}], [{ id: 1 }, {}]]) {
      expect(await refusedMessage(SqlPost.findOneBy({ author } as never))).toContain(
        "takes a nested entity only by its primary key",
      );
    }
    expect(queries).toEqual([]);
  });

  it("refuses a Date, Buffer or nested array element in a relation array", async () => {
    const cases: unknown[][] = [[new Date(0)], [Buffer.from("x")], [[{ id: 1 }]]];
    for (const author of cases) {
      expect(await refusedMessage(SqlPost.findOneBy({ author } as never))).toContain(relationMessage);
    }
    expect(queries).toEqual([]);
  });

  it("matches an embedded value and its relation", async () => {
    await expect(SqlAuditedPost.findOneBy({ audit: { label: "x" } } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("= 'x'");

    const author = Object.assign(new SqlUser(), { id: 7, password: "hunter2" });
    await expect(SqlAuditedPost.findOneBy({ audit: { author } } as never)).resolves.toBeNull();
    const sql = lastSql();
    expect(sql).toContain("= 7");
    expect(sql).not.toContain("hunter2");
  });

  it("refuses a Date, Buffer or FindOperator on an embedded key as not a where object", async () => {
    for (const audit of [new Date(0), Buffer.from("x"), In([1]), Equal("x"), IsNull()]) {
      const message = await refusedMessage(SqlAuditedPost.findOneBy({ audit } as never));
      expect(message).toContain('takes a where object at "audit", got');
    }
    expect(queries).toEqual([]);
  });

  it("matches and refuses operators on a scalar column", async () => {
    await expect(SqlPost.findOneBy({ id: In([1, 2]) } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("`id` IN (1, 2)");
    await expect(SqlPost.findOneBy({ id: Not(3) } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("`id` != 3");
    await expect(SqlPost.findOneBy({ id: Not(Equal(3)) } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("NOT(");
    expect(lastSql()).toContain("`id` = 3");
    await expect(SqlPost.findOneBy({ id: And(Not(1), Not(2)) } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("`id` != 1");
    expect(lastSql()).toContain("`id` != 2");
    await expect(SqlPost.findOneBy({ id: IsNull() } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("`id` IS NULL");

    expect(await refusedMessage(SqlPost.findOneBy({ id: Equal({ id: 1 }) } as never))).toContain(
      "`id` is a column, not a relation: pass the column value, not an object",
    );
    expect(await refusedMessage(SqlPost.findOneBy({ id: In([{}]) } as never))).toContain(
      "`id` is a column, not a relation: pass the column value, not an object",
    );
    expect(await refusedMessage(SqlPost.findOneBy({ id: In([1, null]) } as never))).toContain(
      'cannot filter "id" with null',
    );
  });

  it("checks an array value of Any and the array operators element by element on a plain column", async () => {
    for (const operator of [Any([1, 2]), ArrayContains([1, 2]), ArrayContainedBy([1, 2]), ArrayOverlap([1, 2])]) {
      await expect(SqlPost.findOneBy({ id: operator } as never)).resolves.toBeNull();
      const sql = lastSql();
      expect(sql).toContain("1");
      expect(sql).toContain("2");
      expect(sql).not.toContain("[object Object]");
    }
    for (const operator of [Any([{}]), ArrayContains([[1]])]) {
      expect(await refusedMessage(SqlPost.findOneBy({ id: operator } as never))).toContain(
        "`id` is a column, not a relation: pass the column value, not an object",
      );
    }
    for (const operator of [ArrayContainedBy([null]), ArrayOverlap([1, undefined])]) {
      expect(await refusedMessage(SqlPost.findOneBy({ id: operator } as never))).toContain(
        'cannot filter "id" with',
      );
    }
  });

  it("counts column operators against the node budget", async () => {
    await expect(SqlPost.findOneBy({ id: And(Equal(1), Or(Equal(2), Not(3))) } as never)).resolves.toBeNull();
    const groupSql = lastSql();
    expect(groupSql).toContain("`id` = 1");
    expect(groupSql).toContain("`id` = 2");
    expect(groupSql).toContain("`id` != 3");
    await expect(SqlPost.findOneBy({ id: IsNull() } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("`id` IS NULL");

    let graph = Equal(1) as FindOperator<unknown>;
    for (let level = 0; level < 24; level += 1) {
      graph = new FindOperator("and", [graph, graph], true, true);
    }
    const message = await refusedMessage(SqlPost.findOneBy({ id: graph } as never));
    expect(message).toContain("more than 10000 objects");
    expect(queries).toHaveLength(2);
  });

  it("refuses a non-primitive element of an array on a plain scalar column", async () => {
    expect(await refusedMessage(SqlPost.findOneBy({ ownerId: [{}] } as never))).toContain(
      "`ownerId` is a column, not a relation: pass the column value, not an object",
    );
    expect(await refusedMessage(SqlPost.findOneBy({ ownerId: [[1]] } as never))).toContain(
      "`ownerId` is a column, not a relation: pass the column value, not an object",
    );
    expect(await refusedMessage(SqlPost.findOneBy({ ownerId: [null] } as never))).toContain(
      'cannot filter "ownerId" with null',
    );
    expect(queries).toEqual([]);
  });

  it("keeps a primitive array on a plain scalar column as TypeORM binds it", async () => {
    await expect(SqlPost.findOneBy({ ownerId: [1, 2] } as never)).resolves.toBeNull();
    // TypeORM binds the array as one parameter list: `ownerId = 1, 2` is a MySQL syntax error, so it fails closed
    expect(lastSql()).toContain("`ownerId` = 1, 2");
  });

  it("binds a json column value with null leaves as one condition", async () => {
    await expect(SqlPost.findOneBy({ meta: { nested: null } } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("`meta` = ");
  });

  it("takes only a Uint8Array on a binary column and refuses every other view", async () => {
    const bytes = new Uint8Array([1, 2]);
    await expect(SqlPost.findOneBy({ avatar: bytes } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("X'0102'");

    for (const avatar of [new Uint16Array([1]), new DataView(new ArrayBuffer(1))]) {
      expect(await refusedMessage(SqlPost.findOneBy({ avatar } as never))).toContain(
        "`avatar` is a column, not a relation: pass the column value, not an object",
      );
    }
    expect(await refusedMessage(SqlPost.findOneBy({ ownerId: bytes } as never))).toContain(
      "`ownerId` is a column, not a relation: pass the column value, not an object",
    );
    for (const view of [new Uint16Array([1]), new DataView(new ArrayBuffer(1))]) {
      expect(await refusedMessage(SqlPost.findOneBy({ ownerId: view } as never))).toContain(
        "`ownerId` is a column, not a relation: pass the column value, not an object",
      );
    }
    expect(queries).toHaveLength(1);
  });

  it("keeps a Buffer and a Date as column leaves", async () => {
    const buffer = Buffer.from([1, 2]);
    await expect(SqlPost.findOneBy({ avatar: buffer } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("X'0102'");
    const createdAt = new Date("2026-01-01T00:00:00.000Z");
    await expect(SqlPost.findOneBy({ createdAt } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("'2026-01-01 ");
  });

  it("refuses a root array element that is not a where object", async () => {
    for (const where of [[true], [0], ["id"], [null]] as const) {
      await refusedMessage(SqlPost.findOneBy(where as never));
    }
    expect(queries).toEqual([]);
  });

  it("refuses a top-level credential key before TypeORM sees it", async () => {
    expect(await refusedMessage(SqlUser.findOneBy({ password: "secret" } as never))).toContain(passwordMessage);
    expect(queries).toEqual([]);
  });

  it("checks a scalar inside a relation operator against the referenced column type (A10)", async () => {
    await expect(SqlPost.findOneBy({ author: Equal(7) } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("`authorId` = 7");
    await expect(SqlPost.findOneBy({ author: Equal("7") } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("`authorId` = '7'");

    for (const operator of [
      Equal("abc"),
      Equal("1e3"),
      Not("abc"),
      In([1, "x"]),
      Between("a", "b"),
      Any(["abc"]),
      And(Equal(1), Not("x")),
      Or(Equal(1), Not("x")),
    ]) {
      const message = await refusedMessage(SqlPost.findOneBy({ author: operator } as never));
      expect(message).toContain('"author" is a numeric column');
    }

    await expect(SqlPost.findOneBy({ owner: Equal("ada") } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("`ownerCode` = 'ada'");
    for (const operator of [
      Equal(7),
      Not(7),
      In([7]),
      Between(1, 2),
      Any([7]),
      And(Equal("ada"), Not(7)),
      Or(Equal("ada"), Not(7)),
    ]) {
      const message = await refusedMessage(SqlPost.findOneBy({ owner: operator } as never));
      expect(message).toContain('"owner" is a string column: pass String(value)');
    }

    await expect(SqlPost.findOneBy({ binaryOwner: Equal(Buffer.from([1])) } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("X'01'");
  });

  it("takes only a safe integer for a row-count operator on a to-many relation (A10)", async () => {
    for (const operator of [LessThan(5), MoreThan(0), LessThanOrEqual(-1), MoreThanOrEqual(Number.MAX_SAFE_INTEGER)]) {
      await expect(SqlPost.findOneBy({ comments: operator } as never)).resolves.toBeNull();
      expect(lastSql()).toContain("COUNT(*)");
    }
    for (const operator of [
      LessThan(1.5),
      MoreThan(1e21),
      LessThan(Number.NaN),
      LessThan(Number.POSITIVE_INFINITY),
      LessThan("5"),
      LessThan(5n),
      LessThan(true),
      LessThan(new Date(0)),
      LessThan(Buffer.from("x")),
      MoreThanOrEqual("1"),
    ]) {
      const message = await refusedMessage(SqlPost.findOneBy({ comments: operator } as never));
      expect(message).toContain('a row-count operator on "comments" takes a safe integer');
    }
  });
});
