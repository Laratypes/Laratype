// A12 #477: id lookups (find/findOrFail/findOneById/findByIds and the shared primary-key resolver), the guarded
// options object, json transformer call counts and Raw() parameter names over real TypeORM metadata, SQL and
// parameters with a fake query runner (docs/v1/database.md > Model).
import "reflect-metadata";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DataSource,
  EntitySchema,
  FindOperator,
  In,
  Not,
  Raw,
  type ValueTransformer,
} from "typeorm";
import { Hash, Hasher } from "@laratype/support";
import Model from "../src/eloquent/Model";
import ModelError from "../src/exceptions/ModelError";

let keyCalls: unknown[] = [];
const keyTransformer: ValueTransformer = {
  to: (value: unknown) => {
    keyCalls.push(value);
    if (typeof value !== "string") throw new TypeError("expected a string");
    if (value === "throw") throw new Error("transformer.to throws on this key");
    return `key-${value}`;
  },
  from: (value: unknown) => value,
};

let jsonCalls = 0;
const jsonTransformer: ValueTransformer = {
  to: (value: unknown) => {
    jsonCalls += 1;
    if (typeof value === "string") return `json-${value}`;
    return value;
  },
  from: (value: unknown) => value,
};

let bigIntCalls: unknown[] = [];
const bigIntTransformer: ValueTransformer = {
  to: (value: unknown) => {
    bigIntCalls.push(value);
    if (typeof value === "number" && Number.isFinite(value)) return value + 1000;
    if (typeof value === "bigint") return value + 1000n;
    if (typeof value === "string" && /^-?\d+$/.test(value)) return Number(value) + 1000;
    throw new TypeError("expected a bigint key");
  },
  from: (value: unknown) => value,
};

class IdTarget extends Model {
  declare id: number;
  declare name: string;
}

class IdNumber extends Model {
  static override readonly fillable = ["name"];
  declare id: number;
  declare name: string;
}

class IdString extends Model {
  static override readonly fillable = ["name"];
  declare code: string;
  declare name: string;
}

class IdDate extends Model {
  static override readonly fillable = ["name"];
  declare id: Date;
  declare name: string;
}

class IdBinary extends Model {
  static override readonly fillable = ["name"];
  declare key: Uint8Array;
  declare name: string;
}

class IdTransformer extends Model {
  static override readonly fillable = ["name"];
  declare id: string;
  declare name: string;
}

class IdEmbeddedValue {
  declare a: number;
  declare b: number;
}

class IdEmbeddedName extends Model {
  static override readonly fillable = ["name"];
  declare key: IdEmbeddedValue;
  declare name: string;
}

class IdEmbeddedPath extends Model {
  static override readonly fillable = ["name"];
  declare key: IdEmbeddedValue;
  declare name: string;
  static override get primaryKey(): string {
    return "key.a";
  }
}

class IdAmbiguousValue {
  declare id: number;
}

class IdEmbeddedAmbiguous extends Model {
  static override readonly fillable = ["name"];
  declare key: IdAmbiguousValue;
  declare id: string;
  declare name: string;
}

class IdEmbeddedAmbiguousPath extends Model {
  static override readonly fillable = ["name"];
  declare key: IdAmbiguousValue;
  declare id: string;
  declare name: string;
  static override get primaryKey(): string {
    return "key.id";
  }
}

class IdRelation extends Model {
  static override readonly fillable = ["name"];
  declare targetId: number;
  declare target: IdTarget;
  declare name: string;
}

class IdComposite extends Model {
  static override readonly fillable = ["name"];
  declare id: number;
  declare locale: string;
  declare name: string;
}

class IdCompositeRelation extends Model {
  static override readonly fillable = ["name"];
  declare targetId: number;
  declare locale: string;
  declare target: IdTarget;
  declare name: string;
}

class IdCompositeEmbedded extends Model {
  static override readonly fillable = ["name"];
  declare key: IdEmbeddedValue;
  declare locale: string;
  declare name: string;
}

class IdOverride extends Model {
  static override readonly fillable = ["name"];
  declare id: number;
  declare slug: string;
  declare name: string;
  static override get primaryKey(): string {
    return "slug";
  }
}

class IdUnknownKey extends Model {
  static override readonly fillable = ["name"];
  declare id: number;
  declare name: string;
  static override get primaryKey(): string {
    return "nope";
  }
}

class IdCredential extends Model {
  static override readonly fillable = ["name", "password"];
  declare id: number;
  declare name: string;
  declare password: string | null;
}

class IdJson extends Model {
  static override readonly fillable = ["name", "meta"];
  declare id: number;
  declare name: string;
  declare meta: unknown;
}

class IdSoft extends Model {
  static override readonly fillable = ["name"];
  declare id: number;
  declare name: string;
  declare deletedAt: Date | null;
}

class IdEagerTarget extends Model {
  declare id: number;
  declare name: string;
}

class IdEagerOwner extends Model {
  static override readonly fillable = ["name"];
  declare id: number;
  declare name: string;
  declare target: IdEagerTarget;
}

class IdBigInt extends Model {
  static override readonly fillable = ["name"];
  declare id: number;
  declare name: string;
}

class IdBigIntTransformer extends Model {
  static override readonly fillable = ["name"];
  declare id: number;
  declare name: string;
}

class IdJoinOverride extends Model {
  static override readonly fillable = ["name"];
  declare id: number;
  declare otherId: number;
  declare other: IdTarget;
  declare name: string;
  static override get primaryKey(): string {
    return "otherId";
  }
}

class IdEmbeddedJoinValue {
  declare id: number;
}

class IdEmbeddedJoinAmbiguous extends Model {
  static override readonly fillable = ["name"];
  declare key: IdEmbeddedJoinValue;
  declare id: number;
  declare other: IdTarget;
  declare name: string;
}

const targetSchema = new EntitySchema({
  name: "IdTarget",
  tableName: "id_target",
  target: IdTarget,
  columns: {
    id: { type: Number, primary: true },
    name: { type: String },
  },
});

const numberSchema = new EntitySchema({
  name: "IdNumber",
  tableName: "id_number",
  target: IdNumber,
  columns: {
    id: { type: Number, primary: true },
    name: { type: String },
  },
});

const stringSchema = new EntitySchema({
  name: "IdString",
  tableName: "id_string",
  target: IdString,
  columns: {
    code: { type: String, primary: true },
    name: { type: String },
  },
});

const dateSchema = new EntitySchema({
  name: "IdDate",
  tableName: "id_date",
  target: IdDate,
  columns: {
    id: { type: Date, primary: true },
    name: { type: String },
  },
});

const binarySchema = new EntitySchema({
  name: "IdBinary",
  tableName: "id_binary",
  target: IdBinary,
  columns: {
    key: { type: "varbinary", primary: true },
    name: { type: String },
  },
});

const transformerSchema = new EntitySchema({
  name: "IdTransformer",
  tableName: "id_transformer",
  target: IdTransformer,
  columns: {
    id: { type: String, primary: true, transformer: keyTransformer },
    name: { type: String },
  },
});

const embeddedValueSchema = new EntitySchema({
  name: "IdEmbeddedValue",
  columns: {
    a: { type: Number, primary: true },
    b: { type: Number },
  },
});

const embeddedNameSchema = new EntitySchema({
  name: "IdEmbeddedName",
  tableName: "id_embedded_name",
  target: IdEmbeddedName,
  columns: { name: { type: String } },
  embeddeds: { key: { schema: embeddedValueSchema, prefix: "key" } },
});

const embeddedPathSchema = new EntitySchema({
  name: "IdEmbeddedPath",
  tableName: "id_embedded_path",
  target: IdEmbeddedPath,
  columns: { name: { type: String } },
  embeddeds: { key: { schema: embeddedValueSchema, prefix: "key" } },
});

const ambiguousValueSchema = new EntitySchema({
  name: "IdAmbiguousValue",
  columns: {
    id: { type: Number, primary: true },
  },
});

const ambiguousSchema = new EntitySchema({
  name: "IdEmbeddedAmbiguous",
  tableName: "id_embedded_ambiguous",
  target: IdEmbeddedAmbiguous,
  columns: {
    id: { type: String },
    name: { type: String },
  },
  embeddeds: { key: { schema: ambiguousValueSchema, prefix: "key" } },
});

const ambiguousPathSchema = new EntitySchema({
  name: "IdEmbeddedAmbiguousPath",
  tableName: "id_embedded_ambiguous_path",
  target: IdEmbeddedAmbiguousPath,
  columns: {
    id: { type: String },
    name: { type: String },
  },
  embeddeds: { key: { schema: ambiguousValueSchema, prefix: "key" } },
});

const relationSchema = new EntitySchema({
  name: "IdRelation",
  tableName: "id_relation",
  target: IdRelation,
  columns: {
    targetId: { type: Number, primary: true },
    name: { type: String },
  },
  relations: {
    target: {
      type: "many-to-one",
      target: "IdTarget",
      joinColumn: { name: "targetId", referencedColumnName: "id" },
    },
  },
});

const compositeSchema = new EntitySchema({
  name: "IdComposite",
  tableName: "id_composite",
  target: IdComposite,
  columns: {
    id: { type: Number, primary: true },
    locale: { type: String, primary: true },
    name: { type: String },
  },
});

const compositeRelationSchema = new EntitySchema({
  name: "IdCompositeRelation",
  tableName: "id_composite_relation",
  target: IdCompositeRelation,
  columns: {
    targetId: { type: Number, primary: true },
    locale: { type: String, primary: true },
    name: { type: String },
  },
  relations: {
    target: {
      type: "many-to-one",
      target: "IdTarget",
      joinColumn: { name: "targetId", referencedColumnName: "id" },
    },
  },
});

const compositeEmbeddedSchema = new EntitySchema({
  name: "IdCompositeEmbedded",
  tableName: "id_composite_embedded",
  target: IdCompositeEmbedded,
  columns: {
    locale: { type: String, primary: true },
    name: { type: String },
  },
  embeddeds: { key: { schema: embeddedValueSchema, prefix: "key" } },
});

const overrideSchema = new EntitySchema({
  name: "IdOverride",
  tableName: "id_override",
  target: IdOverride,
  columns: {
    id: { type: Number, primary: true },
    slug: { type: String },
    name: { type: String },
  },
});

const unknownKeySchema = new EntitySchema({
  name: "IdUnknownKey",
  tableName: "id_unknown_key",
  target: IdUnknownKey,
  columns: {
    id: { type: Number, primary: true },
    name: { type: String },
  },
});

const credentialSchema = new EntitySchema({
  name: "IdCredential",
  tableName: "id_credential",
  target: IdCredential,
  columns: {
    id: { type: Number, primary: true },
    name: { type: String },
    password: { type: String, nullable: true },
  },
});

const jsonSchema = new EntitySchema({
  name: "IdJson",
  tableName: "id_json",
  target: IdJson,
  columns: {
    id: { type: Number, primary: true },
    name: { type: String },
    meta: { type: "simple-json", nullable: true, transformer: jsonTransformer },
  },
});

const softSchema = new EntitySchema({
  name: "IdSoft",
  tableName: "id_soft",
  target: IdSoft,
  columns: {
    id: { type: Number, primary: true },
    name: { type: String },
    deletedAt: { type: Date, deleteDate: true, nullable: true },
  },
});

const eagerTargetSchema = new EntitySchema({
  name: "IdEagerTarget",
  tableName: "id_eager_target",
  target: IdEagerTarget,
  columns: {
    id: { type: Number, primary: true },
    name: { type: String },
  },
});

const eagerOwnerSchema = new EntitySchema({
  name: "IdEagerOwner",
  tableName: "id_eager_owner",
  target: IdEagerOwner,
  columns: {
    id: { type: Number, primary: true },
    name: { type: String },
  },
  relations: {
    target: {
      type: "many-to-one",
      target: "IdEagerTarget",
      joinColumn: { name: "targetId", referencedColumnName: "id" },
      eager: true,
      nullable: true,
    },
  },
});

const bigIntSchema = new EntitySchema({
  name: "IdBigInt",
  tableName: "id_big_int",
  target: IdBigInt,
  columns: {
    id: { type: "bigint", primary: true, generated: "increment" },
    name: { type: String },
  },
});

const bigIntTransformerSchema = new EntitySchema({
  name: "IdBigIntTransformer",
  tableName: "id_big_int_transformer",
  target: IdBigIntTransformer,
  columns: {
    id: { type: "bigint", primary: true, generated: "increment", transformer: bigIntTransformer },
    name: { type: String },
  },
});

const joinOverrideSchema = new EntitySchema({
  name: "IdJoinOverride",
  tableName: "id_join_override",
  target: IdJoinOverride,
  columns: {
    id: { type: Number, primary: true },
    otherId: { type: Number },
    name: { type: String },
  },
  relations: {
    other: {
      type: "many-to-one",
      target: "IdTarget",
      joinColumn: { name: "otherId", referencedColumnName: "id" },
    },
  },
});

const embeddedJoinValueSchema = new EntitySchema({
  name: "IdEmbeddedJoinValue",
  columns: {
    id: { type: Number, primary: true },
  },
});

const embeddedJoinAmbiguousSchema = new EntitySchema({
  name: "IdEmbeddedJoinAmbiguous",
  tableName: "id_embedded_join_ambiguous",
  target: IdEmbeddedJoinAmbiguous,
  columns: {
    id: { type: Number },
    name: { type: String },
  },
  embeddeds: { key: { schema: embeddedJoinValueSchema, prefix: "key" } },
  relations: {
    other: {
      type: "many-to-one",
      target: "IdTarget",
      joinColumn: { name: "id", referencedColumnName: "id" },
    },
  },
});

const models: Array<typeof Model> = [
  IdTarget,
  IdNumber,
  IdString,
  IdDate,
  IdBinary,
  IdTransformer,
  IdEmbeddedName,
  IdEmbeddedPath,
  IdEmbeddedAmbiguous,
  IdEmbeddedAmbiguousPath,
  IdRelation,
  IdComposite,
  IdCompositeRelation,
  IdCompositeEmbedded,
  IdOverride,
  IdUnknownKey,
  IdCredential,
  IdJson,
  IdSoft,
  IdEagerTarget,
  IdEagerOwner,
  IdBigInt,
  IdBigIntTransformer,
  IdJoinOverride,
  IdEmbeddedJoinAmbiguous,
];

let dataSource: DataSource;
let executed: Array<{ sql: string; params: unknown[] }> = [];
let nextSelectRows: unknown[] = [];

const reset = () => {
  executed = [];
  nextSelectRows = [];
  keyCalls = [];
  jsonCalls = 0;
  bigIntCalls = [];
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
      targetSchema,
      numberSchema,
      stringSchema,
      dateSchema,
      binarySchema,
      transformerSchema,
      embeddedValueSchema,
      embeddedNameSchema,
      embeddedPathSchema,
      ambiguousValueSchema,
      ambiguousSchema,
      ambiguousPathSchema,
      relationSchema,
      compositeSchema,
      compositeRelationSchema,
      compositeEmbeddedSchema,
      overrideSchema,
      unknownKeySchema,
      credentialSchema,
      jsonSchema,
      softSchema,
      eagerTargetSchema,
      eagerOwnerSchema,
      bigIntSchema,
      bigIntTransformerSchema,
      joinOverrideSchema,
      embeddedJoinValueSchema,
      embeddedJoinAmbiguousSchema,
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
  for (const entity of models) {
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

const refused = async (promise: Promise<unknown>): Promise<Error & { code?: string }> => {
  try {
    await promise;
  } catch (error) {
    return error as Error & { code?: string };
  }
  throw new Error("the call was accepted");
};

const whereOf = (sql: string): string => {
  const match = /\bWHERE\b([\s\S]*?)(?:\s+LIMIT\s+\d+|\s+ORDER\s+BY|$)/i.exec(sql);
  expect(match, sql).not.toBeNull();
  return match![1]!.trim();
};

const data = () => ({ name: "next" });
const rawParams = (json: string) => JSON.parse(json) as Record<string, unknown>;

const row = (model: new () => object, values: Record<string, unknown>) => Object.assign(new model(), values);

describe("Model primary-key resolver across methods (A12)", () => {
  it("names the same column for every method that accepts a primitive id", async () => {
    const cases: Array<{ model: typeof Model; id: unknown; column: string; params: unknown[] }> = [
      { model: IdNumber, id: 7, column: "`id`", params: [7] },
      { model: IdString, id: "ada", column: "`code`", params: ["ada"] },
      { model: IdTransformer, id: "ada", column: "`id`", params: ["key-ada"] },
      { model: IdEmbeddedName, id: 7, column: "`keyA`", params: [7] },
      { model: IdEmbeddedPath, id: 7, column: "`keyA`", params: [7] },
      { model: IdRelation, id: 7, column: "`targetId`", params: [7] },
      { model: IdBigInt, id: 7, column: "`id`", params: [7] },
      { model: IdBigIntTransformer, id: 7, column: "`id`", params: [1007] },
    ];
    for (const { model, id, column, params } of cases) {
      const results: Array<{ method: string; where: string; params: unknown[] }> = [];
      for (const method of ["find", "findOrFail", "findOneById", "findByIds", "update", "delete"] as const) {
        reset();
        if (method === "find") {
          await model.find(id as never);
          results.push({ method, where: whereOf(lastQuery().sql), params: lastQuery().params });
        } else if (method === "findOrFail") {
          await expect(model.findOrFail(id as never)).rejects.toMatchObject({ name: "ModelNotFoundException" });
          results.push({ method, where: whereOf(lastQuery().sql), params: lastQuery().params });
        } else if (method === "findOneById") {
          await expect(model.findOneById(id as never)).resolves.toBeNull();
          results.push({ method, where: whereOf(lastQuery().sql), params: lastQuery().params });
        } else if (method === "findByIds") {
          await expect(model.findByIds([id])).resolves.toEqual([]);
          results.push({ method, where: whereOf(lastQuery().sql), params: lastQuery().params });
        } else {
          const run = method === "update"
            ? model.update(id as never, data() as never)
            : model.delete(id as never);
          await run;
          const query = lastQuery();
          results.push({
            method,
            where: whereOf(query.sql),
            params: method === "update" ? query.params.slice(1) : query.params,
          });
        }
        expect(executed, `${model.name}.${method} query count`).toHaveLength(1);
        expect(results.at(-1)!.where, `${model.name}.${method} column`).toContain(column);
        expect(results.at(-1)!.params, `${model.name}.${method} parameters`).toEqual(params);
      }
      expect(results.every((entry) => entry.where.includes(column))).toBe(true);
      expect(results.every((entry) => JSON.stringify(entry.params) === JSON.stringify(params))).toBe(true);
    }
  });

  it("uses an overridden primaryKey own column for lookups and refuses it for writes", async () => {
    const runs: Array<[string, () => Promise<unknown>, boolean]> = [
      ["find", () => IdOverride.find("ada"), false],
      ["findOrFail", () => IdOverride.findOrFail("ada"), true],
      ["findOneById", () => IdOverride.findOneById("ada"), false],
      ["findByIds", () => IdOverride.findByIds(["ada"]), false],
    ];
    for (const [method, run, throws] of runs) {
      reset();
      if (throws) await refused(run());
      else await run();
      expect(executed, method).toHaveLength(1);
      expect(whereOf(lastQuery().sql), method).toContain("`slug`");
      expect(lastQuery().params, method).toEqual(["ada"]);
    }
    for (const method of ["update", "delete"] as const) {
      for (const criteria of ["ada", ["ada"]]) {
        reset();
        const error = await refused(
          method === "update"
            ? IdOverride.update(criteria as never, data() as never)
            : IdOverride.delete(criteria as never),
        );
        expect(executed, `${method} ${JSON.stringify(criteria)}`).toEqual([]);
        expect(error, `${method} ${JSON.stringify(criteria)}`).toBeInstanceOf(ModelError);
        expect(error.message).toContain('IdOverride primaryKey "slug" is not the mapped primary key "id"');
      }
    }
  });

  it("uses a declared join column as an overridden primaryKey own column", async () => {
    const runs: Array<[string, () => Promise<unknown>, boolean]> = [
      ["find", () => IdJoinOverride.find(7), false],
      ["findOrFail", () => IdJoinOverride.findOrFail(7), true],
      ["findOneById", () => IdJoinOverride.findOneById(7), false],
      ["findByIds", () => IdJoinOverride.findByIds([7]), false],
    ];
    for (const [method, run, throws] of runs) {
      reset();
      if (throws) await refused(run());
      else await run();
      expect(executed, method).toHaveLength(1);
      expect(whereOf(lastQuery().sql), method).toContain("`otherId`");
      expect(lastQuery().params, method).toEqual([7]);
    }
    for (const method of ["update", "delete"] as const) {
      for (const criteria of [7, [7]]) {
        reset();
        const error = await refused(
          method === "update"
            ? IdJoinOverride.update(criteria as never, data() as never)
            : IdJoinOverride.delete(criteria as never),
        );
        expect(executed, `${method} ${JSON.stringify(criteria)}`).toEqual([]);
        expect(error, `${method} ${JSON.stringify(criteria)}`).toBeInstanceOf(ModelError);
        expect(error.message, `${method} ${JSON.stringify(criteria)}`).toContain(
          'IdJoinOverride primaryKey "otherId" is not the mapped primary key "id"',
        );
      }
    }
    reset();
    await expect(IdJoinOverride.findOneById({ id: 3 } as never)).resolves.toBeNull();
    expect(whereOf(lastQuery().sql)).toContain("`id`");
    expect(lastQuery().params).toEqual([3]);
  });

  it("refuses primitive ids on composite and ambiguous keys and unknown primaryKey names", async () => {
    for (const model of [IdComposite]) {
      for (const method of ["find", "findOrFail", "findOneById", "findByIds", "update", "delete"] as const) {
        reset();
        const run = () => {
          if (method === "find") return model.find(1 as never);
          if (method === "findOrFail") return model.findOrFail(1);
          if (method === "findOneById") return model.findOneById(1);
          if (method === "findByIds") return model.findByIds([1]);
          if (method === "update") return model.update(1, data() as never);
          return model.delete(1);
        };
        const error = await refused(run());
        expect(executed, `${model.name}.${method}`).toEqual([]);
        expect(error, `${model.name}.${method}`).toBeInstanceOf(ModelError);
        expect(error.message, `${model.name}.${method}`).toContain(`has a composite primary key (id, locale)`);
      }
    }
    for (const model of [IdEmbeddedAmbiguous, IdEmbeddedJoinAmbiguous]) {
      for (const method of ["find", "findOrFail", "findOneById", "findByIds", "update", "delete"] as const) {
        reset();
        const run = () => {
          if (method === "find") return model.find(1 as never);
          if (method === "findOrFail") return model.findOrFail(1);
          if (method === "findOneById") return model.findOneById(1);
          if (method === "findByIds") return model.findByIds([1]);
          if (method === "update") return model.update(1, data() as never);
          return model.delete(1);
        };
        const error = await refused(run());
        expect(executed, `${model.name}.${method}`).toEqual([]);
        expect(error, `${model.name}.${method}`).toBeInstanceOf(ModelError);
        expect(error.message, `${model.name}.${method}`).toContain("ambiguous");
        expect(error.message, `${model.name}.${method}`).toContain('"key.id"');
      }
      reset();
      await expect(IdEmbeddedAmbiguous.findOneById({ key: { id: 5 } } as never)).resolves.toBeNull();
      expect(whereOf(lastQuery().sql)).toContain("`keyId`");
      expect(lastQuery().params).toEqual([5]);
    }
    reset();
    await expect(IdEmbeddedAmbiguousPath.findOneById(5)).resolves.toBeNull();
    expect(whereOf(lastQuery().sql)).toContain("`keyId`");
    expect(lastQuery().params).toEqual([5]);

    for (const method of ["find", "findOrFail", "findOneById", "findByIds", "update", "delete"] as const) {
      reset();
      const run = () => {
        if (method === "find") return IdUnknownKey.find(1 as never);
        if (method === "findOrFail") return IdUnknownKey.findOrFail(1);
        if (method === "findOneById") return IdUnknownKey.findOneById(1);
        if (method === "findByIds") return IdUnknownKey.findByIds([1]);
        if (method === "update") return IdUnknownKey.update(1, data() as never);
        return IdUnknownKey.delete(1);
      };
      const error = await refused(run());
      expect(executed, method).toEqual([]);
      expect(error.message, method).toContain('Property "nope" was not found in "IdUnknownKey"');
    }
  });
});

describe("Model.findOneById and findByIds id kinds (A12)", () => {
  it("reads id maps by mapped primary columns, including embedded and relation keys", async () => {
    await expect(IdNumber.findOneById({ id: 3 })).resolves.toBeNull();
    expect(lastQuery().params).toEqual([3]);
    await expect(IdNumber.findByIds([{ id: 3 }])).resolves.toEqual([]);
    expect(lastQuery().params).toEqual([3]);

    await expect(IdEmbeddedName.findOneById({ key: { a: 4 } })).resolves.toBeNull();
    expect(whereOf(lastQuery().sql)).toContain("`keyA`");
    expect(lastQuery().params).toEqual([4]);
    await expect(IdEmbeddedName.findByIds([{ key: { a: 4 } }])).resolves.toEqual([]);
    expect(lastQuery().params).toEqual([4]);

    await expect(IdRelation.findOneById({ target: { id: 9 } })).resolves.toBeNull();
    expect(whereOf(lastQuery().sql)).toContain("`targetId`");
    expect(lastQuery().params).toEqual([9]);
    await expect(IdRelation.findByIds([{ targetId: 9 }, { target: { id: 10 } }])).resolves.toEqual([]);
    expect(lastQuery().sql).toContain("`IdRelation`.`targetId` IN (?, ?)");
    expect(lastQuery().params).toEqual([9, 10]);

    await expect(IdComposite.findOneById({ id: 1, locale: "en" })).resolves.toBeNull();
    expect(whereOf(lastQuery().sql)).toContain("`id`");
    expect(whereOf(lastQuery().sql)).toContain("`locale`");
    expect(lastQuery().params).toEqual([1, "en"]);
    await expect(IdComposite.findByIds([{ id: 1, locale: "en" }, { id: 2, locale: "fr" }])).resolves.toEqual([]);
    expect(lastQuery().sql).toContain("OR");
    expect(lastQuery().params).toEqual([1, "en", 2, "fr"]);

    await expect(IdOverride.findOneById({ id: 1 })).resolves.toBeNull();
    expect(whereOf(lastQuery().sql)).toContain("`id`");
    expect(lastQuery().params).toEqual([1]);
  });

  it("binds generated bigint keys as their fitted value, with and without a transformer", async () => {
    reset();
    await expect(IdBigInt.findByIds([1, 2, 3])).resolves.toEqual([]);
    expect(lastQuery().sql).toContain("`IdBigInt`.`id` IN (?, ?, ?)");
    expect(lastQuery().params).toEqual([1, 2, 3]);
    reset();
    await expect(IdBigInt.findOneById({ id: 5 } as never)).resolves.toBeNull();
    expect(lastQuery().params).toEqual([5]);
    reset();
    await expect(IdBigInt.findOneById(row(IdBigInt, { id: 6 }) as never)).resolves.toBeNull();
    expect(lastQuery().params).toEqual([6]);

    reset();
    await expect(IdBigIntTransformer.findByIds([1, 2])).resolves.toEqual([]);
    expect(lastQuery().sql).toContain("`IdBigIntTransformer`.`id` IN (?, ?)");
    expect(lastQuery().params).toEqual([1001, 1002]);
    expect(bigIntCalls).toEqual([1, 2]);
    reset();
    await expect(IdBigIntTransformer.find(3)).resolves.toBeNull();
    expect(lastQuery().params).toEqual([1003]);
    expect(bigIntCalls).toEqual([3]);
    reset();
    await expect(IdBigIntTransformer.findOneById(4)).resolves.toBeNull();
    expect(lastQuery().params).toEqual([1004]);
    expect(bigIntCalls).toEqual([4]);
    reset();
    await expect(IdBigIntTransformer.findByIds([{ id: 5 }, row(IdBigIntTransformer, { id: 6 })])).resolves.toEqual([]);
    expect(lastQuery().params).toEqual([1005, 1006]);
    expect(bigIntCalls).toEqual([5, 6]);
    reset();
    await expect(IdBigIntTransformer.findByIds([7])).resolves.toEqual([]);
    expect(lastQuery().params).toEqual([1007]);
    expect(bigIntCalls).toEqual([7]);
  });

  it("accepts Date, binary and boolean primitives where each method supports them", async () => {
    const date = new Date("2026-01-01T00:00:00Z");
    const binary = Buffer.from([1, 2]);
    for (const [method, run, column, params, slice] of [
      ["findOneById", () => IdDate.findOneById(date), "`id`", [date], 0],
      ["findOneById", () => IdDate.findByIds([date]), "`id`", [date], 0],
      ["findOneById", () => IdDate.update(date, data() as never), "`id`", [date], 1],
      ["findOneById", () => IdDate.delete(date), "`id`", [date], 0],
      ["findOneById", () => IdBinary.findOneById(binary), "`key`", [binary], 0],
      ["findOneById", () => IdBinary.findByIds([binary, new Uint8Array([3, 4])]), "`key`", [binary, new Uint8Array([3, 4])], 0],
      ["findOneById", () => IdBinary.update(binary, data() as never), "`key`", [binary], 1],
      ["findOneById", () => IdBinary.delete(binary), "`key`", [binary], 0],
      ["findOneById", () => IdNumber.findOneById(true), "`id`", [true], 0],
      ["findOneById", () => IdNumber.findByIds([true, false]), "`id`", [true, false], 0],
      ["findOneById", () => IdNumber.update(true, data() as never), "`id`", [true], 1],
      ["findOneById", () => IdNumber.delete(true), "`id`", [true], 0],
    ] as const) {
      reset();
      await run();
      const query = lastQuery();
      expect(whereOf(query.sql), `${method} ${column}`).toContain(column);
      expect(query.params.slice(slice), `${method} ${column}`).toEqual(params);
      expect(executed).toHaveLength(1);
    }
    // find and findOrFail keep their documented primary key types: findOrFail refuses Date and boolean
    for (const id of [date, binary, true]) {
      reset();
      const error = await refused(IdDate.findOrFail(id as never));
      expect(error).toBeInstanceOf(ModelError);
      expect(error.message).toContain("takes a string, number or bigint primary key");
      expect(executed).toEqual([]);
    }
  });

  it("refuses non-primitive findOrFail ids without falling through to the list form", async () => {
    const entity = row(IdNumber, { id: 1 });
    const ids: unknown[] = [
      { id: 1 },
      entity,
      { id: 1, name: "extra" },
      Object.assign(Object.create({ name: "extra" }), { id: 1 }),
      { length: 1e9 },
      null,
      undefined,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      [],
    ];
    for (const id of ids) {
      reset();
      const error = await refused(IdNumber.findOrFail(id as never));
      expect(error, String(id)).toBeInstanceOf(ModelError);
      expect(error.message, String(id)).toContain("IdNumber.findOrFail() takes a string, number or bigint primary key");
      expect(executed, String(id)).toEqual([]);
    }
  });

  it("reads overridden primaryKey id maps and entity instances by the mapped primary key", async () => {
    const entity = row(IdOverride, { id: 1, slug: "ada", name: "ignored" });
    await expect(IdOverride.findOneById(entity as never)).resolves.toBeNull();
    expect(whereOf(lastQuery().sql)).toContain("`id`");
    expect(lastQuery().params).toEqual([1]);
    reset();
    await expect(IdOverride.findByIds([entity, { id: 2 }] as never)).resolves.toEqual([]);
    expect(lastQuery().sql).toContain("`IdOverride`.`id` IN (?, ?)");
    expect(lastQuery().params).toEqual([1, 2]);

    reset();
    await expect(IdOverride.findOneById({ slug: "ada" } as never)).rejects.toThrow("id map key");
    expect(executed).toEqual([]);
  });

  it("reads entity instances and child instances by their mapped primary key only", async () => {
    const number = row(IdNumber, { id: 2, name: "ignored" });
    await expect(IdNumber.findOneById(number as never)).resolves.toBeNull();
    expect(lastQuery().params).toEqual([2]);
    expect(whereOf(lastQuery().sql)).not.toContain("`name`");
    await expect(IdNumber.findByIds([number] as never)).resolves.toEqual([]);
    expect(lastQuery().params).toEqual([2]);

    const composite = row(IdComposite, { id: 2, locale: "en", name: "ignored" });
    await expect(IdComposite.findOneById(composite as never)).resolves.toBeNull();
    expect(lastQuery().params).toEqual([2, "en"]);

    const relation = row(IdRelation, { target: row(IdTarget, { id: 6, name: "ignored" }), targetId: 0, name: "ignored" });
    await expect(IdRelation.findOneById(relation as never)).resolves.toBeNull();
    expect(lastQuery().params).toEqual([6]);

    const embedded = row(IdEmbeddedName, { key: { a: 8, b: 2 }, name: "ignored" });
    await expect(IdEmbeddedName.findOneById(embedded as never)).resolves.toBeNull();
    expect(lastQuery().params).toEqual([8]);

    class ChildNumber extends IdNumber {}
    const child = row(ChildNumber, { id: 12, name: "ignored" });
    await expect(IdNumber.findByIds([child] as never)).resolves.toEqual([]);
    expect(lastQuery().params).toEqual([12]);

    const missing = row(IdComposite, { id: 2 });
    reset();
    await expect(IdComposite.findOneById(missing as never)).resolves.toBeNull();
    expect(executed).toEqual([]);
    await expect(IdComposite.findByIds([missing] as never)).resolves.toEqual([]);
    expect(executed).toEqual([]);
  });

  it("refuses keys outside the primary columns at any depth, own or inherited, on single and composite keys", async () => {
    type ExtraCell = { readonly label: string; readonly model: typeof Model; readonly id: unknown; readonly key: string };
    const inheritedTop = () => Object.assign(Object.create({ name: "extra" }), { id: 1 });
    const inheritedComposite = () => Object.assign(Object.create({ name: "extra" }), { id: 1, locale: "en" });
    const inheritedNested = () => ({ key: Object.assign(Object.create({ b: 6 }), { a: 5 }) });
    class InheritedGetterMap {
      id = 1;
      get name(): string {
        return "extra";
      }
    }
    const cells: ExtraCell[] = [
      { label: "inherited getter", model: IdNumber, id: new InheritedGetterMap(), key: "name" },
      { label: "packing", model: IdNumber, id: { id: 1, packing: "x" }, key: "packing" },
      { label: "name", model: IdNumber, id: { id: 1, name: "x" }, key: "name" },
      { label: "inherited top", model: IdNumber, id: inheritedTop(), key: "name" },
      { label: "length object", model: IdNumber, id: { length: 1e9 }, key: "length" },
      { label: "non-enumerable", model: IdNumber, id: Object.defineProperty({ id: 1 }, "extra", { value: 1, enumerable: false }), key: "extra" },
      { label: "proto key", model: IdNumber, id: rawParams('{"id":1,"__proto__":{"x":1}}'), key: "__proto__" },
      { label: "composite extra", model: IdComposite, id: { id: 1, locale: "en", name: "x" }, key: "name" },
      { label: "composite inherited", model: IdComposite, id: inheritedComposite(), key: "name" },
      { label: "composite missing extra", model: IdComposite, id: { id: 1, name: "x" }, key: "name" },
      { label: "embedded nested extra", model: IdEmbeddedName, id: { key: { a: 5, extra: 1 } }, key: "extra" },
      { label: "embedded inherited nested", model: IdEmbeddedName, id: inheritedNested(), key: "b" },
      { label: "relation nested extra", model: IdRelation, id: { target: { id: 5, name: "x" } }, key: "name" },
    ];
    for (const cell of cells) {
      for (const method of ["findOneById", "findByIds"] as const) {
        reset();
        const call = method === "findOneById"
          ? cell.model.findOneById(cell.id as never)
          : cell.model.findByIds([cell.id] as never);
        const error = await refused(call);
        expect(executed, `${method} ${cell.label}`).toEqual([]);
        expect(error.message, `${method} ${cell.label}`).toContain(`${method}()`);
        expect(error.message, `${method} ${cell.label}`).toContain(cell.key);
        expect(error.message, `${method} ${cell.label}`).toContain("only primary key columns in an id map");
      }
    }
  });

  it("resolves misses as null or omits them without a query", async () => {
    const misses: Array<{ label: string; model: typeof Model; id: unknown }> = [
      { label: "null", model: IdNumber, id: null },
      { label: "undefined", model: IdNumber, id: undefined },
      { label: "undefined composite", model: IdComposite, id: undefined },
      { label: "string on number", model: IdNumber, id: "bad" },
      { label: "NaN", model: IdNumber, id: Number.NaN },
      { label: "Infinity", model: IdNumber, id: Number.POSITIVE_INFINITY },
      { label: "number on string", model: IdString, id: 1 },
      { label: "number on date", model: IdDate, id: 42 },
      { label: "number on binary", model: IdBinary, id: 42 },
      { label: "transformer throws", model: IdTransformer, id: "throw" },
      { label: "transformer throws in id map", model: IdTransformer, id: { id: "throw" } },
      { label: "transformer throws on entity", model: IdTransformer, id: row(IdTransformer, { id: "throw" }) },
      { label: "transformer wrong type", model: IdTransformer, id: 1 },
      { label: "object missing part", model: IdComposite, id: { id: 1 } },
      { label: "object wrong part", model: IdComposite, id: { id: 1, locale: 2 } },
      { label: "NaN in object", model: IdNumber, id: { id: Number.NaN } },
      { label: "embedded missing leaf", model: IdEmbeddedName, id: { key: {} } },
      { label: "embedded wrong leaf", model: IdEmbeddedName, id: { key: { a: "bad" } } },
      { label: "relation missing target", model: IdRelation, id: { target: {} } },
      { label: "null in id map", model: IdNumber, id: { id: null } },
      { label: "symbol", model: IdNumber, id: Symbol("id") },
      { label: "function", model: IdNumber, id: () => 1 },
    ];
    for (const { label, model, id } of misses) {
      reset();
      await expect(model.findOneById(id as never), label).resolves.toBeNull();
      expect(executed, label).toEqual([]);
      await expect(model.findByIds([id] as never), label).resolves.toEqual([]);
      expect(executed, label).toEqual([]);
    }

    reset();
    for (const id of [new Date(Number.NaN), [], Buffer.alloc(0)]) {
      reset();
      await expect(IdNumber.findOneById(id as never), String(id)).resolves.toBeNull();
      expect(executed, String(id)).toEqual([]);
    }
  });

  it("handles findByIds arrays: TypeError, holes, a bad id, one query and one returned row", async () => {
    for (const notArray of [1, "1", {}, null, undefined, { length: 1e9 }]) {
      reset();
      const error = await refused(IdNumber.findByIds(notArray as never));
      expect(error).toBeInstanceOf(TypeError);
      expect(error.message).toContain("IdNumber.findByIds() takes an array of ids");
      expect(executed).toEqual([]);
    }
    reset();
    await expect(IdNumber.findByIds([])).resolves.toEqual([]);
    expect(executed).toEqual([]);

    reset();
    const sparse = [1, "bad", 2, null, undefined, undefined, 3];
    delete sparse[5];
    await expect(IdNumber.findByIds(sparse)).resolves.toEqual([]);
    expect(executed).toHaveLength(1);
    expect(lastQuery().params).toEqual([1, 2, 3]);
    expect(lastQuery().sql).toContain("IN (?, ?, ?)");

    reset();
    nextSelectRows = [{ IdNumber_id: 1, IdNumber_name: "ada" }];
    const found = await IdNumber.findByIds([1, 1, { id: 1 }, row(IdNumber, { id: 1 })]);
    expect(executed).toHaveLength(1);
    expect(found.map((entity) => [entity.id, entity.name])).toEqual([[1, "ada"]]);

    reset();
    await expect(IdOverride.findByIds(["ada", { id: 1 }])).resolves.toEqual([]);
    expect(executed).toHaveLength(1);
    expect(lastQuery().sql).toContain("OR");
    expect(lastQuery().params).toEqual(["ada", 1]);

    reset();
    const badListError = await refused(IdNumber.findByIds([1, { id: 2, name: "extra" }]));
    expect(executed).toEqual([]);
    expect(badListError.message).toContain("findByIds()");
    expect(badListError.message).toContain('"name"');
  });

  it("rejects with a throwing getter on an id map and reads each value once", async () => {
    const leaf = () => ({ get id(): number { throw new Error("id map getter"); } });
    const nested = () => ({ key: { get a(): number { throw new Error("nested getter"); } } });
    const relation = () => ({ get target(): { id: number } { throw new Error("relation getter"); } });
    const cases: Array<[typeof Model, () => object, string]> = [
      [IdNumber, leaf, "id map getter"],
      [IdEmbeddedName, nested, "nested getter"],
      [IdRelation, relation, "relation getter"],
    ];
    for (const [model, make, message] of cases) {
      for (const method of ["findOneById", "findByIds"] as const) {
        reset();
        const call = method === "findOneById"
          ? model.findOneById(make() as never)
          : model.findByIds([make()] as never);
        const error = await refused(call);
        expect(error.message, `${method} ${message}`).toContain(message);
        expect(executed, `${method} ${message}`).toEqual([]);
      }
    }
    const throwingEntity = row(IdNumber, {});
    Object.defineProperty(throwingEntity, "id", {
      get(): number {
        throw new Error("entity getter");
      },
    });
    for (const method of ["findOneById", "findByIds"] as const) {
      reset();
      const call = method === "findOneById"
        ? IdNumber.findOneById(throwingEntity as never)
        : IdNumber.findByIds([throwingEntity] as never);
      const error = await refused(call);
      expect(error.message, method).toContain("entity getter");
      expect(executed, method).toEqual([]);
    }

    let reads = 0;
    const once = { get id(): number { reads += 1; return 5; } };
    reset();
    await expect(IdNumber.findOneById(once as never)).resolves.toBeNull();
    expect(reads).toBe(1);
    expect(lastQuery().params).toEqual([5]);
    reads = 0;
    reset();
    await expect(IdNumber.findByIds([once] as never)).resolves.toEqual([]);
    expect(reads).toBe(1);
    expect(lastQuery().params).toEqual([5]);

    let targetReads = 0;
    let relationIdReads = 0;
    const nestedRelation = {
      get target() {
        targetReads += 1;
        return {
          get id() {
            relationIdReads += 1;
            return 8;
          },
        };
      },
    };
    reset();
    await expect(IdRelation.findOneById(nestedRelation as never)).resolves.toBeNull();
    expect(targetReads).toBe(1);
    expect(relationIdReads).toBe(1);
    expect(lastQuery().params).toEqual([8]);

    let entityReads = 0;
    const countedEntity = row(IdNumber, {});
    Object.defineProperty(countedEntity, "id", {
      get(): number {
        entityReads += 1;
        return 9;
      },
    });
    reset();
    await expect(IdNumber.findOneById(countedEntity as never)).resolves.toBeNull();
    expect(entityReads).toBe(1);
    expect(lastQuery().params).toEqual([9]);
  });

  it("treats one id-map column named twice with different values as a miss", async () => {
    for (const method of ["findOneById", "findByIds"] as const) {
      reset();
      const conflict = method === "findOneById"
        ? IdRelation.findOneById({ targetId: 1, target: { id: 2 } } as never)
        : IdRelation.findByIds([{ targetId: 1, target: { id: 2 } }] as never);
      const result = await conflict;
      expect(result, `${method} conflict`).toEqual(method === "findOneById" ? null : []);
      expect(executed, `${method} conflict`).toEqual([]);

      reset();
      const same = method === "findOneById"
        ? IdRelation.findOneById({ targetId: 1, target: { id: 1 } } as never)
        : IdRelation.findByIds([{ targetId: 1, target: { id: 1 } }] as never);
      await expect(same, `${method} same value`).resolves.toEqual(method === "findOneById" ? null : []);
      expect(executed, `${method} same value`).toHaveLength(1);
      expect(lastQuery().params, `${method} same value`).toEqual([1]);
    }
    reset();
    await expect(
      IdRelation.findByIds([{ targetId: 1, target: { id: 2 } }, { target: { id: 3 } }] as never),
    ).resolves.toEqual([]);
    expect(lastQuery().params).toEqual([3]);
    expect(executed).toHaveLength(1);
  });

  it("skips empty id-map entries and compares duplicate column values after fitting", async () => {
    const valid = (): object[] => [
      { targetId: 1, target: undefined },
      { targetId: 1, target: null },
      { targetId: 1, target: {} },
      { targetId: "1", target: { id: 1 } },
    ];
    for (const method of ["findOneById", "findByIds"] as const) {
      for (const map of valid()) {
        reset();
        const call = method === "findOneById"
          ? IdRelation.findOneById(map as never)
          : IdRelation.findByIds([map] as never);
        await expect(call, `${method} ${JSON.stringify(map)}`).resolves.toEqual(method === "findOneById" ? null : []);
        expect(executed, `${method} ${JSON.stringify(map)}`).toHaveLength(1);
        expect(lastQuery().params, `${method} ${JSON.stringify(map)}`).toEqual([map.targetId]);
      }
      for (const map of [
        { targetId: 1, target: { id: 2 } },
        { target: undefined },
        { target: null },
        { target: {} },
      ]) {
        reset();
        const call = method === "findOneById"
          ? IdRelation.findOneById(map as never)
          : IdRelation.findByIds([map] as never);
        await expect(call, `${method} ${JSON.stringify(map)}`).resolves.toEqual(method === "findOneById" ? null : []);
        expect(executed, `${method} ${JSON.stringify(map)}`).toEqual([]);
      }
      for (const map of [{ id: 1, locale: undefined }, { id: 1, locale: null }]) {
        reset();
        const call = method === "findOneById"
          ? IdComposite.findOneById(map as never)
          : IdComposite.findByIds([map] as never);
        await expect(call, `${method} ${JSON.stringify(map)}`).resolves.toEqual(method === "findOneById" ? null : []);
        expect(executed, `${method} ${JSON.stringify(map)}`).toEqual([]);
      }
    }
    for (const [model, map] of [
      [IdNumber, { id: null }],
      [IdEmbeddedName, { key: {} }],
      [IdEmbeddedName, { key: { a: undefined } }],
    ] as const) {
      reset();
      await expect(model.findOneById(map as never)).resolves.toBeNull();
      expect(executed).toEqual([]);
      await expect(model.findByIds([map] as never)).resolves.toEqual([]);
      expect(executed).toEqual([]);
    }

    let directReads = 0;
    let targetReads = 0;
    let nestedReads = 0;
    const counted = {
      get targetId() {
        directReads += 1;
        return "1";
      },
      get target() {
        targetReads += 1;
        return {
          get id() {
            nestedReads += 1;
            return 1;
          },
        };
      },
    };
    reset();
    await expect(IdRelation.findOneById(counted as never)).resolves.toBeNull();
    expect(executed).toHaveLength(1);
    expect(lastQuery().params).toEqual(["1"]);
    expect([directReads, targetReads, nestedReads]).toEqual([1, 1, 1]);
  });

  it("treats a non-object value in a relation or embedded id-map slot as a miss without a query", async () => {
    const badValues: Array<{ readonly label: string; readonly value: unknown }> = [
      { label: "number", value: 2 },
      { label: "string", value: "bad" },
      { label: "boolean", value: true },
      { label: "Date", value: new Date("2026-01-01T00:00:00Z") },
      { label: "Buffer", value: Buffer.from([1, 2, 3]) },
      { label: "function", value: () => 1 },
    ];
    for (const { label, value } of badValues) {
      const cases: Array<{ readonly label: string; readonly model: typeof Model; readonly id: object }> = [
        { label: "single relation", model: IdRelation, id: { targetId: 1, target: value } },
        { label: "single embedded", model: IdEmbeddedName, id: { key: value } },
        { label: "composite relation", model: IdCompositeRelation, id: { targetId: 1, locale: "en", target: value } },
        { label: "composite embedded", model: IdCompositeEmbedded, id: { key: value, locale: "en" } },
      ];
      for (const cell of cases) {
        for (const method of ["findOneById", "findByIds"] as const) {
          reset();
          const call = method === "findOneById"
            ? cell.model.findOneById(cell.id as never)
            : cell.model.findByIds([cell.id] as never);
          await expect(call, `${label} ${cell.label} ${method}`).resolves.toEqual(
            method === "findOneById" ? null : [],
          );
          expect(executed, `${label} ${cell.label} ${method}`).toEqual([]);
        }
      }
    }
    for (const method of ["findOneById", "findByIds"] as const) {
      reset();
      const relationCall = method === "findOneById"
        ? IdRelation.findOneById({ targetId: 1, target: {} } as never)
        : IdRelation.findByIds([{ targetId: 1, target: {} }] as never);
      await expect(relationCall, `${method} empty relation container`).resolves.toEqual(
        method === "findOneById" ? null : [],
      );
      expect(executed, `${method} empty relation container`).toHaveLength(1);
      expect(lastQuery().params, `${method} empty relation container`).toEqual([1]);

      reset();
      const compositeCall = method === "findOneById"
        ? IdCompositeRelation.findOneById({ targetId: 1, locale: "en", target: {} } as never)
        : IdCompositeRelation.findByIds([{ targetId: 1, locale: "en", target: {} }] as never);
      await expect(compositeCall, `${method} empty composite container`).resolves.toEqual(
        method === "findOneById" ? null : [],
      );
      expect(executed, `${method} empty composite container`).toHaveLength(1);
      expect(lastQuery().params, `${method} empty composite container`).toEqual([1, "en"]);
    }
    const unknownCases: Array<[typeof Model, object]> = [
      [IdRelation, { targetId: 1, target: 2, extra: 3 }],
      [IdRelation, { target: 2, extra: 3 }],
      [IdCompositeRelation, { targetId: 1, locale: "en", target: 2, extra: 3 }],
      [IdCompositeEmbedded, { key: 2, locale: "en", extra: 3 }],
    ];
    for (const [model, id] of unknownCases) {
      for (const method of ["findOneById", "findByIds"] as const) {
        reset();
        const call = method === "findOneById"
          ? model.findOneById(id as never)
          : model.findByIds([id] as never);
        const error = await refused(call);
        expect(error.message, `${model.name} ${method} ${JSON.stringify(id)}`).toContain("extra");
        expect(executed, `${model.name} ${method} ${JSON.stringify(id)}`).toEqual([]);
      }
    }
  });

  it("handles long findByIds lists in one query without counting its own branches", async () => {
    const timed = async <T>(run: () => Promise<T>): Promise<{ ms: number; result: T }> => {
      const start = performance.now();
      const result = await run();
      return { ms: performance.now() - start, result };
    };
    const placeholders = (sql: string): number => (sql.match(/\?/g) ?? []).length;

    const instances = Array.from({ length: 20_000 }, (_, index) => row(IdNumber, { id: index }));
    reset();
    const oursInstances = await timed(() => IdNumber.findByIds(instances as never));
    const instanceQuery = lastQuery();
    expect(executed).toHaveLength(1);
    expect(oursInstances.result).toEqual([]);
    expect(instanceQuery.sql).toContain("`IdNumber`.`id` IN (");
    expect(placeholders(instanceQuery.sql)).toBe(20_000);
    expect(instanceQuery.params).toHaveLength(20_000);
    expect(instanceQuery.params[0]).toBe(0);
    expect(instanceQuery.params.at(-1)).toBe(19_999);
    reset();
    const plainInstances = await timed(() => dataSource.getRepository(IdNumber).findByIds(instances as never));
    expect(executed).toHaveLength(1);
    expect(plainInstances.result).toEqual([]);
    expect(lastQuery().params).toEqual(instanceQuery.params);
    expect(lastQuery().sql).toContain("`IdNumber`.`id` IN (");
    expect(oursInstances.ms).toBeLessThan(15_000);
    expect(plainInstances.ms).toBeLessThan(15_000);

    const compositeMaps = Array.from({ length: 10_000 }, (_, index) => ({ id: index, locale: "en" }));
    reset();
    const oursComposite = await timed(() => IdComposite.findByIds(compositeMaps as never));
    const compositeQuery = lastQuery();
    expect(executed).toHaveLength(1);
    expect(oursComposite.result).toEqual([]);
    expect(compositeQuery.sql).toContain(" OR ");
    expect(compositeQuery.sql).toContain("`IdComposite`.`id` = ?");
    expect(compositeQuery.sql).toContain("`IdComposite`.`locale` = ?");
    expect(compositeQuery.params).toHaveLength(20_000);
    expect(compositeQuery.params.slice(0, 4)).toEqual([0, "en", 1, "en"]);
    reset();
    const plainComposite = await timed(() => dataSource.getRepository(IdComposite).findByIds(compositeMaps as never));
    expect(executed).toHaveLength(1);
    expect(plainComposite.result).toEqual([]);
    expect(lastQuery().params).toEqual(compositeQuery.params);
    expect(oursComposite.ms).toBeLessThan(15_000);
    expect(plainComposite.ms).toBeLessThan(120_000);

    const embeddedMaps = Array.from({ length: 10_000 }, (_, index) => ({ key: { a: index } }));
    reset();
    const oursEmbedded = await timed(() => IdEmbeddedName.findByIds(embeddedMaps as never));
    const embeddedQuery = lastQuery();
    expect(executed).toHaveLength(1);
    expect(oursEmbedded.result).toEqual([]);
    expect(embeddedQuery.sql).toContain("`IdEmbeddedName`.`keyA` IN (");
    expect(embeddedQuery.sql).not.toContain(" OR ");
    expect(placeholders(embeddedQuery.sql)).toBe(10_000);
    expect(embeddedQuery.params).toHaveLength(10_000);
    expect(embeddedQuery.params[0]).toBe(0);
    expect(embeddedQuery.params.at(-1)).toBe(9_999);
    reset();
    const plainEmbedded = await timed(() =>
      dataSource.getRepository(IdEmbeddedName).findByIds(embeddedMaps as never)
    );
    expect(executed).toHaveLength(1);
    expect(plainEmbedded.result).toEqual([]);
    expect(lastQuery().params).toEqual(embeddedQuery.params);
    expect(lastQuery().sql).toContain(" OR ");
    expect(embeddedQuery.sql.length).toBeLessThan(lastQuery().sql.length);
    expect(oursEmbedded.ms).toBeLessThan(15_000);
    expect(plainEmbedded.ms).toBeLessThan(120_000);
  }, 120_000);

  it("passes long and unicode string ids through unchanged", async () => {
    const long = "a".repeat(100_000);
    const unicode = "pässwörd\u0000\u0001\uD800";
    for (const id of [long, unicode]) {
      reset();
      await expect(IdString.findOneById(id)).resolves.toBeNull();
      expect(lastQuery().params).toEqual([id]);
      reset();
      await expect(IdString.findByIds([id])).resolves.toEqual([]);
      expect(lastQuery().params).toEqual([id]);
      reset();
      await expect(IdString.findByIds([{ code: id }])).resolves.toEqual([]);
      expect(lastQuery().params).toEqual([id]);
    }
  });

  it("binds a transformer key once per bound value and preserves SQL/parameters for valid ids", async () => {
    await expect(IdTransformer.findOneById("a")).resolves.toBeNull();
    expect(keyCalls).toEqual(["a"]);
    expect(lastQuery().params).toEqual(["key-a"]);
    reset();
    await expect(IdTransformer.findByIds(["a", "b"])).resolves.toEqual([]);
    expect(keyCalls).toEqual(["a", "b"]);
    expect(lastQuery().params).toEqual(["key-a", "key-b"]);
    expect(whereOf(lastQuery().sql)).toContain("`id` IN (?, ?)");
    reset();
    await expect(IdTransformer.findOneById({ id: "a" })).resolves.toBeNull();
    expect(keyCalls).toEqual(["a"]);
    expect(lastQuery().params).toEqual(["key-a"]);
    reset();
    await expect(IdTransformer.findByIds([{ id: "a" }, { id: "b" }])).resolves.toEqual([]);
    expect(keyCalls).toEqual(["a", "b"]);
    expect(lastQuery().params).toEqual(["key-a", "key-b"]);
  });

  it("matches TypeORM for valid ids and keeps the guarded find/findOne behavior", async () => {
    const compare = async (model: typeof Model, id: unknown) => {
      reset();
      await model.findOneById(id as never);
      const modelQuery = lastQuery();
      reset();
      await dataSource.getRepository(model.name).findOneById(id as never);
      const plainQuery = lastQuery();
      expect(modelQuery.params).toEqual(plainQuery.params);
    };
    await compare(IdNumber, 1);
    await compare(IdString, "ada");
    // TypeORM's findOneById() treats a Date argument as an id map; the id map form is the valid comparison
    await compare(IdDate, { id: new Date("2026-01-01T00:00:00Z") });
    reset();
    await IdDate.findOneById(new Date("2026-01-01T00:00:00Z"));
    expect(lastQuery().params).toEqual([new Date("2026-01-01T00:00:00Z")]);
    // TypeORM's findOneById() also treats a Buffer argument as an id map; compare its id map form
    await compare(IdBinary, { key: Buffer.from([1, 2]) });
    reset();
    await IdBinary.findOneById(Buffer.from([1, 2]));
    expect(lastQuery().params).toEqual([Buffer.from([1, 2])]);
    await compare(IdTransformer, "a");
    await compare(IdEmbeddedName, 5);
    await compare(IdRelation, { target: { id: 5 } });
    await compare(IdComposite, { id: 1, locale: "en" });

    reset();
    await IdEmbeddedName.findByIds([5, { key: { a: 6 } }]);
    const modelEmbedded = lastQuery();
    reset();
    await dataSource.getRepository(IdEmbeddedName).findByIds([5, { key: { a: 6 } }]);
    expect(modelEmbedded.params).toEqual(lastQuery().params);

    reset();
    await IdComposite.findByIds([{ id: 1, locale: "en" }, { id: 2, locale: "fr" }]);
    const modelComposite = lastQuery();
    reset();
    await dataSource.getRepository(IdComposite).findByIds([{ id: 1, locale: "en" }, { id: 2, locale: "fr" }]);
    expect(modelComposite.params).toEqual(lastQuery().params);

    // Eager relations come from the guarded find/findOne, and soft-deleted rows are filtered by both
    reset();
    await IdEagerOwner.findByIds([1]);
    expect(lastQuery().sql).toContain("LEFT JOIN");
    reset();
    await dataSource.getRepository(IdEagerOwner).findByIds([1]);
    expect(lastQuery().sql).not.toContain("LEFT JOIN");
    reset();
    await IdEagerOwner.findOneById(1);
    expect(lastQuery().sql).toContain("LEFT JOIN");

    reset();
    await IdSoft.findByIds([1]);
    expect(whereOf(lastQuery().sql)).toContain("deletedAt");
    expect(whereOf(lastQuery().sql)).toContain("IS NULL");
    reset();
    await dataSource.getRepository(IdSoft).findByIds([1]);
    expect(whereOf(lastQuery().sql)).toContain("deletedAt");
  });

  it("joins and returns the eager relation for findByIds() and find()", async () => {
    const eagerRow = {
      IdEagerOwner_id: 1,
      IdEagerOwner_name: "owner",
      IdEagerOwner__target_id: 7,
      IdEagerOwner__target_name: "target",
    };
    for (const [label, run] of [
      ["findByIds", () => IdEagerOwner.findByIds([1])],
      ["find", () => IdEagerOwner.find({ where: { id: 1 } } as never)],
    ] as const) {
      reset();
      nextSelectRows = [eagerRow];
      const owners = await run();
      expect(lastQuery().sql, label).toContain("LEFT JOIN");
      expect(owners, label).toHaveLength(1);
      expect(owners[0], label).toBeInstanceOf(IdEagerOwner);
      expect(owners[0]!.target, label).toBeInstanceOf(IdEagerTarget);
      expect(owners[0]!.target.id, label).toBe(7);
      expect(owners[0]!.target.name, label).toBe("target");
    }
  });

  it("returns a rejected Promise and never throws synchronously", async () => {
    const rejecting: Array<() => Promise<unknown>> = [
      () => IdNumber.findOneById({ id: 1, name: "x" } as never),
      () => IdNumber.findByIds(1 as never),
      () => IdNumber.findByIds([{ id: 1, name: "x" }] as never),
    ];
    for (const call of rejecting) {
      let promise: Promise<unknown> | undefined;
      expect(() => {
        promise = call();
      }).not.toThrow();
      expect(promise).toBeInstanceOf(Promise);
      await refused(promise!);
    }
    let missing: Promise<unknown> | undefined;
    expect(() => {
      missing = IdNumber.findOneById(1);
    }).not.toThrow();
    expect(missing).toBeInstanceOf(Promise);
    await expect(missing).resolves.toBeNull();
  });
});

describe("Model options, json transformer and update order fixes (A12)", () => {
  it("keeps prototype options for find, findOne, findAndCount, exists and count when a where is given", async () => {
    class Options {
      readonly where = { id: 1 };
      get take(): number {
        return 2;
      }
      get skip(): number {
        return 1;
      }
    }
    const repository = dataSource.getRepository(IdNumber.name);
    const captured: Record<string, Record<string, unknown>> = {};
    const methods = ["find", "findOne", "findAndCount", "exists", "count"] as const;
    const restores: Array<() => void> = [];
    for (const method of methods) {
      const original = (repository as unknown as Record<string, (...args: unknown[]) => unknown>)[method]!;
      (repository as unknown as Record<string, (...args: unknown[]) => unknown>)[method] = function (
        this: unknown,
        options?: unknown,
      ) {
        captured[method] = options as Record<string, unknown>;
        return original.call(this, options);
      };
      restores.push(() => {
        (repository as unknown as Record<string, (...args: unknown[]) => unknown>)[method] = original;
      });
    }
    try {
      reset();
      await IdNumber.find(new Options() as never);
      await IdNumber.findOne(new Options() as never);
      await IdNumber.findAndCount(new Options() as never);
      await IdNumber.exists(new Options() as never);
      await IdNumber.count(new Options() as never);
      for (const method of methods) {
        expect(captured[method], method).toBeDefined();
        expect(captured[method]!.where, method).toEqual({ id: 1 });
        expect(captured[method]!.take, method).toBe(2);
        expect(captured[method]!.skip, method).toBe(1);
      }
    } finally {
      for (const restore of restores) restore();
    }
  });

  it("lets a throwing options getter through for own and class getters", async () => {
    class ThrowingOptions {
      readonly where = { id: 1 };
      get take(): number {
        throw new Error("class option getter");
      }
    }
    const own = () => ({
      where: { id: 1 },
      get order(): unknown {
        throw new Error("own option getter");
      },
    });
    const methods: Array<[string, (model: typeof Model, options: unknown) => Promise<unknown>]> = [
      ["find", (model, options) => model.find(options as never)],
      ["findOne", (model, options) => model.findOne(options as never)],
      ["findOneOrFail", (model, options) => model.findOneOrFail(options as never)],
      ["findAndCount", (model, options) => model.findAndCount(options as never)],
      ["exists", (model, options) => model.exists(options as never)],
      ["count", (model, options) => model.count(options as never)],
    ];
    for (const [method, run] of methods) {
      reset();
      const ownError = await refused(run(IdNumber, own()));
      expect(ownError.message, `${method} own`).toContain("own option getter");
      expect(executed, `${method} own`).toEqual([]);
      reset();
      const classError = await refused(run(IdNumber, new ThrowingOptions()));
      expect(classError.message, `${method} class`).toContain("class option getter");
      expect(executed, `${method} class`).toEqual([]);
    }
  });

  it("skips the guard's extra transformer.to call for a direct scalar, Date and Buffer on a json transformer column", async () => {
    reset();
    await expect(IdJson.findOneBy({ meta: "ada" } as never)).resolves.toBeNull();
    expect(jsonCalls).toBe(1);
    expect(lastQuery().params).toEqual(["json-ada"]);
    reset();
    await expect(IdJson.findOneBy({ meta: new Date(0) } as never)).resolves.toBeNull();
    expect(jsonCalls).toBe(1);
    reset();
    await expect(IdJson.findOneBy({ meta: Buffer.from("x") } as never)).resolves.toBeNull();
    expect(jsonCalls).toBe(1);
  });

  it("tables update()/delete() object criteria across id kinds", async () => {
    type WriteCell = {
      readonly label: string;
      readonly criteria: () => unknown;
      readonly outcome: "accept" | "refuse";
      readonly message?: string;
      readonly code?: string;
    };
    const inherited = () => Object.assign(Object.create({ name: "inherited" }), { id: 1 });
    const inheritedUnknown = () => Object.assign(Object.create({ nope: 1 }), { id: 1 });
    const entity = () => row(IdNumber, { id: 1 });
    const cells: WriteCell[] = [
      { label: "number primitive", criteria: () => 1, outcome: "accept" },
      { label: "number id map", criteria: () => ({ id: 1 }), outcome: "accept" },
      { label: "entity instance", criteria: entity, outcome: "accept" },
      { label: "extra known column", criteria: () => ({ id: 1, name: "ada" }), outcome: "accept" },
      { label: "inherited known column", criteria: inherited, outcome: "accept" },
      { label: "inherited unknown column", criteria: inheritedUnknown, outcome: "refuse", message: 'Property "nope" was not found' },
      { label: "extra unknown column", criteria: () => ({ id: 1, nope: 1 }), outcome: "refuse", message: 'Property "nope" was not found' },
      { label: "object with length", criteria: () => ({ length: 1e9 }), outcome: "refuse", message: 'Property "length" was not found' },
      { label: "null", criteria: () => null, outcome: "refuse", message: "at least one condition" },
      { label: "undefined", criteria: () => undefined, outcome: "refuse", message: "at least one condition" },
      { label: "empty object", criteria: () => ({}), outcome: "refuse", message: "at least one condition" },
      { label: "NaN", criteria: () => Number.NaN, outcome: "refuse", code: "COLUMN_VALUE_TYPE" },
      { label: "wrong type", criteria: () => "bad", outcome: "refuse", code: "COLUMN_VALUE_TYPE" },
      { label: "list with one bad id", criteria: () => [1, "bad"], outcome: "refuse", code: "COLUMN_VALUE_TYPE" },
      { label: "same row twice in a list", criteria: () => [1, 1], outcome: "accept" },
      { label: "mixed primitive and object list", criteria: () => [1, { id: 1 }], outcome: "refuse", message: "takes a where object" },
    ];
    for (const method of ["update", "delete"] as const) {
      for (const cell of cells) {
        reset();
        const call = method === "update"
          ? IdNumber.update(cell.criteria() as never, data() as never)
          : IdNumber.delete(cell.criteria() as never);
        if (cell.outcome === "refuse") {
          const error = await refused(call);
          expect(executed, `${method} ${cell.label}`).toEqual([]);
          if (cell.message !== undefined) expect(error.message, `${method} ${cell.label}`).toContain(cell.message);
          if (cell.code !== undefined) expect(error.code, `${method} ${cell.label}`).toBe(cell.code);
        } else {
          await call;
          expect(executed, `${method} ${cell.label}`).toHaveLength(1);
        }
      }
    }
    // A composite key accepts an id map and a partial where object as write criteria, and refuses a primitive id
    for (const method of ["update", "delete"] as const) {
      reset();
      const run = (criteria: unknown) => method === "update"
        ? IdComposite.update(criteria as never, data() as never)
        : IdComposite.delete(criteria as never);
      await run({ id: 1, locale: "en" });
      expect(executed, `${method} composite id map`).toHaveLength(1);
      reset();
      await run({ id: 1 });
      expect(executed, `${method} composite partial where`).toHaveLength(1);
      reset();
      const error = await refused(run(1));
      expect(executed, `${method} composite primitive`).toEqual([]);
      expect(error.message).toContain("has a composite primary key");
    }
  });

  it("refuses reserved Raw() parameter names in finders with one method-neutral message and in writes", async () => {
    const names = ["discriminatorColumnValues", "__proto__"];
    for (const name of names) {
      const where = () => ({ id: Raw((alias) => `${alias} = :${name}`, rawParams(JSON.stringify({ [name]: 1 }))) });
      const finders: Array<[string, () => Promise<unknown>]> = [
        ["findOneBy", () => IdNumber.findOneBy(where() as never)],
        ["findBy", () => IdNumber.findBy(where() as never)],
        ["findOneByOrFail", () => IdNumber.findOneByOrFail(where() as never)],
        ["findAndCountBy", () => IdNumber.findAndCountBy(where() as never)],
        ["existsBy", () => IdNumber.existsBy(where() as never)],
        ["countBy", () => IdNumber.countBy(where() as never)],
        ["sum", () => IdNumber.sum("id", where() as never)],
        ["average", () => IdNumber.average("id", where() as never)],
        ["minimum", () => IdNumber.minimum("id", where() as never)],
        ["maximum", () => IdNumber.maximum("id", where() as never)],
        ["find", () => IdNumber.find({ where: where() } as never)],
        ["findOne", () => IdNumber.findOne({ where: where() } as never)],
        ["findOneOrFail", () => IdNumber.findOneOrFail({ where: where() } as never)],
        ["findAndCount", () => IdNumber.findAndCount({ where: where() } as never)],
        ["exists", () => IdNumber.exists({ where: where() } as never)],
        ["count", () => IdNumber.count({ where: where() } as never)],
      ];
      for (const [method, call] of finders) {
        reset();
        const error = await refused(call());
        expect(executed, `${method} ${name}`).toEqual([]);
        expect(error.message, `${method} ${name}`).toContain(`cannot bind the Raw() parameter "${name}"`);
        expect(error.message, `${method} ${name}`).not.toContain(`${method}()`);
      }
      for (const method of ["update", "delete"] as const) {
        reset();
        const error = await refused(
          method === "update"
            ? IdNumber.update(where() as never, data() as never)
            : IdNumber.delete(where() as never),
        );
        expect(executed, `${method} ${name}`).toEqual([]);
        expect(error.message, `${method} ${name}`).toContain(`${method}() cannot bind the Raw() parameter "${name}"`);
        expect(error.message, `${method} ${name}`).toContain('"__proto__"');
      }
    }
    // Nested inside Not() and on a relation key too
    const nested: Array<[typeof Model, () => unknown]> = [
      [
        IdNumber,
        () => ({ id: Not(Raw((alias) => `${alias} = :discriminatorColumnValues`, { discriminatorColumnValues: 1 })) }),
      ],
      [IdRelation, () => ({ target: Raw((alias) => `${alias} = :__proto__`, rawParams('{"__proto__":1}')) })],
    ];
    for (const [model, where] of nested) {
      reset();
      await expect(model.findOneBy(where() as never)).rejects.toThrow("cannot bind the Raw() parameter");
      expect(executed).toEqual([]);
    }
  });

  it("checks update() criteria before casting the data, so a refused call does not hash", async () => {
    let hashCalls = 0;
    class CountingHasher extends Hasher {
      override make(value: string): string {
        hashCalls += 1;
        return `hashed-${value}`;
      }
    }
    const restore = Hash.fake(new CountingHasher());
    try {
      reset();
      const empty = await refused(IdCredential.update({} as never, { password: "secret" } as never));
      expect(empty.message).toContain("takes at least one condition");
      expect(hashCalls).toBe(0);
      expect(executed).toEqual([]);

      reset();
      const both = await refused(IdCredential.update({} as never, { password: 42 } as never));
      expect(both.message).toContain("takes at least one condition");
      expect(both.message).not.toContain("credential cast");
      expect(hashCalls).toBe(0);
      expect(executed).toEqual([]);

      reset();
      await IdCredential.update(1, { password: "secret" } as never);
      expect(hashCalls).toBe(1);
      expect(executed).toHaveLength(1);
    } finally {
      restore();
    }
  });
});
