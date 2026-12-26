// The column the default route key reads (docs/v1/database.md › Model): the primary key, resolved as the id lookups
// resolve it, over real TypeORM metadata
import "reflect-metadata";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Column, DataSource, Entity, EntityPropertyNotFoundError, PrimaryColumn } from "typeorm";
import Model from "../src/eloquent/Model";
import ModelError from "../src/exceptions/ModelError";

class Key {
  @PrimaryColumn({ type: Number }) id!: number;
}

@Entity("embedded_only")
class EmbeddedOnly extends Model {
  @Column(() => Key) tenant!: Key;
}

@Entity("beside_id")
class BesideId extends Model {
  @Column({ type: Number }) id!: number;
  @Column(() => Key) tenant!: Key;
}

@Entity("composite")
class Composite extends Model {
  @PrimaryColumn({ type: Number }) id!: number;
  @PrimaryColumn({ type: String }) tenantId!: string;
}

@Entity("override")
class Override extends Model {
  static keyName: unknown = "id";
  static override get primaryKey(): string {
    return this.keyName as string;
  }
  @PrimaryColumn({ type: Number }) id!: number;
  @Column({ type: String }) slug!: string;
}

@Entity("null_name")
class NullName extends Model {
  static override readonly routeKeyName = null as unknown as undefined;
  @PrimaryColumn({ type: Number }) id!: number;
}

const queries: { sql: string; parameters: unknown[] }[] = [];
const runner = {
  isTransactionActive: false,
  broadcaster: { broadcast: async () => {} },
  release: async () => {},
  query: async (sql: string, parameters: unknown[] = [], structured = false) => {
    queries.push({ sql, parameters });
    return structured ? { records: [], raw: [], affected: 0 } : [];
  },
};

beforeAll(async () => {
  const entities = [EmbeddedOnly, BesideId, Composite, Override, NullName];
  const dataSource = new DataSource({ type: "mysql", host: "localhost", username: "x", database: "x", entities, synchronize: false });
  await (dataSource as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas();
  (dataSource as unknown as { createQueryRunner: () => unknown }).createQueryRunner = () => runner;
  for (const model of entities) model.useDataSource(dataSource);
});

beforeEach(() => {
  queries.length = 0;
  Override.keyName = "id";
});

describe("Model.findByRouteKey() without routeKeyName", () => {
  it("filters an embedded primary key by its own column", async () => {
    expect(await EmbeddedOnly.findByRouteKey("7")).toBeNull();
    expect(queries[0]?.sql).toContain("`EmbeddedOnly`.`tenantId` = ?");
    expect(queries[0]?.parameters).toEqual([7]);
  });

  it.each([
    ["a composite key", Composite, /composite primary key/],
    ["a key inside an embed beside a plain column of its name", BesideId, /is ambiguous/],
  ])("refuses %s with the ModelError of the id lookups", async (_case, model, message) => {
    await expect(model.findByRouteKey("7")).rejects.toThrow(ModelError);
    await expect(model.findByRouteKey("7")).rejects.toThrow(message);
    await expect(model.find(7)).rejects.toThrow(message);
    expect(queries).toEqual([]);
  });

  it("accepts a primaryKey override naming another own column, as find() does", async () => {
    Override.keyName = "slug";
    await Override.findByRouteKey("a");
    expect(queries[0]?.sql).toContain("`Override`.`slug` = ?");
  });

  it.each([5, null, undefined, NaN, Infinity, {}, { length: 1e9 }, "__proto__", "constructor", "x".repeat(10_000), "\uD800\u0000"])(
    "refuses primaryKey override %# naming no column before any query",
    async (name) => {
      Override.keyName = name;
      await expect(Override.findByRouteKey("7")).rejects.toThrow(EntityPropertyNotFoundError);
      expect(queries).toEqual([]);
    },
  );

  it("reads a null routeKeyName as unset", async () => {
    await NullName.findByRouteKey("7");
    expect(queries[0]?.sql).toContain("`NullName`.`id` = ?");
  });

  it.each([7, null, undefined, NaN, Infinity, {}, { length: 1e9 }])("answers non-string key %# as a miss", async (key) => {
    expect(await EmbeddedOnly.findByRouteKey(key as unknown as string)).toBeNull();
    expect(queries).toEqual([]);
  });

  it.each(["__proto__", "x".repeat(10_000), "\uD800", "7\u0000"])("answers a key that does not fit as a miss", async (key) => {
    expect(await EmbeddedOnly.findByRouteKey(key)).toBeNull();
    expect(queries).toEqual([]);
  });
});

describe("Model.getRouteKey() without routeKeyName", () => {
  it("reads an embedded primary key along its path", () => {
    expect(Object.assign(new EmbeddedOnly(), { tenant: { id: 7 } }).getRouteKey()).toBe(7);
  });

  it.each([{}, { tenant: null }, { tenant: {} }, { id: 7 }])("refuses an instance without the key loaded (%j)", (data) => {
    expect(() => Object.assign(new EmbeddedOnly(), data).getRouteKey()).toThrow(/no route key "tenant.id" loaded/);
  });

  it("refuses a composite model", () => {
    expect(() => Object.assign(new Composite(), { id: 7, tenantId: "a" }).getRouteKey()).toThrow(ModelError);
  });
});
