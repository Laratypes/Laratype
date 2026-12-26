// A11: write criteria (update/delete), id lookups (findOneById/findByIds/preload), binary columns and simple-array
// over real TypeORM metadata, SQL and parameters with a fake query runner (docs/v1/database.md > Model).
import "reflect-metadata";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  DataSource,
  EntitySchema,
  Equal,
  In,
  IsNull,
  LessThan,
  Not,
  Raw,
} from "typeorm";
import Model from "../src/eloquent/Model";

let prefixCalls = 0;
const prefixTransformer = {
  to: (value: unknown) => {
    prefixCalls += 1;
    if (typeof value !== "string") throw new TypeError("expected a string");
    return `x${value}`;
  },
  from: (value: unknown) => value,
};

let itemCalls = 0;
const itemTransformer = {
  to: (value: unknown) => {
    itemCalls += 1;
    if (typeof value !== "string") throw new TypeError("expected a string");
    return `item-${value}`;
  },
  from: (value: unknown) => value,
};

let keyCalls = 0;
const keyTransformer = {
  to: (value: unknown) => {
    keyCalls += 1;
    if (typeof value !== "string") throw new TypeError("expected a string");
    return `key-${value}`;
  },
  from: (value: unknown) => value,
};

class WriteUser extends Model {
  static override readonly fillable = [
    "name",
    "age",
    "isActive",
    "createdAt",
    "bytes",
    "tags",
    "meta",
    "transformed",
    "secret",
    "code",
    "password",
    "managerId",
  ];
  declare id: number;
  declare name: string;
  declare age: number;
  declare isActive: boolean;
  declare createdAt: Date;
  declare bytes: Uint8Array | null;
  declare tags: string[] | null;
  declare meta: unknown;
  declare transformed: string;
  declare secret: string;
  declare code: string;
  declare password: string | null;
  declare unknownValue: number;
  declare managerId: number | null;
  declare manager: WriteUser | null;
  declare owned: WriteUser | null;
  declare comments: WriteComment[];
}

class WriteComment extends Model {
  static override readonly fillable = ["text"];
  declare id: number;
  declare text: string;
  declare author: WriteUser;
}

class WriteLocale extends Model {
  static override readonly fillable = ["name"];
  declare id: number;
  declare locale: string;
  declare name: string;
}

class WriteOverride extends Model {
  static override readonly fillable = ["name"];
  declare id: number;
  declare slug: string;
  declare name: string;
  static override get primaryKey(): string {
    return "slug";
  }
}

class WriteDateKey extends Model {
  static override readonly fillable = ["name"];
  declare id: Date;
  declare name: string;
}

class WriteBinaryKey extends Model {
  static override readonly fillable = ["name"];
  declare key: Uint8Array;
  declare name: string;
}

class WriteTransformerKey extends Model {
  static override readonly fillable = ["name"];
  declare id: string;
  declare name: string;
}

class WriteTarget extends Model {
  declare id: string;
}

class WriteOwner extends Model {
  static override readonly fillable = ["name", "targetId"];
  declare id: number;
  declare name: string;
  declare targetId: string;
  declare target: WriteTarget;
}

const userSchema = new EntitySchema({
  name: "WriteUser",
  tableName: "write_user",
  target: WriteUser,
  columns: {
    id: { type: Number, primary: true },
    name: { type: String },
    age: { type: Number },
    isActive: { type: Boolean },
    createdAt: { type: Date },
    bytes: { type: "varbinary", nullable: true },
    tags: { type: "simple-array", nullable: true },
    meta: { type: "simple-json", nullable: true },
    transformed: { type: String, transformer: prefixTransformer },
    secret: { type: String },
    code: { type: String },
    password: { type: String, nullable: true },
    unknownValue: { type: "year" },
  },
  relations: {
    manager: {
      type: "many-to-one",
      target: "WriteUser",
      joinColumn: { name: "managerId", referencedColumnName: "id" },
      nullable: true,
    },
    owned: {
      type: "many-to-one",
      target: "WriteUser",
      joinColumn: { name: "ownedCode", referencedColumnName: "code" },
      nullable: true,
    },
    comments: { type: "one-to-many", target: "WriteComment", inverseSide: "author" },
  },
});

const commentSchema = new EntitySchema({
  name: "WriteComment",
  tableName: "write_comment",
  target: WriteComment,
  columns: {
    id: { type: Number, primary: true },
    text: { type: String },
  },
  relations: {
    author: {
      type: "many-to-one",
      target: "WriteUser",
      joinColumn: { name: "authorId", referencedColumnName: "id" },
    },
  },
});

const localeSchema = new EntitySchema({
  name: "WriteLocale",
  tableName: "write_locale",
  target: WriteLocale,
  columns: {
    id: { type: Number, primary: true },
    locale: { type: String, primary: true },
    name: { type: String },
  },
});

const overrideSchema = new EntitySchema({
  name: "WriteOverride",
  tableName: "write_override",
  target: WriteOverride,
  columns: {
    id: { type: Number, primary: true },
    slug: { type: String },
    name: { type: String },
  },
});

const dateKeySchema = new EntitySchema({
  name: "WriteDateKey",
  tableName: "write_date_key",
  target: WriteDateKey,
  columns: {
    id: { type: Date, primary: true },
    name: { type: String },
  },
});

const binaryKeySchema = new EntitySchema({
  name: "WriteBinaryKey",
  tableName: "write_binary_key",
  target: WriteBinaryKey,
  columns: {
    key: { type: "varbinary", primary: true },
    name: { type: String },
  },
});

const transformerKeySchema = new EntitySchema({
  name: "WriteTransformerKey",
  tableName: "write_transformer_key",
  target: WriteTransformerKey,
  columns: {
    id: { type: String, primary: true, transformer: keyTransformer },
    name: { type: String },
  },
});

const targetSchema = new EntitySchema({
  name: "WriteTarget",
  tableName: "write_target",
  target: WriteTarget,
  columns: {
    id: { type: String, primary: true, transformer: itemTransformer },
  },
});

const ownerSchema = new EntitySchema({
  name: "WriteOwner",
  tableName: "write_owner",
  target: WriteOwner,
  columns: {
    id: { type: Number, primary: true },
    name: { type: String },
    targetId: { type: String },
  },
  relations: {
    target: {
      type: "many-to-one",
      target: "WriteTarget",
      joinColumn: { name: "targetId", referencedColumnName: "id" },
    },
  },
});

let dataSource: DataSource;
let executed: Array<{ sql: string; params: unknown[] }> = [];
let nextSelectRows: unknown[] = [];

const reset = () => {
  executed = [];
  nextSelectRows = [];
  prefixCalls = 0;
  itemCalls = 0;
  keyCalls = 0;
};

const take = () => {
  const taken = executed;
  executed = [];
  return taken;
};

const lastQuery = () => {
  expect(executed.length).toBeGreaterThan(0);
  return executed.at(-1)!;
};

beforeAll(async () => {
  dataSource = new DataSource({
    type: "mysql",
    host: "localhost",
    username: "bench",
    database: "bench",
    entities: [
      userSchema,
      commentSchema,
      localeSchema,
      overrideSchema,
      dateKeySchema,
      binaryKeySchema,
      transformerKeySchema,
      targetSchema,
      ownerSchema,
    ],
    synchronize: false,
  });
  await (dataSource as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas();
  const runner = {
    query: async (sql: string, params: unknown[] = [], useStructuredResult = false) => {
      executed.push({ sql, params });
      if (!useStructuredResult) return /^\s*SELECT/i.test(sql) ? nextSelectRows : [];
      if (/^\s*SELECT/i.test(sql)) return { records: nextSelectRows, raw: nextSelectRows, affected: 0 };
      return { records: [], raw: {}, affected: 1 };
    },
    release: async () => {},
    isTransactionActive: false,
    broadcaster: { broadcast: async () => {} },
    connection: dataSource,
  };
  (dataSource as unknown as { createQueryRunner: () => unknown }).createQueryRunner = () => runner;
  for (const entity of [
    WriteUser,
    WriteComment,
    WriteLocale,
    WriteOverride,
    WriteDateKey,
    WriteBinaryKey,
    WriteTransformerKey,
    WriteTarget,
    WriteOwner,
  ]) {
    (entity as unknown as { getRepository: () => unknown }).getRepository = () =>
      dataSource.getRepository(entity.name);
  }
});

beforeEach(() => {
  reset();
});

afterAll(async () => {
  if (dataSource?.isInitialized) await dataSource.destroy();
});

type Method = "update" | "delete";

const callWrite = (model: typeof Model, method: Method, criteria: unknown, data: Record<string, unknown>) =>
  method === "update" ? model.update(criteria as never, data as never) : model.delete(criteria as never);

const callPlain = (
  model: typeof Model,
  method: Method,
  criteria: unknown,
  data: Record<string, unknown>,
) => {
  const repository = dataSource.getRepository(model.name);
  return method === "update"
    ? repository.update(criteria as never, data as never)
    : repository.delete(criteria as never);
};

const refused = async (promise: Promise<unknown>): Promise<Error & { code?: string }> => {
  try {
    await promise;
  } catch (error) {
    return error as Error & { code?: string };
  }
  throw new Error("the call was accepted");
};

const data = () => ({ name: "next" });
const row = (id: number, extra: Record<string, unknown> = {}) =>
  Object.assign(new WriteUser(), { id, code: `code-${id}`, ...extra });

describe("Model.write criteria over real SQL (A11)", () => {
  const methods: Method[] = ["update", "delete"];

  it("checks every write table cell over method x criteria shape x column kind", async () => {
    type Cell = {
      readonly label: string;
      readonly model: typeof Model;
      readonly criteria: () => unknown;
      readonly outcome: "accept" | "refuse";
      readonly comparePlain?: boolean;
      readonly code?: string;
      readonly message?: string;
      readonly verify?: (sql: string, params: unknown[], method: Method) => void;
    };
    const criteriaParams = (method: Method, params: unknown[]): unknown[] =>
      method === "update" ? params.slice(1) : params;
    const cells: Cell[] = [
      { label: "plain id", model: WriteUser, criteria: () => 1, outcome: "accept", comparePlain: true },
      { label: "id list", model: WriteUser, criteria: () => [1, 2], outcome: "accept", comparePlain: true },
      { label: "string column", model: WriteUser, criteria: () => ({ name: "ada" }), outcome: "accept", comparePlain: true },
      { label: "numeric column", model: WriteUser, criteria: () => ({ age: 42 }), outcome: "accept", comparePlain: true },
      { label: "numeric decimal string", model: WriteUser, criteria: () => ({ age: "42" }), outcome: "accept", comparePlain: true },
      { label: "boolean column", model: WriteUser, criteria: () => ({ isActive: true }), outcome: "accept", comparePlain: true },
      { label: "date column", model: WriteUser, criteria: () => ({ createdAt: new Date("2026-01-01T00:00:00Z") }), outcome: "accept", comparePlain: true },
      { label: "binary string", model: WriteUser, criteria: () => ({ bytes: "bytes" }), outcome: "accept", comparePlain: true },
      { label: "binary Buffer", model: WriteUser, criteria: () => ({ bytes: Buffer.from([1, 2]) }), outcome: "accept", comparePlain: true },
      { label: "binary Uint8Array", model: WriteUser, criteria: () => ({ bytes: new Uint8Array([1, 2]) }), outcome: "accept", comparePlain: true },
      { label: "simple-array string", model: WriteUser, criteria: () => ({ tags: "a,b" }), outcome: "accept", comparePlain: true },
      { label: "json column", model: WriteUser, criteria: () => ({ meta: { a: 1 } }), outcome: "accept", comparePlain: true },
      { label: "json operator", model: WriteUser, criteria: () => ({ meta: In([{ a: 1 }, { b: 2 }]) }), outcome: "accept", comparePlain: true },
      { label: "unknown driver type", model: WriteUser, criteria: () => ({ unknownValue: 2026 }), outcome: "accept", comparePlain: true },
      { label: "operator In", model: WriteUser, criteria: () => ({ age: In([1, 2]) }), outcome: "accept", comparePlain: true },
      { label: "operator Equal", model: WriteUser, criteria: () => ({ age: Equal(7) }), outcome: "accept", comparePlain: true },
      { label: "operator LessThan", model: WriteUser, criteria: () => ({ age: LessThan(7) }), outcome: "accept", comparePlain: true },
      { label: "operator Not", model: WriteUser, criteria: () => ({ age: Not(7) }), outcome: "accept", comparePlain: true },
      { label: "operator IsNull", model: WriteUser, criteria: () => ({ bytes: IsNull() }), outcome: "accept", comparePlain: true },
      { label: "operator Raw", model: WriteUser, criteria: () => ({ age: Raw((alias) => `${alias} > 1`) }), outcome: "accept", comparePlain: false },
      { label: "OR array", model: WriteUser, criteria: () => [{ id: 1 }, { name: "ada" }], outcome: "accept", comparePlain: true },
      { label: "relation entity", model: WriteUser, criteria: () => ({ manager: row(7) }), outcome: "accept", comparePlain: true },
      { label: "relation key object", model: WriteUser, criteria: () => ({ manager: { id: 7 } }), outcome: "accept", comparePlain: true },
      { label: "relation operator", model: WriteUser, criteria: () => ({ manager: In([row(7)]) }), outcome: "accept", comparePlain: false, verify: (_sql, params, method) => expect(criteriaParams(method, params)).toEqual([7]) },
      { label: "relation non-pk object", model: WriteUser, criteria: () => ({ owned: { code: "ada" } }), outcome: "accept", comparePlain: true },
      { label: "transformer direct", model: WriteUser, criteria: () => ({ transformed: "ada" }), outcome: "accept", comparePlain: true, verify: (_sql, params, method) => { expect(criteriaParams(method, params)).toEqual(["xada"]); expect(prefixCalls).toBe(1); } },
      { label: "transformer In", model: WriteUser, criteria: () => ({ transformed: In(["ada", "bob"]) }), outcome: "accept", comparePlain: false, verify: (_sql, params, method) => { expect(criteriaParams(method, params)).toEqual(["xada", "xbob"]); expect(prefixCalls).toBe(2); } },
      { label: "composite key", model: WriteLocale, criteria: () => ({ id: 1, locale: "en" }), outcome: "accept", comparePlain: true },
      { label: "composite key OR", model: WriteLocale, criteria: () => [{ id: 1, locale: "en" }, { id: 2, locale: "fr" }], outcome: "accept", comparePlain: true },
      { label: "overridden primaryKey object", model: WriteOverride, criteria: () => ({ slug: "ada" }), outcome: "accept", comparePlain: true },
      { label: "overridden primaryKey id", model: WriteOverride, criteria: () => "ada", outcome: "accept", comparePlain: false, verify: (sql, params, method) => { expect(sql).toContain("`slug` IN (?)"); expect(criteriaParams(method, params)).toEqual(["ada"]); } },
      { label: "Date id", model: WriteDateKey, criteria: () => new Date("2026-01-01T00:00:00Z"), outcome: "accept", comparePlain: false, verify: (_sql, params, method) => { expect(criteriaParams(method, params)[0]).toBeInstanceOf(Date); } },
      { label: "binary key Buffer", model: WriteBinaryKey, criteria: () => Buffer.from([1, 2]), outcome: "accept", comparePlain: false, verify: (_sql, params, method) => expect(criteriaParams(method, params)[0]).toEqual(Buffer.from([1, 2])) },
      { label: "binary key Uint8Array", model: WriteBinaryKey, criteria: () => new Uint8Array([1, 2]), outcome: "accept", comparePlain: false },
      { label: "transformer key", model: WriteTransformerKey, criteria: () => "7", outcome: "accept", comparePlain: true, verify: (_sql, params, method) => { expect(criteriaParams(method, params)).toEqual(["key-7"]); expect(keyCalls).toBe(1); } },
      { label: "relation target transformer", model: WriteOwner, criteria: () => ({ target: { id: "7" } }), outcome: "accept", comparePlain: false, verify: (_sql, params, method) => { expect(criteriaParams(method, params)).toEqual(["item-7"]); expect(itemCalls).toBe(1); } },
      { label: "string column number", model: WriteUser, criteria: () => ({ name: 42 }), outcome: "refuse", code: "COLUMN_VALUE_TYPE", message: '"name" is a string column' },
      { label: "numeric column bad string", model: WriteUser, criteria: () => ({ age: "abc" }), outcome: "refuse", code: "COLUMN_VALUE_TYPE" },
      { label: "boolean column bad", model: WriteUser, criteria: () => ({ isActive: "yes" }), outcome: "refuse", code: "COLUMN_VALUE_TYPE" },
      { label: "date column Buffer", model: WriteUser, criteria: () => ({ createdAt: Buffer.from("x") }), outcome: "refuse", code: "COLUMN_VALUE_TYPE" },
      { label: "binary number", model: WriteUser, criteria: () => ({ bytes: 42 }), outcome: "refuse", code: "COLUMN_VALUE_TYPE", message: '"bytes" is a binary column' },
      { label: "binary boolean", model: WriteUser, criteria: () => ({ bytes: true }), outcome: "refuse", code: "COLUMN_VALUE_TYPE" },
      { label: "binary bigint", model: WriteUser, criteria: () => ({ bytes: 1n }), outcome: "refuse", code: "COLUMN_VALUE_TYPE" },
      { label: "simple-array number", model: WriteUser, criteria: () => ({ tags: 42 }), outcome: "refuse", code: "COLUMN_VALUE_TYPE", message: '"tags" is a string column' },
      { label: "bad id string", model: WriteUser, criteria: () => "bad", outcome: "refuse", code: "COLUMN_VALUE_TYPE" },
      { label: "bad id list", model: WriteUser, criteria: () => [1, "bad"], outcome: "refuse", code: "COLUMN_VALUE_TYPE" },
      { label: "empty list", model: WriteUser, criteria: () => [], outcome: "refuse", message: "at least one condition" },
      { label: "empty object", model: WriteUser, criteria: () => ({}), outcome: "refuse", message: "at least one condition" },
      { label: "null root", model: WriteUser, criteria: () => null, outcome: "refuse", message: "at least one condition" },
      { label: "undefined root", model: WriteUser, criteria: () => undefined, outcome: "refuse", message: "at least one condition" },
      { label: "null column", model: WriteUser, criteria: () => ({ name: null }), outcome: "refuse", message: 'cannot filter "name" with null' },
      { label: "undefined column", model: WriteUser, criteria: () => ({ name: undefined }), outcome: "refuse", message: 'cannot filter "name" with undefined' },
      { label: "credential column", model: WriteUser, criteria: () => ({ password: "secret" }), outcome: "refuse", message: "cannot look a user up by password" },
      { label: "unknown column", model: WriteUser, criteria: () => ({ nope: 1 }), outcome: "refuse", message: 'Property "nope" was not found' },
      { label: "deeper relation", model: WriteUser, criteria: () => ({ manager: { manager: { id: 1 } } }), outcome: "refuse", message: 'cannot filter through the relation "manager.manager"' },
      { label: "relation array", model: WriteUser, criteria: () => ({ manager: [{ id: 1 }] }), outcome: "refuse", message: "relation array" },
      { label: "relation primitive", model: WriteUser, criteria: () => ({ manager: 1 }), outcome: "refuse", message: "is a relation" },
      { label: "relation to-many", model: WriteUser, criteria: () => ({ comments: [{ id: 1 }] }), outcome: "refuse", message: "has no join column" },
      { label: "relation zero key", model: WriteUser, criteria: () => ({ manager: { id: 0 } }), outcome: "refuse", message: 'referenced column "id" has no value' },
    ];

    for (const method of methods) {
      for (const cell of cells) {
        reset();
        const criteria = cell.criteria();
        if (cell.outcome === "refuse") {
          const error = await refused(callWrite(cell.model, method, criteria, data()));
          expect(executed, `${method} ${cell.label}`).toEqual([]);
          if (cell.code !== undefined) expect(error.code, `${method} ${cell.label}`).toBe(cell.code);
          if (cell.message !== undefined) expect(error.message, `${method} ${cell.label}`).toContain(cell.message);
          continue;
        }
        await callWrite(cell.model, method, criteria, data());
        const query = lastQuery();
        expect(executed, `${method} ${cell.label}`).toHaveLength(1);
        cell.verify?.(query.sql, query.params, method);
        if (cell.comparePlain) {
          reset();
          await callPlain(cell.model, method, cell.criteria(), data());
          const plainQuery = lastQuery();
          expect(query.sql, `${method} ${cell.label} SQL`).toBe(plainQuery.sql);
          expect(query.params, `${method} ${cell.label} parameters`).toEqual(plainQuery.params);
        }
      }
    }
  });

  it("keeps the model's transformer applied once in writes and counts operators against the budget", async () => {
    await WriteUser.update({ transformed: Equal("ada") }, { name: "next" });
    expect(lastQuery().params).toEqual(["next", "xada"]);
    expect(prefixCalls).toBe(1);

    reset();
    await WriteUser.update({ transformed: Not(In(["ada", "bob"])) }, { name: "next" });
    expect(lastQuery().params).toEqual(["next", "xada", "xbob"]);
    expect(prefixCalls).toBe(2);

    reset();
    await WriteUser.update({ transformed: Not(IsNull()) }, { name: "next" });
    expect(lastQuery().sql).toContain("NOT(`transformed` IS NULL)");
    expect(prefixCalls).toBe(0);

    reset();
    await WriteUser.update(
      { transformed: Raw((alias) => `LOWER(${alias}) = :value`, { value: "ada" }) },
      { name: "next" },
    );
    expect(lastQuery().sql).toContain("LOWER(`transformed`) = ?");
    expect(lastQuery().params).toEqual(["next", "ada"]);
    expect(prefixCalls).toBe(0);

    reset();
    await WriteUser.update({ transformed: Not(Equal("ada")) }, { name: "next" });
    expect(lastQuery().sql).toContain("NOT(`transformed` = ?)");
    expect(lastQuery().params).toEqual(["next", "xada"]);
    expect(prefixCalls).toBe(1);

    reset();
    const bad = await refused(WriteUser.update({ transformed: 1 as never }, { name: "next" }));
    expect(bad).toBeInstanceOf(TypeError);
    expect(executed).toEqual([]);

    reset();
    const raw = await refused(WriteUser.update({ transformed: Raw("1 = 1") }, { name: "next" }));
    expect(raw.message).toContain("Raw(sql) is not supported on transformer column");
    expect(executed).toEqual([]);
  });

  it("refuses writes with a malformed relation object and keeps the table's nested entity/credential rules", async () => {
    const noKey = await refused(WriteUser.update({ manager: { name: "ada" } } as never, { name: "next" }));
    expect(noKey.message).toContain("referenced column");
    const entity = Object.assign(new WriteUser(), { name: "ada" });
    const noId = await refused(WriteUser.update({ manager: entity } as never, { name: "next" }));
    expect(noId.message).toContain("takes a nested entity only by its primary key");
    const credential = await refused(WriteUser.update({ manager: { password: "x" } } as never, { name: "next" }));
    expect(credential.message).toContain("cannot look a user up by password");
    expect(executed).toEqual([]);
  });

  it("applies the finder's edge rules to write criteria", async () => {
    const cases: Array<unknown> = [
      new WriteUser(),
      { toString: () => "name = 'x'" },
      { length: 1e9, id: 1 },
      { name: { nested: 1 } },
      { name: [{}] },
      { name: [null] },
      { name: { password: "x" } },
    ];
    for (const criteria of cases) {
      reset();
      await expect(WriteUser.update(criteria as never, { name: "next" }), JSON.stringify(criteria)).rejects.toThrow();
      expect(executed).toEqual([]);
    }

    reset();
    const proto = JSON.parse('{"__proto__":{"id":1}}');
    await expect(WriteUser.delete(proto)).rejects.toThrow('Property "__proto__" was not found');
    expect(executed).toEqual([]);

    const hidden = { name: "ada" };
    Object.defineProperty(hidden, "password", { value: "secret", enumerable: false });
    await expect(WriteUser.delete(hidden)).rejects.toThrow("cannot look a user up by password");
    expect(executed).toEqual([]);

    await WriteUser.delete({ name: "a".repeat(100_000) });
    expect(lastQuery().params).toEqual(["a".repeat(100_000)]);
    await WriteUser.delete({ name: "pässwörd\u0000\u0001\uD800" });
    expect(lastQuery().params).toEqual(["pässwörd\u0000\u0001\uD800"]);

    reset();
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      reset();
      const error = await refused(WriteUser.update(value as never, { name: "next" }));
      expect(error.code).toBe("COLUMN_VALUE_TYPE");
      expect(executed).toEqual([]);
    }

    reset();
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY]) {
      reset();
      await expect(WriteUser.update({ age: value } as never, { name: "next" })).rejects.toThrow();
      expect(executed).toEqual([]);
    }
    for (const value of ["1e3", new Date(0), Buffer.from("x")]) {
      reset();
      const error = await refused(WriteUser.update({ age: value } as never, { name: "next" }));
      expect(error.code).toBe("COLUMN_VALUE_TYPE");
      expect(executed).toEqual([]);
    }

    const inherited = Object.create({ password: "x" }) as Record<string, unknown>;
    await expect(WriteUser.delete(inherited as never)).rejects.toThrow("cannot look a user up by password");
    expect(executed).toEqual([]);

    const hiddenField = {};
    Object.defineProperty(hiddenField, "name", { value: "ada", enumerable: false });
    await expect(WriteUser.delete(hiddenField)).rejects.toThrow("at least one condition");
    expect(executed).toEqual([]);
  });

  it("rejects instead of throwing synchronously for every method touched by A11", async () => {
    const rejecting = [
      () => WriteUser.update({} as never, { name: "next" }),
      () => WriteUser.delete({} as never),
      () => WriteUser.findByIds(1 as never),
      () => WriteUser.preload("x" as never),
    ];
    for (const call of rejecting) {
      let promise: Promise<unknown> | undefined;
      expect(() => {
        promise = call();
      }).not.toThrow();
      expect(promise).toBeInstanceOf(Promise);
      await expect(promise).rejects.toBeDefined();
    }
    let missing: Promise<unknown> | undefined;
    expect(() => {
      missing = WriteUser.findOneById({} as never);
    }).not.toThrow();
    expect(missing).toBeInstanceOf(Promise);
    await expect(missing).resolves.toBeNull();
  });
});

describe("Model id lookups and preload over real SQL (A11)", () => {
  it("findByIds leaves out keys that do not fit, returns [] with no query when none is left, and binds valid keys", async () => {
    reset();
    await expect(WriteUser.findByIds([1, 2])).resolves.toEqual([]);
    expect(lastQuery().sql).toContain("`WriteUser`.`id` IN (?, ?)");
    expect(lastQuery().params).toEqual([1, 2]);

    reset();
    await expect(WriteUser.findByIds([1, "bad", 2, null, undefined, {}, [1]])).resolves.toEqual([]);
    expect(lastQuery().sql).toContain("`WriteUser`.`id` IN (?, ?)");
    expect(lastQuery().params).toEqual([1, 2]);

    reset();
    await expect(WriteUser.findByIds(["bad", Number.NaN, Number.POSITIVE_INFINITY])).resolves.toEqual([]);
    expect(executed).toEqual([]);

    reset();
    await expect(WriteUser.findByIds([])).resolves.toEqual([]);
    expect(executed).toEqual([]);

    reset();
    for (const notArray of [1, "1", {}, null, undefined]) {
      reset();
      const error = await refused(WriteUser.findByIds(notArray as never));
      expect(error).toBeInstanceOf(TypeError);
      expect(error.message).toContain("takes an array of ids");
      expect(executed).toEqual([]);
    }
  });

  it("checks id maps on findByIds and findOneById, including composite keys and binary keys", async () => {
    reset();
    await expect(WriteUser.findByIds([{ id: 1 }, { id: "bad" }, { id: 2, name: "ignored" }])).resolves.toEqual([]);
    expect(lastQuery().params).toEqual([1, 2]);

    reset();
    await expect(WriteUser.findByIds([{ id: "bad" }])).resolves.toEqual([]);
    expect(executed).toEqual([]);

    reset();
    await expect(WriteLocale.findByIds([{ id: 1, locale: "en" }, { id: "bad", locale: "en" }, { id: 2, locale: 3 }])).resolves.toEqual([]);
    expect(lastQuery().sql).toContain("`WriteLocale`.`id` = ?");
    expect(lastQuery().params).toEqual([1, "en"]);

    reset();
    await expect(WriteLocale.findByIds([1, { id: 1 }] as never)).resolves.toEqual([]);
    expect(executed).toEqual([]);

    reset();
    await expect(WriteBinaryKey.findByIds([Buffer.from([1, 2]), new Uint8Array([3, 4]), 5])).resolves.toEqual([]);
    expect(lastQuery().params).toEqual([Buffer.from([1, 2]), new Uint8Array([3, 4])]);
  });

  it("findOneById resolves null for a key that does not fit and queries a fitting key", async () => {
    reset();
    await expect(WriteUser.findOneById(1)).resolves.toBeNull();
    expect(lastQuery().sql).toContain("`WriteUser`.`id` IN (?)");
    expect(lastQuery().sql).toContain("LIMIT 1");
    expect(lastQuery().params).toEqual([1]);

    reset();
    await expect(WriteUser.findOneById({ id: 1 })).resolves.toBeNull();
    expect(lastQuery().params).toEqual([1]);

    reset();
    for (const id of [
      "bad",
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      {},
      [],
      null,
      undefined,
      { id: "bad" },
      { length: 1e9 },
      new Date(Number.NaN),
    ]) {
      reset();
      await expect(WriteUser.findOneById(id as never), String(id)).resolves.toBeNull();
      expect(executed).toEqual([]);
    }

    reset();
    await expect(WriteLocale.findOneById({ id: 1, locale: "en" })).resolves.toBeNull();
    expect(lastQuery().sql).toContain("`WriteLocale`.`id` = ?");
    expect(lastQuery().params).toEqual([1, "en"]);

    reset();
    await expect(WriteLocale.findOneById(1 as never)).resolves.toBeNull();
    expect(executed).toEqual([]);

    const date = new Date("2026-01-01T00:00:00Z");
    reset();
    await expect(WriteDateKey.findOneById(date)).resolves.toBeNull();
    expect(lastQuery().params).toEqual([date]);

    reset();
    await expect(WriteDateKey.findByIds([date, 42 as never])).resolves.toEqual([]);
    expect(lastQuery().params).toEqual([date]);
  });

  it("checks an overridden primaryKey on findByIds and findOneById", async () => {
    reset();
    await expect(WriteOverride.findOneById("ada")).resolves.toBeNull();
    expect(lastQuery().sql).toContain("`WriteOverride`.`slug` = ?");
    expect(lastQuery().sql).toContain("LIMIT 1");
    expect(lastQuery().params).toEqual(["ada"]);

    reset();
    await expect(WriteOverride.findOneById(1 as never)).resolves.toBeNull();
    expect(executed).toEqual([]);

    reset();
    await expect(WriteOverride.findByIds(["ada", 1, "bob"])).resolves.toEqual([]);
    expect(lastQuery().sql).toContain("`WriteOverride`.`slug` IN (?, ?)");
    expect(lastQuery().params).toEqual(["ada", "bob"]);

    reset();
    await expect(WriteOverride.findByIds([{ slug: "ada" }, { id: 1 }])).resolves.toEqual([]);
    expect(lastQuery().params).toEqual(["ada"]);
  });

  it("preload resolves undefined for a primary key that does not fit before any query", async () => {
    reset();
    await expect(WriteUser.preload({ id: "bad" } as never)).resolves.toBeUndefined();
    expect(executed).toEqual([]);

    reset();
    await expect(WriteLocale.preload({ id: 1, locale: 2 } as never)).resolves.toBeUndefined();
    expect(executed).toEqual([]);

    reset();
    await expect(WriteDateKey.preload({ id: 42 } as never)).resolves.toBeUndefined();
    expect(executed).toEqual([]);

    for (const id of [Number.NaN, Number.POSITIVE_INFINITY, {}, [], { length: 1e9 }, new Date(Number.NaN)]) {
      reset();
      await expect(WriteUser.preload({ id } as never), String(id)).resolves.toBeUndefined();
      expect(executed).toEqual([]);
    }

    reset();
    await expect(WriteUser.preload({ id: 1, name: "ada" } as never)).resolves.toBeUndefined();
    expect(lastQuery().sql).toContain("`WriteUser`.`id` IN (?)");
    expect(lastQuery().params).toEqual([1]);

    reset();
    const missing = await refused(WriteUser.preload({ name: "ada" } as never));
    expect(String(missing.message ?? missing)).toContain("does not have a primary column");
    expect(executed).toEqual([]);
  });
});

describe("binary columns and simple-array over real SQL (A11)", () => {
  const refusal = async (work: () => Promise<unknown>): Promise<Error & { code?: string }> => {
    try {
      await work();
    } catch (error) {
      return error as Error & { code?: string };
    }
    throw new Error("the call was accepted");
  };

  it("binary columns take a string, a Buffer or a Uint8Array in finders, operators, arrays and where()", async () => {
    for (const value of ["text", Buffer.from([1, 2]), new Uint8Array([1, 2])]) {
      reset();
      await WriteUser.findOneBy({ bytes: value } as never);
      expect(jsonSafeParams(lastQuery().params)).toEqual(jsonSafeParams([value]));
      reset();
      await WriteUser.findOneBy({ bytes: In([value]) } as never);
      expect(jsonSafeParams(lastQuery().params)).toEqual(jsonSafeParams([value]));
      reset();
      await WriteUser.findOneBy({ bytes: Equal(value) } as never);
      expect(jsonSafeParams(lastQuery().params)).toEqual(jsonSafeParams([value]));
      reset();
      await WriteUser.findOneBy({ bytes: [value] } as never);
      expect(jsonSafeParams(lastQuery().params)).toEqual(jsonSafeParams([[value]]));
      reset();
      await expect(WriteUser.query().where("bytes", value as never).limit(1).first()).resolves.toBeNull();
      expect(lastQuery().sql).toContain("`WriteUser`.`bytes` = ?");
      expect(jsonSafeParams(lastQuery().params)).toEqual(jsonSafeParams([value]));
      reset();
      await expect(WriteUser.query().where("bytes", "in", [value] as never).limit(1).first()).resolves.toBeNull();
      expect(lastQuery().sql).toContain("`WriteUser`.`bytes` IN (?)");
      expect(jsonSafeParams(lastQuery().params)).toEqual(jsonSafeParams([value]));
    }

    for (const value of [1, true, 1n, new Date("2026-01-01T00:00:00Z")]) {
      reset();
      const finder = await refusal(() => WriteUser.findOneBy({ bytes: value } as never));
      expect(finder.code).toBe("COLUMN_VALUE_TYPE");
      expect(finder.message).toContain('"bytes" is a binary column');
      expect(executed).toEqual([]);

      const operator = await refusal(() => WriteUser.findOneBy({ bytes: In([value]) } as never));
      expect(operator.code).toBe("COLUMN_VALUE_TYPE");
      expect(executed).toEqual([]);

      const array = await refusal(() => WriteUser.findOneBy({ bytes: [value] } as never));
      expect(array.code).toBe("COLUMN_VALUE_TYPE");
      expect(executed).toEqual([]);

      expect(() => WriteUser.query().where("bytes", value as never).get()).toThrow("takes a string, a Buffer or a Uint8Array");
    }
  });

  it("simple-array follows the string rule and keeps the serialized string and In() working", async () => {
    reset();
    await WriteUser.findOneBy({ tags: "a,b" } as never);
    expect(lastQuery().params).toEqual(["a,b"]);
    reset();
    await WriteUser.findOneBy({ tags: In(["a", "b"]) } as never);
    expect(lastQuery().params).toEqual(["a", "b"]);
    reset();
    await expect(WriteUser.query().where("tags", "a,b").limit(1).first()).resolves.toBeNull();
    expect(lastQuery().params).toEqual(["a,b"]);
    reset();
    await expect(WriteUser.query().where("tags", "in", ["a", "b"]).limit(1).first()).resolves.toBeNull();
    expect(lastQuery().params).toEqual(["a", "b"]);

    for (const value of [42, true, 1n]) {
      reset();
      const finder = await refusal(() => WriteUser.findOneBy({ tags: value } as never));
      expect(finder.code).toBe("COLUMN_VALUE_TYPE");
      expect(finder.message).toContain('"tags" is a string column');
      expect(executed).toEqual([]);
      expect(() => WriteUser.query().where("tags", value as never).get()).toThrow('takes a string for "tags"');
    }

    // An array is a list of string leaves on a plain scalar column, as TypeORM binds it; array of numbers is refused.
    reset();
    await WriteUser.findOneBy({ tags: ["a", "b"] } as never);
    expect(lastQuery().params).toEqual([["a", "b"]]);
    reset();
    const array = await refusal(() => WriteUser.findOneBy({ tags: [42] } as never));
    expect(array.code).toBe("COLUMN_VALUE_TYPE");
    expect(executed).toEqual([]);
  });
});

function jsonSafeParams(params: unknown[]): unknown[] {
  return params.map((value) => {
    if (Buffer.isBuffer(value) || value instanceof Uint8Array) return Array.from(value as Uint8Array);
    return value;
  });
}
