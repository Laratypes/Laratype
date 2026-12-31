// Write criteria (update/delete), preload keys, binary columns and simple-array
// over real TypeORM metadata, SQL and parameters with a fake query runner (docs/v1/database.md > Model).
import "reflect-metadata";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  And,
  DataSource,
  EntitySchema,
  Equal,
  In,
  IsNull,
  LessThan,
  Not,
  Or,
  Raw,
} from "typeorm";
import Model from "../src/eloquent/Model";
import ModelError from "../src/exceptions/ModelError";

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

let tolerantKeyCalls: unknown[] = [];
const tolerantKeyTransformer = {
  to: (value: unknown) => {
    tolerantKeyCalls.push(value);
    if (value === null || value === undefined) return 99;
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && /^-?\d+$/.test(value)) return Number(value);
    throw new TypeError("expected a number");
  },
  from: (value: unknown) => value,
};

let emptyArrayCalls = 0;
const emptyArrayScalarTransformer = {
  to: (value: unknown) => {
    emptyArrayCalls += 1;
    if (Array.isArray(value)) return value.length === 0 ? "empty-array" : value.join(",");
    return value;
  },
  from: (value: unknown) => value,
};

const identityArrayTransformer = {
  to: (value: unknown) => value,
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
    "arrayScalar",
    "arrayNonScalar",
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
  declare arrayScalar: string;
  declare arrayNonScalar: unknown;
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

class WriteLooseKey extends Model {
  static override readonly fillable = ["name"];
  declare id: number;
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

class WriteEmbeddedKeyValue {
  declare a: number;
}

class WriteEmbeddedKey extends Model {
  static override readonly fillable = ["name"];
  declare key: WriteEmbeddedKeyValue;
  declare name: string;
}

class WriteEmbeddedPathKey extends Model {
  static override readonly fillable = ["name"];
  declare key: WriteEmbeddedKeyValue;
  declare name: string;
  static override get primaryKey(): string {
    return "key.a";
  }
}

class WriteEmbeddedWrongKey extends Model {
  static override readonly fillable = ["name"];
  declare key: WriteEmbeddedKeyValue;
  declare name: string;
  static override get primaryKey(): string {
    return "name";
  }
}

class WriteStiParent extends Model {
  static override readonly fillable = ["name"];
  declare id: number;
  declare name: string;
  declare kind: string;
}

class WriteStiChild extends WriteStiParent {}

class WriteEmbeddedDetails {
  declare label: string;
}

class WriteEmbedded extends Model {
  static override readonly fillable = ["name"];
  declare id: number;
  declare name: string;
  declare details: WriteEmbeddedDetails;
}

class WriteCompositeOverride extends Model {
  static override readonly fillable = ["name"];
  declare id: number;
  declare locale: string;
  declare name: string;
  static override get primaryKey(): string {
    return "id";
  }
}

class WriteCompositeOwner extends Model {
  static override readonly fillable = ["name"];
  declare id: number;
  declare name: string;
  declare ownerId: number | null;
  declare ownerLocale: string | null;
  declare owner: WriteLocale | null;
}

class WriteEmbeddedOwner extends Model {
  static override readonly fillable = ["name"];
  declare id: number;
  declare name: string;
  declare embedded: WriteEmbeddedKey | null;
}

class EmptyEmbedFilter {
  get label(): string | undefined {
    return undefined;
  }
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
    arrayScalar: { type: String, transformer: emptyArrayScalarTransformer },
    arrayNonScalar: { type: String, transformer: identityArrayTransformer },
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

const looseKeySchema = new EntitySchema({
  name: "WriteLooseKey",
  tableName: "write_loose_key",
  target: WriteLooseKey,
  columns: {
    id: { type: Number, primary: true, transformer: tolerantKeyTransformer },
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

const embeddedKeyValueSchema = new EntitySchema({
  name: "WriteEmbeddedKeyValue",
  columns: {
    a: { type: Number, primary: true },
  },
});

const embeddedKeySchema = new EntitySchema({
  name: "WriteEmbeddedKey",
  tableName: "write_embedded_key",
  target: WriteEmbeddedKey,
  columns: {
    name: { type: String },
  },
  embeddeds: {
    key: { schema: embeddedKeyValueSchema, prefix: "key" },
  },
});

const embeddedPathKeySchema = new EntitySchema({
  name: "WriteEmbeddedPathKey",
  tableName: "write_embedded_path_key",
  target: WriteEmbeddedPathKey,
  columns: {
    name: { type: String },
  },
  embeddeds: {
    key: { schema: embeddedKeyValueSchema, prefix: "key" },
  },
});

const embeddedWrongKeySchema = new EntitySchema({
  name: "WriteEmbeddedWrongKey",
  tableName: "write_embedded_wrong_key",
  target: WriteEmbeddedWrongKey,
  columns: {
    name: { type: String },
  },
  embeddeds: {
    key: { schema: embeddedKeyValueSchema, prefix: "key" },
  },
});

const stiParentSchema = new EntitySchema({
  name: "WriteStiParent",
  tableName: "write_sti_parent",
  target: WriteStiParent,
  inheritance: { pattern: "STI", column: { name: "kind", type: "varchar" } },
  columns: {
    id: { type: Number, primary: true },
    name: { type: String },
  },
});

const stiChildSchema = new EntitySchema({
  name: "WriteStiChild",
  target: WriteStiChild,
  type: "entity-child",
  discriminatorValue: "child",
  columns: {},
});

const embeddedDetailsSchema = new EntitySchema({
  name: "WriteEmbeddedDetails",
  columns: {
    label: { type: String },
  },
});

const embeddedSchema = new EntitySchema({
  name: "WriteEmbedded",
  tableName: "write_embedded",
  target: WriteEmbedded,
  columns: {
    id: { type: Number, primary: true },
    name: { type: String },
  },
  embeddeds: {
    details: { schema: embeddedDetailsSchema, prefix: "details" },
  },
});

const compositeOverrideSchema = new EntitySchema({
  name: "WriteCompositeOverride",
  tableName: "write_composite_override",
  target: WriteCompositeOverride,
  columns: {
    id: { type: Number, primary: true },
    locale: { type: String, primary: true },
    name: { type: String },
  },
});

const compositeOwnerSchema = new EntitySchema({
  name: "WriteCompositeOwner",
  tableName: "write_composite_owner",
  target: WriteCompositeOwner,
  columns: {
    id: { type: Number, primary: true },
    name: { type: String },
  },
  relations: {
    owner: {
      type: "many-to-one",
      target: "WriteLocale",
      joinColumn: [
        { name: "ownerId", referencedColumnName: "id" },
        { name: "ownerLocale", referencedColumnName: "locale" },
      ],
      nullable: true,
    },
  },
});

const embeddedOwnerSchema = new EntitySchema({
  name: "WriteEmbeddedOwner",
  tableName: "write_embedded_owner",
  target: WriteEmbeddedOwner,
  columns: {
    id: { type: Number, primary: true },
    name: { type: String },
  },
  relations: {
    embedded: {
      type: "many-to-one",
      target: "WriteEmbeddedKey",
      nullable: true,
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
  tolerantKeyCalls = [];
  emptyArrayCalls = 0;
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
      looseKeySchema,
      targetSchema,
      ownerSchema,
      embeddedKeySchema,
      embeddedPathKeySchema,
      embeddedWrongKeySchema,
      stiParentSchema,
      stiChildSchema,
      embeddedSchema,
      compositeOverrideSchema,
      compositeOwnerSchema,
      embeddedOwnerSchema,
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
    WriteLooseKey,
    WriteTarget,
    WriteOwner,
    WriteEmbeddedKey,
    WriteEmbeddedPathKey,
    WriteEmbeddedWrongKey,
    WriteStiParent,
    WriteStiChild,
    WriteEmbedded,
    WriteCompositeOverride,
    WriteCompositeOwner,
    WriteEmbeddedOwner,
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

const extractWhereCondition = (sql: string): string => {
  const match = /\bWHERE\b([\s\S]*?)(?:\s+LIMIT\s+\d+)?$/i.exec(sql);
  expect(match, sql).not.toBeNull();
  return match![1]!.trim();
};

const normalizedCondition = (condition: string): string =>
  condition
    .replace(/`[^`]+`\./g, "")
    .replace(/[()]/g, "")
    .replace(/\s+/g, " ")
    .trim();

const findOneByQuery = async (model: typeof Model, criteria: unknown) => {
  reset();
  await expect(model.findOneBy(criteria as never)).resolves.toBeNull();
  expect(executed).toHaveLength(1);
  return lastQuery();
};

const compareConditionWithFinder = async (
  model: typeof Model,
  criteria: () => unknown,
  writeQuery: { sql: string; params: unknown[] },
  method: Method,
) => {
  const finder = await findOneByQuery(model, criteria());
  expect(normalizedCondition(extractWhereCondition(writeQuery.sql))).toBe(
    normalizedCondition(extractWhereCondition(finder.sql)),
  );
  expect(writeQuery.params.slice(method === "update" ? 1 : 0)).toEqual(finder.params);
};

const compareWithPlain = async (
  runModel: () => Promise<unknown>,
  runPlain: () => Promise<unknown>,
): Promise<void> => {
  reset();
  await runModel();
  expect(executed).toHaveLength(1);
  const modelQuery = lastQuery();
  reset();
  await runPlain();
  expect(executed).toHaveLength(1);
  const plainQuery = lastQuery();
  expect(modelQuery.sql).toBe(plainQuery.sql);
  expect(modelQuery.params).toEqual(plainQuery.params);
};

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
      { label: "overridden primaryKey id map", model: WriteOverride, criteria: () => ({ id: 1 }), outcome: "accept", comparePlain: true },
      { label: "overridden primaryKey id", model: WriteOverride, criteria: () => "ada", outcome: "refuse", message: 'WriteOverride primaryKey "slug" is not the mapped primary key "id"' },
      { label: "overridden primaryKey id list", model: WriteOverride, criteria: () => ["ada", "bob"], outcome: "refuse", message: "pass a where object" },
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

  it("refuses reserved and conflicting Raw() parameter names while keeping equal and distinct names", async () => {
    type RawCell = {
      readonly label: string;
      readonly criteria: () => unknown;
      readonly outcome: "accept" | "refuse";
      readonly parameter?: string;
      readonly verify?: (sql: string, params: unknown[], method: Method) => void;
    };
    const cells: RawCell[] = [
      {
        label: "reserved parameter after generated write parameter",
        criteria: () => ({
          age: 1,
          name: Raw((alias) => `${alias} = :laratype_write_0`, { laratype_write_0: "raw" }),
        }),
        outcome: "refuse",
        parameter: "laratype_write_0",
      },
      {
        label: "reserved parameter before generated write parameter",
        criteria: () => ({
          name: Raw((alias) => `${alias} = :laratype_write_0`, { laratype_write_0: "raw" }),
          age: 1,
        }),
        outcome: "refuse",
        parameter: "laratype_write_0",
      },
      {
        label: "reserved parameter with another parameter first",
        criteria: () => ({
          name: Raw((alias) => `${alias} = :laratype_write_0`, {
            other: "keep",
            laratype_write_0: "raw",
          }),
        }),
        outcome: "refuse",
        parameter: "laratype_write_0",
      },
      {
        label: "reserved parameter with another parameter last",
        criteria: () => ({
          name: Raw((alias) => `${alias} = :laratype_write_0`, {
            laratype_write_0: "raw",
            other: "keep",
          }),
        }),
        outcome: "refuse",
        parameter: "laratype_write_0",
      },
      {
        label: "reserved parameter inside And",
        criteria: () => ({
          name: And(
            Raw((alias) => `${alias} = :laratype_write_0`, { laratype_write_0: "and" }),
            Raw((alias) => `${alias} != 'z'`),
          ),
        }),
        outcome: "refuse",
        parameter: "laratype_write_0",
      },
      {
        label: "reserved parameter inside Or",
        criteria: () => ({
          name: Or(
            Raw((alias) => `${alias} = :laratype_write_0`, { laratype_write_0: "or" }),
            Raw((alias) => `${alias} = 'z'`),
          ),
        }),
        outcome: "refuse",
        parameter: "laratype_write_0",
      },
      {
        label: "reserved parameter inside Not",
        criteria: () => ({
          name: Not(Raw((alias) => `${alias} = :laratype_write_0`, { laratype_write_0: "not" })),
        }),
        outcome: "refuse",
        parameter: "laratype_write_0",
      },
      {
        label: "reserved parameter on a relation join column",
        criteria: () => ({
          manager: {
            id: Raw((alias) => `${alias} = :laratype_write_0`, { laratype_write_0: 7 }),
          },
        }),
        outcome: "refuse",
        parameter: "laratype_write_0",
      },
      {
        label: "conflicting same-name parameters in two OR branches",
        criteria: () => [
          { name: Raw((alias) => `${alias} = :shared`, { shared: "first" }) },
          { code: Raw((alias) => `${alias} = :shared`, { shared: "second" }) },
        ],
        outcome: "refuse",
        parameter: "shared",
      },
      {
        label: "two Raws with the same name and different values",
        criteria: () => ({
          name: Raw((alias) => `${alias} = :dup`, { dup: "one" }),
          code: Raw((alias) => `${alias} = :dup`, { dup: "two" }),
        }),
        outcome: "refuse",
        parameter: "dup",
      },
      {
        label: "two Raws with the same name and equal values",
        criteria: () => ({
          name: Raw((alias) => `${alias} = :same`, { same: "same" }),
          code: Raw((alias) => `${alias} = :same`, { same: "same" }),
        }),
        outcome: "accept",
        verify: (sql, params, method) => {
          expect(sql).toContain("`name` = ?");
          expect(sql).toContain("`code` = ?");
          expect(method === "update" ? params.slice(1) : params).toEqual(["same", "same"]);
        },
      },
      {
        label: "two Raws with different names",
        criteria: () => ({
          name: Raw((alias) => `${alias} = :left`, { left: "L" }),
          code: Raw((alias) => `${alias} = :right`, { right: "R" }),
        }),
        outcome: "accept",
        verify: (sql, params, method) => {
          expect(sql).toContain("`name` = ?");
          expect(sql).toContain("`code` = ?");
          expect(method === "update" ? params.slice(1) : params).toEqual(["L", "R"]);
        },
      },
    ];

    for (const method of methods) {
      for (const cell of cells) {
        reset();
        const criteria = cell.criteria();
        if (cell.outcome === "refuse") {
          const error = await refused(callWrite(WriteUser, method, criteria, data()));
          expect(executed, `${method} ${cell.label}`).toEqual([]);
          expect(error.message, `${method} ${cell.label}`).toContain(
            `[@laratype/database] ${method}() cannot bind the Raw() parameter`,
          );
          if (cell.parameter !== undefined) {
            expect(error.message, `${method} ${cell.label}`).toContain(`"${cell.parameter}"`);
          }
          continue;
        }
        await callWrite(WriteUser, method, criteria, data());
        expect(executed, `${method} ${cell.label}`).toHaveLength(1);
        cell.verify?.(lastQuery().sql, lastQuery().params, method);
      }
    }

    reset();
    await WriteUser.update(
      { name: Raw((alias) => `${alias} = :orm_param_0`, { orm_param_0: "raw" }) },
      { name: "set" },
    );
    expect(executed).toHaveLength(1);
    expect(lastQuery().sql.match(/\?/g)).toHaveLength(2);
    expect(lastQuery().params).toEqual(["set", "raw"]);
  });

  it("refuses null, undefined and holes in id lists before the primary key transformer, and keeps other key paths ordered", async () => {
    const holeBetween = (): unknown[] => {
      const list: unknown[] = [1, 2, 3];
      delete list[1];
      return list;
    };
    const holesOnly = (): unknown[] => {
      const list: unknown[] = [1, 2, 3];
      delete list[0];
      delete list[1];
      delete list[2];
      return list;
    };
    const refusedLists: Array<{ label: string; criteria: unknown }> = [
      { label: "null only", criteria: [null] },
      { label: "undefined only", criteria: [undefined] },
      { label: "null after id", criteria: [1, null] },
      { label: "undefined after id", criteria: [1, undefined] },
      { label: "hole between ids", criteria: holeBetween() },
      { label: "holes only", criteria: holesOnly() },
    ];
    for (const method of methods) {
      for (const cell of refusedLists) {
        reset();
        const error = await refused(callWrite(WriteLooseKey, method, cell.criteria, data()));
        expect(executed, `${method} ${cell.label}`).toEqual([]);
        expect(error.code, `${method} ${cell.label}`).toBe("COLUMN_VALUE_TYPE");
        expect(error.message.startsWith(`[@laratype/database] ${method}():`), `${method} ${cell.label}`).toBe(true);
        expect(tolerantKeyCalls, `${method} ${cell.label}`).not.toContain(null);
        expect(tolerantKeyCalls, `${method} ${cell.label}`).not.toContain(undefined);
      }

      reset();
      await callWrite(WriteLooseKey, method, ["1", "2"], data());
      expect(executed, `${method} valid list`).toHaveLength(1);
      expect(tolerantKeyCalls, `${method} valid list`).toEqual(["1", "2"]);
      const validParams = method === "update" ? lastQuery().params.slice(1) : lastQuery().params;
      expect(validParams, `${method} valid list`).toEqual([1, 2]);

      for (const value of [null, undefined]) {
        reset();
        await expect(callWrite(WriteLooseKey, method, value, data())).rejects.toThrow();
        expect(executed).toEqual([]);
        expect(tolerantKeyCalls).toEqual([]);

        for (const criteria of [{ id: value }, [{ id: value }]]) {
          reset();
          await expect(callWrite(WriteLooseKey, method, criteria, data())).rejects.toThrow();
          expect(executed).toEqual([]);
          expect(tolerantKeyCalls).toEqual([]);
        }

        reset();
        await expect(callWrite(WriteOwner, method, { target: { id: value } }, data())).rejects.toThrow();
        expect(executed).toEqual([]);
        expect(itemCalls).toBe(0);
      }
    }
  });

  it("refuses primitive writes when primaryKey is not the mapped column while find keeps its lookup", async () => {
    for (const method of methods) {
      for (const criteria of ["ada", ["ada", "bob"]]) {
        reset();
        const error = await refused(callWrite(WriteOverride, method, criteria, data()));
        expect(executed, `${method} ${JSON.stringify(criteria)}`).toEqual([]);
        expect(error, `${method} ${JSON.stringify(criteria)}`).toBeInstanceOf(ModelError);
        expect(error.message, `${method} ${JSON.stringify(criteria)}`).toContain(
          'WriteOverride primaryKey "slug" is not the mapped primary key "id"',
        );
        expect(error.message, `${method} ${JSON.stringify(criteria)}`).toContain("pass a where object");
      }
    }

    reset();
    await expect(WriteOverride.find("ada")).resolves.toBeNull();
    expect(executed).toHaveLength(1);
    expect(lastQuery().sql).toContain("`slug` = ?");
    expect(lastQuery().params).toEqual(["ada"]);

    reset();
    await expect(WriteOverride.findOrFail("ada")).rejects.toMatchObject({ name: "ModelNotFoundException" });
    expect(executed).toHaveLength(1);
    expect(lastQuery().params).toEqual(["ada"]);
  });

  it("checks relation keys, Raw precedence, composite keys, empty arrays and bad id lists against findOneBy conditions", async () => {
    type FixCell = {
      readonly label: string;
      readonly model: typeof Model;
      readonly criteria: () => unknown;
      readonly outcome: "accept" | "refuse";
      readonly code?: string;
      readonly message?: string;
      readonly finderRefusal?: boolean;
      readonly compareFinder?: boolean;
      readonly verify?: (sql: string, params: unknown[], method: Method) => void;
    };
    const rawOr = () => Raw((alias) => `${alias} = 'a' OR ${alias} = 'b'`);
    const rawParam = () =>
      Raw((alias) => `${alias} = :a OR ${alias} = :b`, { a: "x", b: "y" });
    const criteriaParams = (method: Method, params: unknown[]): unknown[] =>
      method === "update" ? params.slice(1) : params;
    const cells: FixCell[] = [
      {
        label: "relation object extra column",
        model: WriteUser,
        criteria: () => ({ manager: { id: 1, name: "extra" } }),
        outcome: "refuse",
        message: '"name" is not a referenced join column',
      },
      {
        label: "relation object unknown extra column",
        model: WriteUser,
        criteria: () => ({ manager: { id: 1, active: false } }),
        outcome: "refuse",
        message: '"active" is not a referenced join column',
      },
      {
        label: "relation object extra operator",
        model: WriteUser,
        criteria: () => ({ manager: { id: 1, name: In(["a", "b"]) } }),
        outcome: "refuse",
        message: '"name" is not a referenced join column',
      },
      {
        label: "relation object non-pk join extra column",
        model: WriteUser,
        criteria: () => ({ owned: { code: "ada", name: "extra" } }),
        outcome: "refuse",
        message: '"name" is not a referenced join column',
      },
      {
        label: "composite relation object extra column",
        model: WriteCompositeOwner,
        criteria: () => ({ owner: { id: 1, locale: "en", name: "extra" } }),
        outcome: "refuse",
        message: '"name" is not a referenced join column',
      },
      {
        label: "relation entity extra columns stay accepted by key",
        model: WriteUser,
        criteria: () => ({ manager: row(7, { name: "extra", age: 9 }) }),
        outcome: "accept",
        verify: (sql, params, method) => {
          expect(sql).toContain("`managerId` = ?");
          expect(criteriaParams(method, params)).toEqual([7]);
        },
      },
      {
        label: "relation object referenced operator",
        model: WriteUser,
        criteria: () => ({ manager: { id: In([1, 2]) } }),
        outcome: "accept",
        verify: (sql, params, method) => {
          expect(sql).toContain("`managerId` IN (?, ?)");
          expect(criteriaParams(method, params)).toEqual([1, 2]);
        },
      },
      {
        label: "composite relation object with both keys",
        model: WriteCompositeOwner,
        criteria: () => ({ owner: { id: 1, locale: "en" } }),
        outcome: "accept",
        verify: (sql, params, method) => {
          expect(sql).toContain("(`ownerId` = ? AND `ownerLocale` = ?)");
          expect(criteriaParams(method, params)).toEqual([1, "en"]);
        },
      },
      {
        label: "Raw OR alone",
        model: WriteUser,
        criteria: () => ({ name: rawOr() }),
        outcome: "accept",
        compareFinder: true,
        verify: (sql, params, method) => {
          expect(sql).toContain("WHERE (`name` = 'a' OR `name` = 'b')");
          expect(criteriaParams(method, params)).toEqual([]);
        },
      },
      {
        label: "Raw OR beside another key",
        model: WriteUser,
        criteria: () => ({ name: rawOr(), age: 1 }),
        outcome: "accept",
        compareFinder: true,
        verify: (sql, params, method) => {
          expect(sql).toContain("WHERE ((`name` = 'a' OR `name` = 'b') AND `age` = ?)");
          expect(criteriaParams(method, params)).toEqual([1]);
        },
      },
      {
        label: "Raw OR inside And",
        model: WriteUser,
        criteria: () => ({ name: And(rawOr(), Raw((alias) => `${alias} != 'c'`)) }),
        outcome: "accept",
        compareFinder: true,
        verify: (sql, params, method) => {
          expect(sql).toContain(
            "WHERE ((`name` = 'a' OR `name` = 'b') AND (`name` != 'c'))",
          );
          expect(criteriaParams(method, params)).toEqual([]);
        },
      },
      {
        label: "Raw OR inside Or",
        model: WriteUser,
        criteria: () => ({ name: Or(rawOr(), Raw((alias) => `${alias} = 'c'`)) }),
        outcome: "accept",
        compareFinder: true,
        verify: (sql, params, method) => {
          expect(sql).toContain(
            "WHERE ((`name` = 'a' OR `name` = 'b') OR (`name` = 'c'))",
          );
          expect(criteriaParams(method, params)).toEqual([]);
        },
      },
      {
        label: "Raw OR inside Not",
        model: WriteUser,
        criteria: () => ({ name: Not(rawOr()) }),
        outcome: "accept",
        compareFinder: true,
        verify: (sql, params, method) => {
          expect(sql).toContain("WHERE NOT((`name` = 'a' OR `name` = 'b'))");
          expect(criteriaParams(method, params)).toEqual([]);
        },
      },
      {
        label: "Raw OR with named parameters",
        model: WriteUser,
        criteria: () => ({ name: rawParam() }),
        outcome: "accept",
        compareFinder: true,
        verify: (sql, params, method) => {
          expect(sql).toContain("WHERE (`name` = ? OR `name` = ?)");
          expect(criteriaParams(method, params)).toEqual(["x", "y"]);
        },
      },
      {
        label: "Raw sql fragment",
        model: WriteUser,
        criteria: () => ({ name: Raw("1 = 1") }),
        outcome: "accept",
        compareFinder: true,
        verify: (sql, params, method) => {
          expect(sql).toContain("WHERE (`name` = 1 = 1)");
          expect(criteriaParams(method, params)).toEqual([]);
        },
      },
      {
        label: "composite override primitive id",
        model: WriteCompositeOverride,
        criteria: () => 1,
        outcome: "refuse",
        message: "has a composite primary key",
      },
      {
        label: "composite override primitive id list",
        model: WriteCompositeOverride,
        criteria: () => [1, 2],
        outcome: "refuse",
        message: "has a composite primary key",
      },
      {
        label: "composite override id map",
        model: WriteCompositeOverride,
        criteria: () => ({ id: 1, locale: "en" }),
        outcome: "accept",
        compareFinder: true,
        verify: (sql, params, method) => {
          expect(sql).toContain("(`id` = ? AND `locale` = ?)");
          expect(criteriaParams(method, params)).toEqual([1, "en"]);
        },
      },
      {
        label: "empty array on primary key column",
        model: WriteUser,
        criteria: () => ({ id: [] }),
        outcome: "refuse",
        message: "at least one condition",
        finderRefusal: true,
      },
      {
        label: "empty array on string column",
        model: WriteUser,
        criteria: () => ({ name: [] }),
        outcome: "refuse",
        message: "at least one condition",
        finderRefusal: true,
      },
      {
        label: "empty array beside another key",
        model: WriteUser,
        criteria: () => ({ name: [], age: 1 }),
        outcome: "refuse",
        message: "at least one condition",
      },
      {
        label: "empty array in relation object",
        model: WriteUser,
        criteria: () => ({ manager: { id: [] } }),
        outcome: "refuse",
        message: '"id" cannot be an array',
      },
      {
        label: "empty array in embedded object",
        model: WriteEmbedded,
        criteria: () => ({ details: { label: [] } }),
        outcome: "refuse",
        message: "at least one condition",
        finderRefusal: true,
      },
      {
        label: "embedded column value",
        model: WriteEmbedded,
        criteria: () => ({ details: { label: "x" } }),
        outcome: "accept",
        compareFinder: true,
        verify: (sql, params, method) => {
          expect(sql).toContain("`detailsLabel` = ?");
          expect(criteriaParams(method, params)).toEqual(["x"]);
        },
      },
      {
        label: "id list with null",
        model: WriteUser,
        criteria: () => [1, null],
        outcome: "refuse",
        code: "COLUMN_VALUE_TYPE",
      },
      {
        label: "id list with undefined",
        model: WriteUser,
        criteria: () => [1, undefined],
        outcome: "refuse",
        code: "COLUMN_VALUE_TYPE",
      },
      {
        label: "id list with only null",
        model: WriteUser,
        criteria: () => [null],
        outcome: "refuse",
        code: "COLUMN_VALUE_TYPE",
      },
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
          if (cell.finderRefusal) {
            reset();
            const finderError = await refused(cell.model.findOneBy(cell.criteria() as never));
            expect(executed, `${method} ${cell.label} finder`).toEqual([]);
            expect(error.message, `${method} ${cell.label} finder message`).toBe(finderError.message);
          }
          continue;
        }
        await callWrite(cell.model, method, criteria, data());
        const query = lastQuery();
        expect(executed, `${method} ${cell.label}`).toHaveLength(1);
        cell.verify?.(query.sql, query.params, method);
        if (cell.compareFinder) {
          await compareConditionWithFinder(cell.model, cell.criteria, query, method);
        }
      }
    }
  });

  it("refuses relation arrays, empty embeds and keeps transformer empty arrays over update and delete", async () => {
    type Cell = {
      readonly label: string;
      readonly model: typeof Model;
      readonly criteria: () => unknown;
      readonly outcome: "accept" | "refuse";
      readonly code?: string;
      readonly message?: string;
      readonly compareFinder?: boolean;
      readonly verify?: (sql: string, params: unknown[], method: Method) => void;
    };
    const criteriaParams = (method: Method, params: unknown[]): unknown[] =>
      method === "update" ? params.slice(1) : params;
    const cells: Cell[] = [
      {
        label: "relation object array on join column",
        model: WriteUser,
        criteria: () => ({ manager: { id: [1, 2] } }),
        outcome: "refuse",
        message: '"id" cannot be an array',
      },
      {
        label: "relation object array on embedded join key",
        model: WriteEmbeddedOwner,
        criteria: () => ({ embedded: { key: [{ a: 1 }, { a: 2 }] } }),
        outcome: "refuse",
        message: '"key" cannot be an array',
      },
      {
        label: "composite relation object array",
        model: WriteCompositeOwner,
        criteria: () => ({ owner: { id: [1], locale: "en" } }),
        outcome: "refuse",
        message: '"id" cannot be an array',
      },
      {
        label: "relation object extra array key",
        model: WriteUser,
        criteria: () => ({ manager: { id: 1, name: ["a"] } }),
        outcome: "refuse",
        message: '"name" cannot be an array',
      },
      {
        label: "relation object FindOperator In stays accepted",
        model: WriteUser,
        criteria: () => ({ manager: { id: In([1, 2]) } }),
        outcome: "accept",
        verify: (sql, params, method) => {
          expect(sql).toContain("`managerId` IN (?, ?)");
          expect(criteriaParams(method, params)).toEqual([1, 2]);
        },
      },
      {
        label: "embedded relation key object accepted",
        model: WriteEmbeddedOwner,
        criteria: () => ({ embedded: { key: { a: 5 } } }),
        outcome: "accept",
        verify: (sql, params, method) => {
          expect(sql).toContain("= ?");
          expect(criteriaParams(method, params)).toEqual([5]);
        },
      },
      {
        label: "embed getter object yields no condition",
        model: WriteEmbedded,
        criteria: () => ({ details: new EmptyEmbedFilter(), name: "next" }),
        outcome: "refuse",
        message: 'cannot filter by the embed "details": it yields no condition',
      },
      {
        label: "embed Map yields no condition",
        model: WriteEmbedded,
        criteria: () => ({ details: new Map(), name: "next" }),
        outcome: "refuse",
        message: "it yields no condition",
      },
      {
        label: "embed Set yields no condition",
        model: WriteEmbedded,
        criteria: () => ({ details: new Set(), name: "next" }),
        outcome: "refuse",
        message: "it yields no condition",
      },
      {
        label: "embed literal empty object",
        model: WriteEmbedded,
        criteria: () => ({ details: {}, name: "next" }),
        outcome: "refuse",
        message: "it yields no condition",
      },
      {
        label: "embed array empty entry",
        model: WriteEmbedded,
        criteria: () => ({ details: [{}, { label: "x" }], name: "next" }),
        outcome: "refuse",
        message: 'cannot filter by the embed "details[0]": it yields no condition',
      },
      {
        label: "empty embed key in OR branch",
        model: WriteEmbedded,
        criteria: () => [{ details: {}, name: "x" }, { name: "y" }],
        outcome: "refuse",
        message: "it yields no condition",
      },
      {
        label: "embed with sibling condition",
        model: WriteEmbedded,
        criteria: () => ({ details: { label: "x" }, name: "next" }),
        outcome: "accept",
        compareFinder: true,
        verify: (sql, params, method) => {
          expect(sql).toContain("`detailsLabel` = ?");
          expect(criteriaParams(method, params)).toEqual(["x", "next"]);
        },
      },
      {
        label: "transformer empty array scalar",
        model: WriteUser,
        criteria: () => ({ arrayScalar: [] }),
        outcome: "accept",
        compareFinder: true,
        verify: (sql, params, method) => {
          expect(sql).toContain("`arrayScalar` = ?");
          expect(criteriaParams(method, params)).toEqual(["empty-array"]);
          expect(emptyArrayCalls).toBe(1);
        },
      },
      {
        label: "transformer empty array non-scalar result",
        model: WriteUser,
        criteria: () => ({ arrayNonScalar: [] }),
        outcome: "refuse",
        code: "COLUMN_VALUE_TYPE",
        message: 'transformer for "arrayNonScalar" returned array',
      },
      {
        label: "plain column empty array stays refused",
        model: WriteUser,
        criteria: () => ({ name: [] }),
        outcome: "refuse",
        message: "at least one condition",
      },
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
        if (cell.compareFinder) {
          await compareConditionWithFinder(cell.model, cell.criteria, query, method);
        }
      }
    }

    reset();
    const deleteError = await refused(WriteUser.delete([1, null] as never));
    expect(deleteError.code).toBe("COLUMN_VALUE_TYPE");
    expect(deleteError.message.startsWith("[@laratype/database] delete():")).toBe(true);
    expect(executed).toEqual([]);

    reset();
    const updateError = await refused(WriteUser.update([1, null] as never, data() as never));
    expect(updateError.code).toBe("COLUMN_VALUE_TYPE");
    expect(updateError.message.startsWith("[@laratype/database] update():")).toBe(true);
    expect(executed).toEqual([]);
  });

  it("sends the inherited SQL for embedded primary keys in update, delete and preload", async () => {
    const plain = () => dataSource.getRepository(WriteEmbeddedKey);
    await compareWithPlain(
      () => WriteEmbeddedKey.update(5, { name: "next" } as never),
      () => plain().update(5, { name: "next" } as never),
    );
    await compareWithPlain(
      () => WriteEmbeddedKey.delete(5),
      () => plain().delete(5),
    );
    await compareWithPlain(
      () => WriteEmbeddedKey.preload({ key: { a: 5 }, name: "next" } as never),
      () => plain().preload({ key: { a: 5 }, name: "next" } as never),
    );
  });

  it("accepts an embedded primary key by property name or path and refuses another property", async () => {
    for (const model of [WriteEmbeddedKey, WriteEmbeddedPathKey]) {
      for (const method of methods) {
        for (const criteria of [5, [5, 6]]) {
          reset();
          await callWrite(model, method, criteria, data());
          const label = `${model.name} ${method} ${JSON.stringify(criteria)}`;
          expect(executed, label).toHaveLength(1);
          const query = lastQuery();
          expect(query.sql, label).toContain("`keyA`");
          const bound = method === "update" ? query.params.slice(1) : query.params;
          expect(bound, label).toEqual(Array.isArray(criteria) ? [5, 6] : [5]);
        }
      }
    }
    for (const method of methods) {
      for (const criteria of [5, [5, 6]]) {
        reset();
        const error = await refused(callWrite(WriteEmbeddedWrongKey, method, criteria, data()));
        const label = `${method} ${JSON.stringify(criteria)}`;
        expect(executed, label).toEqual([]);
        expect(error.message, label).toContain(
          'WriteEmbeddedWrongKey primaryKey "name" is not the mapped primary key "a"',
        );
        expect(error.message, label).toContain("pass a where object");
      }
    }
  });

  it("refuses discriminatorColumnValues Raw() parameters on a single-table-inheritance child", async () => {
    expect(dataSource.getRepository(WriteStiChild).metadata.parentEntityMetadata).toBeDefined();
    for (const method of methods) {
      reset();
      const error = await refused(callWrite(
        WriteStiChild,
        method,
        {
          name: Raw((alias) => `${alias} = :discriminatorColumnValues`, {
            discriminatorColumnValues: "parent",
          }),
        },
        data(),
      ));
      expect(executed, method).toEqual([]);
      expect(error.message, method).toContain(
        `[@laratype/database] ${method}() cannot bind the Raw() parameter "discriminatorColumnValues"`,
      );
      expect(error.message, method).toContain('"laratype_write_"');
      expect(error.message, method).toContain('"discriminatorColumnValues"');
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
    expect(noKey.message).toContain("not a referenced join column");
    expect(noKey.message).toContain('"name"');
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
  });
});

describe("Model.preload over real SQL (A11)", () => {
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
