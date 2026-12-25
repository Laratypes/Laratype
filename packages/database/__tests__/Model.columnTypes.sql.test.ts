// A10 #464: every column type family, operator, transformer and json/transformer operator budget tested against the SQL
// TypeORM builds (docs/v1/database.md › Model). A mysql DataSource builds the metadata and statement without a connection.
import "reflect-metadata";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  And,
  Any,
  Between,
  DataSource,
  EntitySchema,
  Equal,
  FindOperator,
  In,
  Like,
  Not,
  Or,
  type SelectQueryBuilder,
} from "typeorm";
import { format } from "mysql2";
import Model from "../src/eloquent/Model";

const toNumberFromDecimal = {
  to: (value: unknown) => (typeof value === "string" ? Number(value) : value),
  from: (value: unknown) => (value === null || value === undefined ? value : String(value)),
};

const prefixTransformer = {
  to: (value: unknown) => (typeof value === "string" ? `x${value}` : value),
  from: (value: unknown) => value,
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
  declare unknownValue: number;
  declare transformedValue: number;
  declare transformedString: string;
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
    unknownValue: { type: "year" },
    transformedValue: { type: "decimal", precision: 10, scale: 2, transformer: toNumberFromDecimal },
    transformedString: { type: String, transformer: prefixTransformer },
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
    entities: [userSchema, shadowAccountSchema, shadowThingSchema],
    synchronize: false,
  });
  await (dataSource as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas();
  attach(TypeUser);
  attach(ShadowAccount);
  attach(ShadowThing);
});

beforeEach(() => {
  queries.length = 0;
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
    const transformerMessage = await refusedMessage(TypeUser.findOneBy({ transformedValue: graph } as never));
    expect(transformerMessage).toContain("more than 10000 objects");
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
