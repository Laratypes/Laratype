// A10 #464: every inherited finder runs the where guard, including the options form and the aggregates, and an omitted
// where keeps TypeORM's meaning. Real TypeORM metadata and query builders build the SQL without opening a connection.
import "reflect-metadata";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DataSource, EntitySchema, type SelectQueryBuilder } from "typeorm";
import { format } from "mysql2";
import Model from "../src/eloquent/Model";
import ModelNotFoundException from "../src/exceptions/ModelNotFoundException";

class FinderUser extends Model {
  declare id: number;
  declare name: string;
  declare age: number;
  declare isActive: boolean;
  declare createdAt: Date;
}

class BigKey extends Model {
  declare id: number;
  declare snowflake: string;
  static override readonly routeKeyName = "snowflake";
}

class OverrideKey extends Model {
  declare id: number;
  declare slug: string;
  static override get primaryKey(): string {
    return "slug";
  }
}

const throwingKeyTransformer = {
  to: (value: unknown) => {
    if (value === 1) throw new Error("transformer.to throws on this key");
    return value;
  },
  from: (value: unknown) => value,
};

class ThrowingKey extends Model {
  declare id: number;
}

const userSchema = new EntitySchema({
  name: "FinderUser",
  tableName: "finder_user",
  target: FinderUser,
  columns: {
    id: { type: Number, primary: true },
    name: { type: String },
    age: { type: Number },
    isActive: { type: Boolean },
    createdAt: { type: Date },
  },
});

const bigKeySchema = new EntitySchema({
  name: "BigKey",
  tableName: "big_key",
  target: BigKey,
  columns: {
    id: { type: Number, primary: true },
    snowflake: { type: "bigint" },
  },
});

const overrideKeySchema = new EntitySchema({
  name: "OverrideKey",
  tableName: "override_key",
  target: OverrideKey,
  columns: {
    id: { type: Number, primary: true },
    slug: { type: String },
  },
});

const throwingKeySchema = new EntitySchema({
  name: "ThrowingKey",
  tableName: "throwing_key",
  target: ThrowingKey,
  columns: {
    id: { type: Number, primary: true, transformer: throwingKeyTransformer },
  },
});

const queries: SelectQueryBuilder<unknown>[] = [];
const calls: Array<{ method: string; args: unknown[] }> = [];
let dataSource: DataSource;

const lastSql = (): string => {
  const query = queries.at(-1);
  expect(query).toBeDefined();
  const [sql, parameters] = query!.getQueryAndParameters();
  return format(sql, parameters, false, "Z");
};

const refusalMessage = async (run: () => Promise<unknown>): Promise<string> => {
  try {
    await run();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("the call was accepted");
};

beforeAll(async () => {
  dataSource = new DataSource({
    type: "mysql",
    host: "localhost",
    username: "bench",
    database: "bench",
    entities: [userSchema, bigKeySchema, overrideKeySchema, throwingKeySchema],
    synchronize: false,
  });
  await (dataSource as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas();
  const repository = dataSource.getRepository<FinderUser>(FinderUser.name);
  const queryFor = (where: unknown): SelectQueryBuilder<unknown> => {
    const options = where === undefined ? {} : { where };
    return repository.createQueryBuilder(FinderUser.name).setFindOptions(options as never);
  };
  const queryForOptions = (options: unknown): SelectQueryBuilder<unknown> => {
    const value = options === null || typeof options !== "object" ? {} : options;
    return repository.createQueryBuilder(FinderUser.name).setFindOptions(value as never);
  };
  const stub = {
    metadata: repository.metadata,
    manager: repository.manager,
    createQueryBuilder: (...args: unknown[]) => (repository.createQueryBuilder as (...a: unknown[]) => unknown)(...args),
    findOneBy: async (where: unknown) => {
      calls.push({ method: "findOneBy", args: [where] });
      queries.push(queryFor(where));
      return null;
    },
    findBy: async (where: unknown) => {
      calls.push({ method: "findBy", args: [where] });
      queries.push(queryFor(where));
      return [];
    },
    findOneByOrFail: async (where: unknown) => {
      calls.push({ method: "findOneByOrFail", args: [where] });
      queries.push(queryFor(where));
      return {};
    },
    existsBy: async (where: unknown) => {
      calls.push({ method: "existsBy", args: [where] });
      queries.push(queryFor(where));
      return true;
    },
    countBy: async (where: unknown) => {
      calls.push({ method: "countBy", args: [where] });
      queries.push(queryFor(where));
      return 1;
    },
    findAndCountBy: async (where: unknown) => {
      calls.push({ method: "findAndCountBy", args: [where] });
      queries.push(queryFor(where));
      return [[], 0];
    },
    find: async (options?: unknown) => {
      calls.push({ method: "find", args: [options] });
      queries.push(queryForOptions(options));
      return [];
    },
    findOne: async (options?: unknown) => {
      calls.push({ method: "findOne", args: [options] });
      const value = options === null || typeof options !== "object" ? {} : options;
      queries.push(
        repository.createQueryBuilder(FinderUser.name).setFindOptions({ ...(value as object), take: 1 } as never),
      );
      return null;
    },
    findOneOrFail: async (options?: unknown) => {
      calls.push({ method: "findOneOrFail", args: [options] });
      queries.push(queryForOptions(options));
      return {};
    },
    findAndCount: async (options?: unknown) => {
      calls.push({ method: "findAndCount", args: [options] });
      queries.push(queryForOptions(options));
      return [[], 0];
    },
    exists: async (options?: unknown) => {
      calls.push({ method: "exists", args: [options] });
      queries.push(queryForOptions(options));
      return true;
    },
    count: async (options?: unknown) => {
      calls.push({ method: "count", args: [options] });
      queries.push(queryForOptions(options));
      return 0;
    },
    sum: async (columnName: unknown, where: unknown) => {
      calls.push({ method: "sum", args: [columnName, where] });
      queries.push(queryFor(where));
      return 1;
    },
    average: async (columnName: unknown, where: unknown) => {
      calls.push({ method: "average", args: [columnName, where] });
      queries.push(queryFor(where));
      return 1;
    },
    minimum: async (columnName: unknown, where: unknown) => {
      calls.push({ method: "minimum", args: [columnName, where] });
      queries.push(queryFor(where));
      return 1;
    },
    maximum: async (columnName: unknown, where: unknown) => {
      calls.push({ method: "maximum", args: [columnName, where] });
      queries.push(queryFor(where));
      return 1;
    },
  };
  (FinderUser as unknown as { getRepository: () => unknown }).getRepository = () => stub;
  const bigRepository = dataSource.getRepository<BigKey>(BigKey.name);
  const bigStub = {
    metadata: bigRepository.metadata,
    manager: bigRepository.manager,
    findOne: async (options?: unknown) => {
      calls.push({ method: "BigKey.findOne", args: [options] });
      queries.push(bigRepository.createQueryBuilder(BigKey.name).setFindOptions(options as never));
      return null;
    },
    findOneBy: async (where: unknown) => {
      calls.push({ method: "BigKey.findOneBy", args: [where] });
      queries.push(bigRepository.createQueryBuilder(BigKey.name).setFindOptions({ where } as never));
      return null;
    },
  };
  (BigKey as unknown as { getRepository: () => unknown }).getRepository = () => bigStub;

  const overrideRepository = dataSource.getRepository<OverrideKey>(OverrideKey.name);
  const overrideStub = {
    metadata: overrideRepository.metadata,
    manager: overrideRepository.manager,
    findOne: async (options?: { where?: Record<string, unknown> }) => {
      calls.push({ method: "OverrideKey.findOne", args: [options] });
      queries.push(overrideRepository.createQueryBuilder(OverrideKey.name).setFindOptions({ ...options, take: 1 } as never));
      return options?.where?.slug === "ada" ? Object.assign(new OverrideKey(), { id: 1, slug: "ada" }) : null;
    },
  };
  (OverrideKey as unknown as { getRepository: () => unknown }).getRepository = () => overrideStub;

  const throwingRepository = dataSource.getRepository<ThrowingKey>(ThrowingKey.name);
  const throwingStub = {
    metadata: throwingRepository.metadata,
    manager: throwingRepository.manager,
    findOne: async (options?: unknown) => {
      calls.push({ method: "ThrowingKey.findOne", args: [options] });
      queries.push(
        throwingRepository.createQueryBuilder(ThrowingKey.name).setFindOptions({ ...(options as object), take: 1 } as never),
      );
      return null;
    },
  };
  (ThrowingKey as unknown as { getRepository: () => unknown }).getRepository = () => throwingStub;
});

beforeEach(() => {
  queries.length = 0;
  calls.length = 0;
});

afterAll(async () => {
  if (dataSource?.isInitialized) await dataSource.destroy();
});

/** One finder accepts a typed where and refuses the same key with a wrong scalar type before the repository. */
const expectGuarded = async (run: (where: unknown) => Promise<unknown>): Promise<void> => {
  await expect(run({ name: "ada" })).resolves.toBeDefined();
  expect(lastSql()).toContain("`name` = 'ada'");
  queries.length = 0;
  calls.length = 0;
  const message = await refusalMessage(() => run({ name: 42 }));
  expect(message).toContain('"name" is a string column: pass String(value), got number');
  expect(queries).toEqual([]);
  expect(calls).toEqual([]);
};

describe("Model finders run the where guard over real SQL (A10)", () => {
  it("guards findBy()", async () => {
    await expectGuarded((where) => FinderUser.findBy(where as never));
  });

  it("guards findOneByOrFail()", async () => {
    await expectGuarded((where) => FinderUser.findOneByOrFail(where as never));
  });

  it("guards existsBy()", async () => {
    await expectGuarded((where) => FinderUser.existsBy(where as never));
  });

  it("guards countBy()", async () => {
    await expectGuarded((where) => FinderUser.countBy(where as never));
  });

  it("guards findAndCountBy()", async () => {
    await expectGuarded((where) => FinderUser.findAndCountBy(where as never));
  });

  it("guards sum()", async () => {
    await expectGuarded((where) => FinderUser.sum("age", where as never));
  });

  it("guards average()", async () => {
    await expectGuarded((where) => FinderUser.average("age", where as never));
  });

  it("guards minimum()", async () => {
    await expectGuarded((where) => FinderUser.minimum("age", where as never));
  });

  it("guards maximum()", async () => {
    await expectGuarded((where) => FinderUser.maximum("age", where as never));
  });

  it("guards find({ where }) and leaves a missing where as all rows", async () => {
    await expectGuarded((where) => FinderUser.find({ where } as never));
    queries.length = 0;
    await expect(FinderUser.find()).resolves.toEqual([]);
    expect(lastSql()).not.toContain("WHERE");
    await expect(FinderUser.find({})).resolves.toEqual([]);
    expect(lastSql()).not.toContain("WHERE");
  });

  it("guards findOne({ where })", async () => {
    await expectGuarded((where) => FinderUser.findOne({ where } as never));
  });

  it("guards findOneOrFail({ where })", async () => {
    await expectGuarded((where) => FinderUser.findOneOrFail({ where } as never));
  });

  it("guards findAndCount({ where }) and leaves a missing where as all rows", async () => {
    await expectGuarded((where) => FinderUser.findAndCount({ where } as never));
    queries.length = 0;
    await expect(FinderUser.findAndCount()).resolves.toEqual([[], 0]);
    expect(lastSql()).not.toContain("WHERE");
    await expect(FinderUser.findAndCount({})).resolves.toEqual([[], 0]);
    expect(lastSql()).not.toContain("WHERE");
  });

  it("guards exists({ where }) and leaves a missing where as all rows", async () => {
    await expectGuarded((where) => FinderUser.exists({ where } as never));
    queries.length = 0;
    await expect(FinderUser.exists()).resolves.toBe(true);
    expect(lastSql()).not.toContain("WHERE");
    await expect(FinderUser.exists({})).resolves.toBe(true);
    expect(lastSql()).not.toContain("WHERE");
  });

  it("guards count({ where }) and leaves a missing where as all rows", async () => {
    await expectGuarded((where) => FinderUser.count({ where } as never));
    queries.length = 0;
    await expect(FinderUser.count()).resolves.toBe(0);
    expect(lastSql()).not.toContain("WHERE");
    await expect(FinderUser.count({})).resolves.toBe(0);
    expect(lastSql()).not.toContain("WHERE");
  });

  it("guards find(id) through the same findOne where guard, and a key that does not fit is a miss", async () => {
    await expect(FinderUser.find(1)).resolves.toBeNull();
    expect(lastSql()).toContain("`id` = 1");
    // A plain decimal string is kept as a string parameter for TypeORM; the database compares it numerically
    await expect(FinderUser.find("1")).resolves.toBeNull();
    expect(lastSql()).toContain("`id` = '1'");
    await expect(FinderUser.find(1n)).resolves.toBeNull();
    expect(lastSql()).toContain("`id` = 1");
    queries.length = 0;
    calls.length = 0;
    for (const id of ["ada", "1e3"]) {
      await expect(FinderUser.find(id)).resolves.toBeNull();
    }
    expect(queries).toEqual([]);
    expect(calls).toEqual([]);

    const failure = await FinderUser.findOrFail("ada").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ModelNotFoundException);
    expect((failure as ModelNotFoundException).message).toBe("No query results for model [FinderUser] ada");
    expect(queries).toEqual([]);
    expect(calls).toEqual([]);
    // An explicit where keeps the refusal
    expect(await refusalMessage(() => FinderUser.findOne({ where: { id: "ada" } } as never))).toContain(
      '"id" is a numeric column',
    );
    expect(await refusalMessage(() => FinderUser.findOneBy({ id: "ada" } as never))).toContain(
      '"id" is a numeric column',
    );
    expect(queries).toEqual([]);
  });

  it("checks the column this.primaryKey names when a model overrides primaryKey", async () => {
    await expect(OverrideKey.find("ada")).resolves.toMatchObject({ id: 1, slug: "ada" });
    expect(lastSql()).toContain("`slug` = 'ada'");
    queries.length = 0;
    calls.length = 0;
    // The int primary column would take 1, but the overridden string slug column refuses it as a miss before any query
    await expect(OverrideKey.find(1)).resolves.toBeNull();
    expect(queries).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("treats a throwing transformer.to in find(id) as a miss and still rejects a query error", async () => {
    await expect(ThrowingKey.find(1)).resolves.toBeNull();
    expect(queries).toEqual([]);
    expect(calls).toEqual([]);
    const failure = await ThrowingKey.findOrFail(1).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ModelNotFoundException);
    expect(queries).toEqual([]);
    expect(calls).toEqual([]);

    const repository = (ThrowingKey as unknown as { getRepository: () => { findOne: unknown } }).getRepository();
    const original = repository.findOne;
    repository.findOne = async () => {
      throw new Error("database is down");
    };
    try {
      await expect(ThrowingKey.find(2)).rejects.toThrow("database is down");
    } finally {
      repository.findOne = original;
    }
  });

  it("resolves a bigint route key that does not fit as a miss, keeping a plain decimal string", async () => {
    await expect(BigKey.findByRouteKey("abc")).resolves.toBeNull();
    await expect(BigKey.findByRouteKey("1e3")).resolves.toBeNull();
    expect(queries).toEqual([]);
    expect(calls).toEqual([]);

    await expect(BigKey.findByRouteKey("123456789012345")).resolves.toBeNull();
    expect(lastSql()).toContain("`snowflake` = '123456789012345'");
    expect(calls).toHaveLength(1);
  });

  it("lets a real repository error surface for find(id) and findByRouteKey", async () => {
    const userRepository = (FinderUser as unknown as { getRepository: () => { findOne: unknown } }).getRepository();
    const bigRepository = (BigKey as unknown as { getRepository: () => { findOne: unknown } }).getRepository();
    const userFindOne = userRepository.findOne;
    const bigFindOne = bigRepository.findOne;
    userRepository.findOne = async () => {
      throw new Error("database is down");
    };
    bigRepository.findOne = async () => {
      throw new Error("database is down");
    };
    try {
      await expect(FinderUser.find(1)).rejects.toThrow("database is down");
      await expect(BigKey.findByRouteKey("123")).rejects.toThrow("database is down");
    } finally {
      userRepository.findOne = userFindOne;
      bigRepository.findOne = bigFindOne;
    }
  });

  it("refuses undefined, null, {} and [] for every ...By form and options where, and keeps an omitted where", async () => {
    const empty = "takes at least one condition: an empty where matches any row";
    const methods = ["findBy", "findOneByOrFail", "existsBy", "countBy", "findAndCountBy"] as const;
    const target = FinderUser as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    for (const method of methods) {
      await expect(target[method]!()).resolves.toBeDefined();
      expect(lastSql(), `${method} omitted`).not.toContain("WHERE");
      for (const where of [undefined, null, {}, []]) {
        const message = await refusalMessage(() => target[method]!(where));
        expect(message, `${method} ${String(where)}`).toContain(empty);
      }
    }
    const options = [
      ["find", (where: unknown) => FinderUser.find({ where } as never)],
      ["findOne", (where: unknown) => FinderUser.findOne({ where } as never)],
      ["findOneOrFail", (where: unknown) => FinderUser.findOneOrFail({ where } as never)],
      ["findAndCount", (where: unknown) => FinderUser.findAndCount({ where } as never)],
      ["exists", (where: unknown) => FinderUser.exists({ where } as never)],
      ["count", (where: unknown) => FinderUser.count({ where } as never)],
    ] as const;
    for (const [name, run] of options) {
      for (const where of [undefined, null, {}, []]) {
        const message = await refusalMessage(() => run(where));
        expect(message, `${name} ${String(where)}`).toContain(empty);
      }
    }
  });

  it("keeps an omitted aggregate where as all rows and refuses a given undefined, null, {} or []", async () => {
    const empty = "takes at least one condition: an empty where matches any row";
    const methods = ["sum", "average", "minimum", "maximum"] as const;
    const target = FinderUser as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    for (const method of methods) {
      await expect(target[method]!("age")).resolves.toBe(1);
      expect(lastSql(), `${method} omitted`).not.toContain("WHERE");
      for (const where of [undefined, null, {}, []]) {
        const message = await refusalMessage(() => target[method]!("age", where));
        expect(message, `${method} ${String(where)}`).toContain(empty);
      }
    }
  });

  it("rejects instead of throwing synchronously for every guarded finder and aggregate", async () => {
    const cases: [string, () => Promise<unknown>][] = [
      ["findOneBy", () => FinderUser.findOneBy({} as never)],
      ["findBy", () => FinderUser.findBy({} as never)],
      ["findOneByOrFail", () => FinderUser.findOneByOrFail({} as never)],
      ["existsBy", () => FinderUser.existsBy({} as never)],
      ["countBy", () => FinderUser.countBy({} as never)],
      ["findAndCountBy", () => FinderUser.findAndCountBy({} as never)],
      ["find", () => FinderUser.find({ where: {} } as never)],
      ["exists", () => FinderUser.exists({ where: {} } as never)],
      ["count", () => FinderUser.count({ where: {} } as never)],
      ["findOne", () => FinderUser.findOne({ where: {} } as never)],
      ["findOneOrFail", () => FinderUser.findOneOrFail({ where: {} } as never)],
      ["findAndCount", () => FinderUser.findAndCount({ where: {} } as never)],
      ["sum", () => FinderUser.sum("age", {} as never)],
      ["average", () => FinderUser.average("age", {} as never)],
      ["minimum", () => FinderUser.minimum("age", {} as never)],
      ["maximum", () => FinderUser.maximum("age", {} as never)],
    ];
    for (const [name, run] of cases) {
      let pending!: Promise<unknown>;
      expect(() => {
        pending = run();
      }, name).not.toThrow();
      const caught = await pending.catch((error: unknown) => error);
      expect(caught, name).toBeInstanceOf(Error);
      expect((caught as Error).message, name).toContain("takes at least one condition");
    }
    expect(queries).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("refuses edge inputs through the shared rewrite on the inherited finders", async () => {
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, { length: 1e9 }]) {
      const message = await refusalMessage(() => FinderUser.findBy({ age: value } as never));
      expect(message).toContain("`age` is a column, not a relation: pass the column value, not an object");
    }
    const hidden = { name: "ada" };
    Object.defineProperty(hidden, "password", { value: "secret", enumerable: false });
    expect(await refusalMessage(() => FinderUser.countBy(hidden as never))).toContain(
      "cannot look a user up by password",
    );
    const protoKey = JSON.parse('{"name":"ada","__proto__":{"x":1}}') as Record<string, unknown>;
    expect(await refusalMessage(() => FinderUser.findBy(protoKey as never))).toBeTruthy();
    const long = "x".repeat(4096) + "\uD800\u0000";
    queries.length = 0;
    await expect(FinderUser.findBy({ name: long })).resolves.toEqual([]);
    expect(queries).toHaveLength(1);
    expect(lastSql()).toContain("`name` =");
  });
});
