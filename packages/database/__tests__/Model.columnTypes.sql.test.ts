// A10 #464: every column type family, operator, transformer and json/transformer operator budget tested against the SQL
// TypeORM builds (docs/v1/database.md › Model). A mysql DataSource builds the metadata and statement without a connection.
import "reflect-metadata";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  And,
  Any,
  ArrayContainedBy,
  ArrayContains,
  ArrayOverlap,
  Between,
  DataSource,
  EntitySchema,
  Equal,
  FindOperator,
  ILike,
  In,
  IsNull,
  LessThan,
  Like,
  Not,
  Or,
  Raw,
  type SelectQueryBuilder,
} from "typeorm";
import { format } from "mysql2";
import Model from "../src/eloquent/Model";

const toNumberFromDecimal = {
  to: (value: unknown) => (typeof value === "string" ? Number(value) : value),
  from: (value: unknown) => (value === null || value === undefined ? value : String(value)),
};

let prefixToCalls = 0;

const prefixTransformer = {
  to: (value: unknown) => {
    prefixToCalls++;
    return typeof value === "string" ? `x${value}` : value;
  },
  from: (value: unknown) => value,
};

let arrayToCalls = 0;

const arrayPrefixTransformer = {
  to: (value: unknown) => {
    arrayToCalls++;
    if (!Array.isArray(value)) throw new TypeError("array transformer expects an array");
    return value.map((entry) => (typeof entry === "string" ? `x${entry}` : entry));
  },
  from: (value: unknown) => value,
};

const brokenArrayTransformer = {
  to: () => "not-an-array",
  from: (value: unknown) => value,
};

let strictToCalls = 0;

const strictStringTransformer = {
  to: (value: unknown) => {
    strictToCalls++;
    if (typeof value !== "string") throw new TypeError("expected a string");
    return `x${value}`;
  },
  from: (value: unknown) => value,
};

let itemToCalls = 0;

const itemTransformer = {
  to: (value: unknown) => {
    itemToCalls++;
    return typeof value === "string" ? `item-${value}` : value;
  },
  from: (value: unknown) => (typeof value === "string" ? value.replace(/^item-/, "") : value),
};

const toObject = {
  to: () => ({ bad: 1 }),
  from: (value: unknown) => value,
};

const toNumberOnString = {
  to: () => 42,
  from: (value: unknown) => value,
};

const toTextOnNumber = {
  to: () => "not-a-number",
  from: (value: unknown) => value,
};

class TypeUser extends Model {
  declare id: number;
  declare name: string;
  declare varcharValue: string;
  declare textValue: string;
  declare uuidValue: string;
  declare enumValue: "draft" | "published";
  declare setValue: string;
  declare intValue: number;
  declare decimalValue: string;
  declare floatValue: number;
  declare tinyValue: number;
  declare bigValue: string;
  declare boolCtor: boolean;
  declare boolValue: boolean;
  declare dateCtor: Date;
  declare dateValue: string;
  declare timeValue: string;
  declare binaryValue: Uint8Array;
  declare jsonValue: unknown;
  declare jsonNative: unknown;
  declare jsonTransformed: unknown;
  declare unknownValue: number;
  declare transformedValue: number;
  declare transformedString: string;
  declare arrayTransform: unknown;
  declare brokenArray: unknown;
  declare strictString: string;
  declare toObject: unknown;
  declare toNumberOnString: unknown;
  declare toTextOnNumber: unknown;
  declare parent: TypeUser | null;
}

class ShadowAccount extends Model {
  declare id: number;
  declare owner: string;
}

class ShadowThing extends Model {
  declare id: number;
  declare owner: ShadowAccount;
}

class TransformedTarget extends Model {
  declare id: string;
}

class TransformedOwner extends Model {
  declare id: number;
  declare target: TransformedTarget;
}

const userSchema = new EntitySchema({
  name: "TypeUser",
  tableName: "type_user",
  target: TypeUser,
  columns: {
    id: { type: Number, primary: true },
    name: { type: String },
    varcharValue: { type: "varchar", length: 32 },
    textValue: { type: "text" },
    uuidValue: { type: "uuid" },
    enumValue: { type: "enum", enum: ["draft", "published"] },
    setValue: { type: "set", enum: ["a", "b"] },
    intValue: { type: "int" },
    decimalValue: { type: "decimal", precision: 10, scale: 2 },
    floatValue: { type: "float" },
    tinyValue: { type: "tinyint" },
    bigValue: { type: "bigint" },
    boolCtor: { type: Boolean },
    boolValue: { type: "bool" },
    dateCtor: { type: Date },
    dateValue: { type: "date" },
    timeValue: { type: "time" },
    binaryValue: { type: "varbinary", length: 16 },
    jsonValue: { type: "simple-json" },
    jsonNative: { type: "json" },
    jsonTransformed: { type: "simple-json", transformer: prefixTransformer },
    unknownValue: { type: "year" },
    transformedValue: { type: "decimal", precision: 10, scale: 2, transformer: toNumberFromDecimal },
    transformedString: { type: String, transformer: prefixTransformer },
    arrayTransform: { type: String, transformer: arrayPrefixTransformer },
    brokenArray: { type: String, transformer: brokenArrayTransformer },
    strictString: { type: String, transformer: strictStringTransformer },
    toObject: { type: String, transformer: toObject },
    toNumberOnString: { type: String, transformer: toNumberOnString },
    toTextOnNumber: { type: Number, transformer: toTextOnNumber },
  },
  relations: {
    parent: {
      type: "many-to-one",
      target: "TypeUser",
      joinColumn: { name: "parentId", referencedColumnName: "id" },
    },
  },
});

const shadowAccountSchema = new EntitySchema({
  name: "ShadowAccount",
  tableName: "shadow_account",
  target: ShadowAccount,
  columns: {
    id: { type: Number, primary: true },
    owner: { type: String, unique: true },
  },
});

const shadowThingSchema = new EntitySchema({
  name: "ShadowThing",
  tableName: "shadow_thing",
  target: ShadowThing,
  columns: {
    id: { type: Number, primary: true },
  },
  relations: {
    owner: {
      type: "many-to-one",
      target: "ShadowAccount",
      joinColumn: { name: "ownerKey", referencedColumnName: "owner" },
    },
  },
});

const transformedTargetSchema = new EntitySchema({
  name: "TransformedTarget",
  tableName: "transformed_target",
  target: TransformedTarget,
  columns: {
    id: { type: String, primary: true, transformer: itemTransformer },
  },
});

const transformedOwnerSchema = new EntitySchema({
  name: "TransformedOwner",
  tableName: "transformed_owner",
  target: TransformedOwner,
  columns: {
    id: { type: Number, primary: true },
  },
  relations: {
    target: {
      type: "many-to-one",
      target: "TransformedTarget",
      joinColumn: { name: "targetId", referencedColumnName: "id" },
    },
  },
});

const queries: SelectQueryBuilder<unknown>[] = [];
let dataSource: DataSource;

const lastSql = (): string => {
  const query = queries.at(-1);
  expect(query).toBeDefined();
  const [sql, parameters] = query!.getQueryAndParameters();
  return format(sql, parameters, false, "Z");
};

const refusedMessage = async (lookup: Promise<unknown>): Promise<string> => {
  try {
    await lookup;
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("the where was accepted");
};

/** Replaces findOneBy() with a real TypeORM query builder that records the where the rewrite hands to TypeORM. */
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
    entities: [userSchema, shadowAccountSchema, shadowThingSchema, transformedTargetSchema, transformedOwnerSchema],
    synchronize: false,
  });
  await (dataSource as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas();
  attach(TypeUser);
  attach(ShadowAccount);
  attach(ShadowThing);
  attach(TransformedTarget);
  attach(TransformedOwner);
});

beforeEach(() => {
  queries.length = 0;
  prefixToCalls = 0;
  arrayToCalls = 0;
  strictToCalls = 0;
  itemToCalls = 0;
});

afterAll(async () => {
  if (dataSource?.isInitialized) await dataSource.destroy();
});

describe("Model.findOneBy() column value types over real SQL (A10)", () => {
  it("accepts a string and keeps Date and Buffer on string-like columns, refusing number, boolean and bigint", async () => {
    const columns = ["name", "varcharValue", "textValue", "uuidValue", "enumValue", "setValue"] as const;
    const strings: Record<(typeof columns)[number], string> = {
      name: "ada",
      varcharValue: "ada",
      textValue: "ada",
      uuidValue: "123e4567-e89b-12d3-a456-426614174000",
      enumValue: "draft",
      setValue: "a",
    };
    for (const column of columns) {
      await expect(TypeUser.findOneBy({ [column]: strings[column] } as never)).resolves.toBeNull();
      expect(lastSql()).toContain(`\`${column}\` = '${strings[column]}'`);
    }
    for (const column of ["name", "varcharValue", "textValue"] as const) {
      await expect(TypeUser.findOneBy({ [column]: new Date("2026-01-01T00:00:00.000Z") } as never))
        .resolves.toBeNull();
      await expect(TypeUser.findOneBy({ [column]: Buffer.from("x") } as never)).resolves.toBeNull();
    }
    for (const value of [42, true, 1n]) {
      const message = await refusedMessage(TypeUser.findOneBy({ name: value } as never));
      expect(message).toContain('"name" is a string column: pass String(value), got');
    }
    for (const column of ["varcharValue", "textValue", "uuidValue", "enumValue", "setValue"] as const) {
      expect(await refusedMessage(TypeUser.findOneBy({ [column]: 42 } as never))).toContain(
        `"${column}" is a string column: pass String(value)`,
      );
    }
    expect(queries).toHaveLength(columns.length + 6);
  });

  it("accepts a finite number, bigint, boolean or plain decimal string on numeric columns and refuses other strings", async () => {
    const columns = ["intValue", "decimalValue", "floatValue", "tinyValue", "bigValue"] as const;
    for (const column of columns) {
      for (const value of [0, 42, -1.5, 1n, true, false, "42", "-7", "+1.5", "01", "1.50"]) {
        await expect(TypeUser.findOneBy({ [column]: value } as never), `${column} ${String(value)}`)
          .resolves.toBeNull();
        expect(lastSql()).toContain(`\`${column}\` =`);
      }
    }
    for (const column of ["intValue", "decimalValue", "floatValue", "tinyValue", "bigValue"] as const) {
      for (const value of ["", " 1", "1 ", "1e3", "0x10", "1abc", ".5", "1.", "abc", new Date(0), Buffer.from("x")]) {
        const message = await refusedMessage(TypeUser.findOneBy({ [column]: value } as never));
        expect(message, `${column} ${String(value)}`).toContain(`"${column}" is a numeric column`);
      }
    }
  });

  it("accepts only boolean, 0, 1, '0' or '1' on a boolean column", async () => {
    for (const column of ["boolCtor", "boolValue"] as const) {
      for (const value of [true, false, 0, 1, "0", "1"]) {
        await expect(TypeUser.findOneBy({ [column]: value } as never), `${column} ${String(value)}`)
          .resolves.toBeNull();
        expect(lastSql()).toContain(`\`${column}\` =`);
      }
      for (const value of [2, -1, "true", "yes", new Date(0), Buffer.from("x")]) {
        const message = await refusedMessage(TypeUser.findOneBy({ [column]: value } as never));
        expect(message, `${column} ${String(value)}`).toContain(`"${column}" is a boolean column`);
      }
    }
  });

  it("accepts only Date or string on date/time columns and refuses number, boolean, bigint and Buffer", async () => {
    const date = new Date("2026-01-01T00:00:00.000Z");
    for (const column of ["dateCtor", "dateValue", "timeValue"] as const) {
      await expect(TypeUser.findOneBy({ [column]: date } as never)).resolves.toBeNull();
      await expect(TypeUser.findOneBy({ [column]: "2026-01-01 12:00:00" } as never)).resolves.toBeNull();
      for (const value of [42, true, 1n, Buffer.from("x")]) {
        const message = await refusedMessage(TypeUser.findOneBy({ [column]: value } as never));
        expect(message).toContain(`"${column}" is a date/time column: pass a Date or a string`);
      }
    }
  });

  it("keeps A9's binary rule and json ownership of values", async () => {
    const bytes = new Uint8Array([1, 2]);
    await expect(TypeUser.findOneBy({ binaryValue: bytes } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("X'0102'");
    await expect(TypeUser.findOneBy({ binaryValue: Buffer.from([1, 2]) } as never)).resolves.toBeNull();
    for (const value of [new Uint16Array([1]), new DataView(new ArrayBuffer(1))]) {
      expect(await refusedMessage(TypeUser.findOneBy({ binaryValue: value } as never))).toContain(
        "`binaryValue` is a column, not a relation: pass the column value, not an object",
      );
    }
    for (const column of ["jsonValue", "jsonNative"] as const) {
      await expect(TypeUser.findOneBy({ [column]: { nested: null, list: [1] } } as never)).resolves.toBeNull();
      expect(lastSql()).toContain(`\`${column}\` =`);
      await expect(TypeUser.findOneBy({ [column]: [1, { a: 2 }] } as never)).resolves.toBeNull();
    }
  });

  it("keeps an unknown driver type on today's scalar behaviour", async () => {
    await expect(TypeUser.findOneBy({ unknownValue: 2026 } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("`unknownValue` = 2026");
    await expect(TypeUser.findOneBy({ unknownValue: "2026" } as never)).resolves.toBeNull();
    await expect(TypeUser.findOneBy({ unknownValue: new Date(0) } as never)).resolves.toBeNull();
    expect(await refusedMessage(TypeUser.findOneBy({ unknownValue: { a: 1 } } as never))).toContain(
      "`unknownValue` is a column, not a relation",
    );
  });

  it("checks a transformer result with the database type rule and passes the original to TypeORM once", async () => {
    await expect(TypeUser.findOneBy({ transformedValue: "1.50" } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("`transformedValue` = 1.5");
    await expect(TypeUser.findOneBy({ transformedValue: 2 } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("`transformedValue` = 2");

    // A non-idempotent transformer: the guard checks once, TypeORM applies it once to the original value
    await expect(TypeUser.findOneBy({ transformedString: "ada" } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("`transformedString` = 'xada'");
    expect(lastSql()).not.toContain("xxada");

    // An operator keeps its original value and is only checked; TypeORM applies to() once
    await expect(TypeUser.findOneBy({ transformedString: Equal("ada") } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("`transformedString` = 'xada'");
    expect(lastSql()).not.toContain("xxada");
    await expect(TypeUser.findOneBy({ transformedString: In(["ada", "bob"]) } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("'xada'");
    expect(lastSql()).toContain("'xbob'");
    expect(lastSql()).not.toContain("xxada");

    expect(await refusedMessage(TypeUser.findOneBy({ transformedValue: new Date(0) } as never))).toContain(
      '"transformedValue" is a numeric column',
    );
    for (const value of [{ a: 1 }, [1, 2], Equal({ a: 1 })]) {
      const message = await refusedMessage(TypeUser.findOneBy({ transformedValue: value } as never));
      expect(message).toContain('transformer for "transformedValue" returned');
      expect(message).toContain("a transformer must return a scalar value on a non-json column");
    }
    expect(await refusedMessage(TypeUser.findOneBy({ toObject: "ada" } as never))).toContain(
      'transformer for "toObject" returned object',
    );
    expect(await refusedMessage(TypeUser.findOneBy({ toNumberOnString: "ada" } as never))).toContain(
      '"toNumberOnString" is a string column: pass String(value), got number',
    );
    expect(await refusedMessage(TypeUser.findOneBy({ toTextOnNumber: 1 } as never))).toContain(
      '"toTextOnNumber" is a numeric column',
    );
  });

  it("checks every operator value, accepted and refused, against the column type", async () => {
    const stringOperators: [FindOperator<unknown>, string, FindOperator<unknown>][] = [
      [Equal("ada"), "= 'ada'", Equal(42)],
      [Not("ada"), "!= 'ada'", Not(42)],
      [In(["ada", "bob"]), "IN ('ada', 'bob')", In([42])],
      [Between("a", "z"), "BETWEEN 'a' AND 'z'", Between(1, 2)],
      [Like("a%"), "LIKE 'a%'", Like(42)],
      [Any(["ada"]), "ANY", Any([42])],
      [And(Equal("ada"), Not("bob")), "`name` = 'ada'", And(Equal(42), Not("bob"))],
      [Or(Equal("ada"), Not("bob")), "`name` = 'ada'", Or(Equal(42), Not("bob"))],
    ];
    for (const [operator, expected, refused] of stringOperators) {
      await expect(TypeUser.findOneBy({ name: operator } as never)).resolves.toBeNull();
      const sql = lastSql();
      expect(sql).toContain("`name`");
      if (expected !== "ANY") expect(sql).toContain(expected);
      const message = await refusedMessage(TypeUser.findOneBy({ name: refused } as never));
      expect(message).toContain('"name" is a string column: pass String(value)');
    }
    const numericOperators: [string, FindOperator<unknown>, FindOperator<unknown>][] = [
      ["Equal", Equal("1.50"), Equal("1e3")],
      ["Not", Not("1.50"), Not("1.50x")],
      ["In", In([1, "2.50"]), In([1, "2e3"])],
      ["Between", Between(1, "2.50"), Between("1", "0x2")],
      ["Like", Like("1.5"), Like("abc")],
      ["Any", Any(["1.50"]), Any(["1e3"])],
      ["And", And(Equal(1), Not("2.50")), And(Equal(1), Not("2e3"))],
      ["Or", Or(Equal(1), Not("2.50")), Or(Equal(1), Not("2e3"))],
    ];
    for (const [name, accepted, refused] of numericOperators) {
      await expect(TypeUser.findOneBy({ intValue: accepted } as never), name).resolves.toBeNull();
      expect(lastSql(), name).toContain("`intValue`");
      const message = await refusedMessage(TypeUser.findOneBy({ intValue: refused } as never));
      expect(message, name).toContain('"intValue" is a numeric column');
    }
  });

  it("counts json and transformer operators toward the node budget without walking json values", async () => {
    await expect(TypeUser.findOneBy({ jsonValue: And(Equal("a"), Not("b")) } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("`jsonValue` = 'a'");
    await expect(TypeUser.findOneBy({ transformedValue: Not(Equal("1.50")) } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("`transformedValue` = 1.5");

    let graph = Equal("1") as FindOperator<unknown>;
    for (let level = 0; level < 24; level += 1) {
      graph = new FindOperator("and", [graph, graph], true, true);
    }
    const jsonMessage = await refusedMessage(TypeUser.findOneBy({ jsonValue: graph } as never));
    expect(jsonMessage).toContain("more than 10000 objects");

    // And / Or are refused on a transformer column, but each visited transformer operator still counts toward the
    // node budget when shared across many branches.
    const transformerAnd = await refusedMessage(
      TypeUser.findOneBy({ transformedValue: And(Equal("1"), Not("2")) } as never),
    );
    expect(transformerAnd).toContain('And() and Or() are not supported on transformer column "transformedValue"');
    const branch = { transformedValue: Equal("1") };
    const sharedBranches = new Array(5001).fill(branch);
    const transformerMessage = await refusedMessage(TypeUser.findOneBy(sharedBranches as never));
    expect(transformerMessage).toContain("more than 10000 objects");
  });

  it("refuses And() and Or() on a transformer column with its own diagnostic, keeping Not() with one operator", async () => {
    for (const operator of [
      And(Equal("a"), Equal("b")),
      Or(Equal("a"), Equal("b")),
      Not(And(Equal("a"), Equal("b"))),
    ]) {
      const message = await refusedMessage(TypeUser.findOneBy({ transformedString: operator } as never));
      expect(message).toContain('And() and Or() are not supported on transformer column "transformedString"');
      expect(message).toContain("combine separate conditions or use Not() with one operator");
    }
    expect(queries).toEqual([]);

    await expect(TypeUser.findOneBy({ transformedString: Not(Equal("ada")) } as never)).resolves.toBeNull();
    const notEqualSql = lastSql();
    expect(notEqualSql).toContain("NOT(");
    expect(notEqualSql).toContain("'xada'");
    expect(notEqualSql).not.toContain("xxada");
    await expect(TypeUser.findOneBy({ transformedString: Not("ada") } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("'xada'");
    expect(lastSql()).not.toContain("xxada");
  });

  it("checks IsNull(), Raw(fn, params) and Raw(sql) on a transformer column", async () => {
    await expect(TypeUser.findOneBy({ strictString: IsNull() } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("`strictString` IS NULL");
    expect(strictToCalls).toBe(0);

    await expect(
      TypeUser.findOneBy({ transformedString: Raw((alias) => `LOWER(${alias}) = :value`, { value: "ada" }) } as never),
    ).resolves.toBeNull();
    expect(lastSql()).toContain("LOWER(`TypeUser`.`transformedString`) = 'ada'");
    expect(prefixToCalls).toBe(0);

    await expect(
      TypeUser.findOneBy({ transformedString: Raw((alias) => `LOWER(${alias}) = 'x'`) } as never),
    ).resolves.toBeNull();
    expect(lastSql()).toContain("LOWER(`TypeUser`.`transformedString`) = 'x'");
    expect(prefixToCalls).toBe(0);

    const rawSqlMessage = await refusedMessage(
      TypeUser.findOneBy({ transformedString: Raw("LOWER(transformedString) = 'ada'") } as never),
    );
    expect(rawSqlMessage).toContain('Raw(sql) is not supported on transformer column "transformedString"');
    expect(rawSqlMessage).toContain("use Raw((alias) => ...) or Raw((alias) => ..., parameters)");
    expect(queries).toHaveLength(3);
  });

  it("handles Not() around IsNull(), Raw() and Not() on a transformer column, keeping the caller's operator unchanged", async () => {
    const notIsNull = Not(IsNull());
    await expect(TypeUser.findOneBy({ transformedString: notIsNull } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("NOT(`TypeUser`.`transformedString` IS NULL)");
    expect(prefixToCalls).toBe(0);
    expect(notIsNull.child?.type).toBe("isNull");

    const rawSql = Raw("1 = 1");
    const notRawSql = Not(rawSql);
    expect(await refusedMessage(TypeUser.findOneBy({ transformedString: notRawSql } as never))).toContain(
      'Raw(sql) is not supported on transformer column "transformedString"',
    );
    expect(notRawSql.child).toBe(rawSql);

    const rawFn = Raw((alias) => `LOWER(${alias}) = 'ada'`);
    const notRawFn = Not(rawFn);
    await expect(TypeUser.findOneBy({ transformedString: notRawFn } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("NOT(LOWER(`TypeUser`.`transformedString`) = 'ada')");
    expect(notRawFn.child).toBe(rawFn);

    const rawWithParams = Raw((alias) => `LOWER(${alias}) = :value`, { value: "ada" });
    const notRawWithParams = Not(rawWithParams);
    await expect(TypeUser.findOneBy({ transformedString: notRawWithParams } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("NOT(LOWER(`TypeUser`.`transformedString`) = 'ada')");
    expect(notRawWithParams.child).toBe(rawWithParams);

    const doubled = Not(Not(Equal("ada")));
    prefixToCalls = 0;
    await expect(TypeUser.findOneBy({ transformedString: doubled } as never)).resolves.toBeNull();
    const firstSql = lastSql();
    expect(firstSql).toContain("NOT(NOT(");
    expect(firstSql).toContain("'xada'");
    expect(firstSql).not.toContain("xxada");
    expect(prefixToCalls).toBe(2);
    expect(doubled.value).toBe("ada");
    await expect(TypeUser.findOneBy({ transformedString: doubled } as never)).resolves.toBeNull();
    expect(lastSql()).toBe(firstSql);
    expect(prefixToCalls).toBe(4);
    expect(doubled.value).toBe("ada");
  });

  it("applies transformer operator rules to a json column with a transformer without type-checking its values", async () => {
    for (const operator of [
      And(Equal("a"), Equal("b")),
      Or(Equal("a"), Equal("b")),
      Not(And(Equal("a"), Equal("b"))),
      Not(Or(Equal("a"), Equal("b"))),
    ]) {
      const message = await refusedMessage(TypeUser.findOneBy({ jsonTransformed: operator } as never));
      expect(message).toContain('And() and Or() are not supported on transformer column "jsonTransformed"');
    }
    for (const operator of [Raw("1 = 1"), Not(Raw("1 = 1"))]) {
      const message = await refusedMessage(TypeUser.findOneBy({ jsonTransformed: operator } as never));
      expect(message).toContain('Raw(sql) is not supported on transformer column "jsonTransformed"');
    }
    expect(queries).toEqual([]);

    prefixToCalls = 0;
    await expect(TypeUser.findOneBy({ jsonTransformed: IsNull() } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("`TypeUser`.`jsonTransformed` IS NULL");
    expect(prefixToCalls).toBe(0);
    await expect(TypeUser.findOneBy({ jsonTransformed: Not(IsNull()) } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("NOT(`TypeUser`.`jsonTransformed` IS NULL)");
    expect(prefixToCalls).toBe(0);

    const equal = Equal("ada");
    prefixToCalls = 0;
    await expect(TypeUser.findOneBy({ jsonTransformed: equal } as never)).resolves.toBeNull();
    const equalSql = lastSql();
    expect(equalSql).toContain("`jsonTransformed` = 'xada'");
    expect(equalSql).not.toContain("xxada");
    expect(prefixToCalls).toBe(1);
    expect(equal.value).toBe("ada");
    await expect(TypeUser.findOneBy({ jsonTransformed: equal } as never)).resolves.toBeNull();
    expect(lastSql()).toBe(equalSql);
    expect(prefixToCalls).toBe(2);
    expect(equal.value).toBe("ada");

    const inOperator = In(["ada", "bob"]);
    prefixToCalls = 0;
    await expect(TypeUser.findOneBy({ jsonTransformed: inOperator } as never)).resolves.toBeNull();
    const inSql = lastSql();
    expect(inSql).toContain("'xada'");
    expect(inSql).toContain("'xbob'");
    expect(inSql).not.toContain("xxada");
    expect(prefixToCalls).toBe(2);
    expect(inOperator.value).toEqual(["ada", "bob"]);
    await expect(TypeUser.findOneBy({ jsonTransformed: inOperator } as never)).resolves.toBeNull();
    expect(lastSql()).toBe(inSql);
    expect(prefixToCalls).toBe(4);
    expect(inOperator.value).toEqual(["ada", "bob"]);

    const doubled = Not(Not(Equal("ada")));
    prefixToCalls = 0;
    await expect(TypeUser.findOneBy({ jsonTransformed: doubled } as never)).resolves.toBeNull();
    const doubledSql = lastSql();
    expect(doubledSql).toContain("NOT(NOT(");
    expect(doubledSql).toContain("'xada'");
    expect(doubledSql).not.toContain("xxada");
    expect(prefixToCalls).toBe(1);
    expect(doubled.value).toBe("ada");

    prefixToCalls = 0;
    await expect(TypeUser.findOneBy({ jsonTransformed: Equal({ nested: null, list: [1] }) } as never))
      .resolves.toBeNull();
    expect(queries.length).toBeGreaterThan(0);
  });

  it("marks column value type refusals with COLUMN_VALUE_TYPE and only that rule carries the code", async () => {
    const codeOf = async (run: () => Promise<unknown>): Promise<unknown> => {
      try {
        await run();
      } catch (error) {
        return (error as { code?: unknown }).code;
      }
      throw new Error("the call was accepted");
    };
    const columnRefusals: Array<() => Promise<unknown>> = [
      () => TypeUser.findOneBy({ name: 42 } as never),
      () => TypeUser.findOneBy({ name: In([42]) } as never),
      () => TypeUser.findOneBy({ intValue: "abc" } as never),
      () => TypeUser.findOneBy({ boolValue: "yes" } as never),
      () => TypeUser.findOneBy({ dateValue: 42 } as never),
      () => TypeUser.findOneBy({ toObject: "ada" } as never),
      () => TypeUser.findOneBy({ brokenArray: Any(["a"]) } as never),
      () => TransformedOwner.findOneBy({ target: Equal(42) } as never),
    ];
    for (const run of columnRefusals) {
      expect(await codeOf(run)).toBe("COLUMN_VALUE_TYPE");
    }

    let deep: Record<string, unknown> = { id: 1 };
    for (let level = 0; level < 9; level += 1) deep = { parent: deep };
    const nonColumnRules: Array<() => Promise<unknown>> = [
      () => TypeUser.findOneBy({} as never),
      () => TypeUser.findOneBy(deep as never),
      () => TypeUser.findOneBy({ transformedString: And(Equal("a"), Equal("b")) } as never),
      () => TypeUser.findOneBy({ transformedString: Raw("1 = 1") } as never),
    ];
    for (const run of nonColumnRules) {
      expect(await codeOf(run)).toBeUndefined();
    }
    // A plain non-scalar column value is the shape rule, not the column type rule
    expect(await codeOf(() => TypeUser.findOneBy({ name: { a: 1 } } as never))).toBeUndefined();
    // A transformer result of the wrong type is still the column type rule
    expect(await codeOf(() => TypeUser.findOneBy({ toNumberOnString: "ada" } as never))).toBe("COLUMN_VALUE_TYPE");
  });

  it("tables every operator on a plain, transformer and transformed-json column against TypeORM SQL", async () => {
    const columns = ["name", "transformedString", "jsonTransformed"] as const;
    const baseOperators: [string, () => FindOperator<unknown>][] = [
      ["Equal", () => Equal("ada")],
      ["Not", () => Not("ada")],
      ["In", () => In(["ada", "bob"])],
      ["Between", () => Between("a", "z")],
      ["LessThan", () => LessThan("z")],
      ["Like", () => Like("a%")],
      ["ILike", () => ILike("a%")],
      ["IsNull", () => IsNull()],
      ["Raw(sql)", () => Raw("1 = 1")],
      ["Raw(fn)", () => Raw((alias) => `LOWER(${alias}) = 'ada'`)],
      ["Raw(fn, params)", () => Raw((alias) => `LOWER(${alias}) = :value`, { value: "ada" })],
      ["And", () => And(Equal("ada"), Not("bob"))],
      ["Or", () => Or(Equal("ada"), Not("bob"))],
      ["Any", () => Any(["ada", "bob"])],
    ];
    const transformerRefused = new Set(["And", "Or", "Raw(sql)"]);
    const rawRepository = dataSource.getRepository(TypeUser);
    let cellCount = 0;

    for (const column of columns) {
      for (const [name, build] of baseOperators) {
        for (const wrapped of [false, true]) {
          const label = `${column} ${wrapped ? `Not(${name})` : name}`;
          const operator = (): FindOperator<unknown> => {
            const inner = build();
            return wrapped ? Not(inner as never) : inner;
          };
          if (column !== "name" && transformerRefused.has(name)) {
            const before = queries.length;
            const message = await refusedMessage(TypeUser.findOneBy({ [column]: operator() } as never));
            expect(message, label).toContain(
              name === "Raw(sql)"
                ? `Raw(sql) is not supported on transformer column "${column}"`
                : `And() and Or() are not supported on transformer column "${column}"`,
            );
            expect(queries, label).toHaveLength(before);
            cellCount += 1;
            continue;
          }

          const baseline = rawRepository.createQueryBuilder(TypeUser.name)
            .setFindOptions({ where: { [column]: operator() } as never, take: 1 });
          const [baseSql, baseParameters] = baseline.getQueryAndParameters();
          const expectedSql = format(baseSql, baseParameters, false, "Z");
          const before = queries.length;
          await expect(TypeUser.findOneBy({ [column]: operator() } as never), label).resolves.toBeNull();
          expect(queries, label).toHaveLength(before + 1);
          expect(lastSql(), label).toBe(expectedSql);
          cellCount += 1;
        }
      }
    }
    expect(cellCount).toBe(columns.length * baseOperators.length * 2);
  });

  it("passes TypeORM a copy of an operator on a transformer column so one operator works for two queries", async () => {
    const equal = Equal("ada");
    await expect(TypeUser.findOneBy({ transformedString: equal } as never)).resolves.toBeNull();
    const firstSql = lastSql();
    await expect(TypeUser.findOneBy({ transformedString: equal } as never)).resolves.toBeNull();
    const secondSql = lastSql();
    for (const sql of [firstSql, secondSql]) {
      expect(sql).toContain("'xada'");
      expect(sql).not.toContain("xxada");
    }
    expect(equal.value).toBe("ada");

    const negated = Not(Equal("ada"));
    await expect(TypeUser.findOneBy({ transformedString: negated } as never)).resolves.toBeNull();
    const firstNegated = lastSql();
    await expect(TypeUser.findOneBy({ transformedString: negated } as never)).resolves.toBeNull();
    const secondNegated = lastSql();
    for (const sql of [firstNegated, secondNegated]) {
      expect(sql).toContain("'xada'");
      expect(sql).not.toContain("xxada");
    }
    expect(negated.child?.value).toBe("ada");
  });

  it("applies an array transformer once to the whole array for Any and the array operators", async () => {
    const operators = [
      ["Any", (values: unknown[]) => Any(values)],
      ["ArrayContains", (values: unknown[]) => ArrayContains(values)],
      ["ArrayContainedBy", (values: unknown[]) => ArrayContainedBy(values)],
      ["ArrayOverlap", (values: unknown[]) => ArrayOverlap(values)],
    ] as const;
    for (const [name, build] of operators) {
      arrayToCalls = 0;
      await expect(
        TypeUser.findOneBy({ arrayTransform: build(["a", "b"]) } as never),
        name,
      ).resolves.toBeNull();
      const sql = lastSql();
      expect(sql, name).toContain("'xa'");
      expect(sql, name).toContain("'xb'");
      expect(arrayToCalls, name).toBe(2);
    }

    arrayToCalls = 0;
    const message = await refusedMessage(TypeUser.findOneBy({ arrayTransform: Any(["a", 42]) } as never));
    expect(message).toContain('"arrayTransform" is a string column: pass String(value), got number');
    expect(arrayToCalls).toBe(1);

    const broken = await refusedMessage(TypeUser.findOneBy({ brokenArray: Any(["a"]) } as never));
    expect(broken).toContain('transformer for "brokenArray" returned string: an array operator needs an array result');
  });

  it("applies a referenced column transformer once to scalar, entity and key object relation operator values", async () => {
    await expect(TransformedOwner.findOneBy({ target: Equal("7") } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("`targetId` = 'item-7'");
    expect(itemToCalls).toBe(1);

    itemToCalls = 0;
    const entity = Object.assign(new TransformedTarget(), { id: "7" });
    await expect(TransformedOwner.findOneBy({ target: Equal(entity) } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("`targetId` = 'item-7'");
    expect(itemToCalls).toBe(1);

    itemToCalls = 0;
    await expect(TransformedOwner.findOneBy({ target: Equal({ id: "7" }) } as never)).resolves.toBeNull();
    expect(lastSql()).toContain("`targetId` = 'item-7'");
    expect(itemToCalls).toBe(1);

    itemToCalls = 0;
    await expect(TransformedOwner.findOneBy({ target: In(["7", "8"]) } as never)).resolves.toBeNull();
    const inSql = lastSql();
    expect(inSql).toContain("'item-7'");
    expect(inSql).toContain("'item-8'");
    expect(itemToCalls).toBe(2);
  });

  it("refuses an operator inside a relation array and points to the relation key itself", async () => {
    const message = await refusedMessage(TypeUser.findOneBy({ parent: [Equal(1)] } as never));
    expect(message).toContain('a FindOperator inside the relation array "parent" is not allowed');
    expect(message).toContain('put the operator on "parent" itself, for example `{ parent: In([...]) }`');
    await expect(TypeUser.findOneBy({ parent: [{ id: 1 }] } as never)).resolves.toBeNull();
  });

  it("binds a scalar on a shadowed relation property as a column and refuses an object or entity", async () => {
    await expect(ShadowThing.findOneBy({ owner: "ada" } as never)).resolves.toBeNull();
    const sql = lastSql();
    expect(sql).toContain("`ownerKey` = 'ada'");

    const entity = Object.assign(new ShadowAccount(), { id: 1, owner: "ada" });
    expect(await refusedMessage(ShadowThing.findOneBy({ owner: entity } as never))).toContain(
      "`owner` is a column, not a relation: pass the key value, not an entity",
    );
    expect(await refusedMessage(ShadowThing.findOneBy({ owner: { owner: "ada" } } as never))).toContain(
      "`owner` is a column, not a relation: pass the column value, not an object",
    );
    expect(await refusedMessage(ShadowThing.findOneBy({ owner: 42 } as never))).toContain(
      '"owner" is a string column: pass String(value), got number',
    );
  });

  it("caps nested relation levels at 8 in findOneBy", async () => {
    const chain = (relations: number): Record<string, unknown> => {
      let where: Record<string, unknown> = { id: 1 };
      for (let depth = 0; depth < relations; depth += 1) where = { parent: where };
      return where;
    };
    await expect(TypeUser.findOneBy(chain(8) as never)).resolves.toBeNull();
    expect(lastSql()).toContain("`id` = 1");
    expect(await refusedMessage(TypeUser.findOneBy(chain(9) as never))).toContain(
      "cannot rewrite a where nested deeper than 8 relation levels",
    );
  });
});
