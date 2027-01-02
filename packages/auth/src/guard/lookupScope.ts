import { isUint8Array } from "node:util/types";
import { InternalException } from "@laratype/support";

/**
 * The query builder operations the guard uses: a TypeORM `SelectQueryBuilder`, or a test fixture with the same
 * methods. `expressionMap.wheres` is read to keep a model's own conditions as one unit, and
 * `expressionMap.commonTableExpressions` to see the parameters they bring in.
 */
export interface LookupQueryBuilder {
  where(where: unknown, parameters?: Record<string, unknown>): unknown;
  andWhere(where: unknown, parameters?: Record<string, unknown>): unknown;
  expressionMap?: {
    wheres?: unknown[];
    parameters?: Record<string, unknown>;
    commonTableExpressions?: Array<{
      queryBuilder: string | {
        expressionMap?: { queryType?: string; parameters?: Record<string, unknown> };
        getParameters?(): Record<string, unknown>;
      };
    }>;
  };
  getQuery?(): string;
  getParameters?(): Record<string, unknown>;
}

export type LookupCondition =
  | { kind: "fields"; fields: Record<string, unknown> }
  | { kind: "sql"; sql: string; parameters?: Record<string, unknown> };

/** The parameters the model's own query builder already holds, including its own named parameters. */
const parametersOf = (
  builder: { expressionMap?: { parameters?: Record<string, unknown> }; getParameters?(): Record<string, unknown> },
): Record<string, unknown> => {
  if (typeof builder.getParameters === "function") {
    try {
      return builder.getParameters();
    } catch {
      // A fixture whose getParameters() throws still has its expression map, or no model parameters
    }
  }
  return builder.expressionMap?.parameters ?? {};
};

/**
 * The kind of a binary value that compares by its bytes: a `Buffer`, or a plain `Uint8Array` of any realm. A subclass of
 * either, and every other value, has none.
 */
const binaryKind = (value: unknown): "buffer" | "bytes" | undefined => {
  if (!isUint8Array(value)) return undefined;
  const prototype: object | null = Object.getPrototypeOf(value);
  if (prototype === Buffer.prototype) return "buffer";
  // Told apart by the depth of the prototype chain, which is the same in every realm: a built-in typed array prototype
  // has two objects above it (the prototype all typed arrays share, then Object.prototype), a subclass prototype more
  let depth = 0;
  for (let next = prototype; next !== null; next = Object.getPrototypeOf(next)) depth += 1;
  return depth === 3 ? "bytes" : undefined;
};

const sameBytes = (left: unknown, right: unknown): boolean => {
  const kind = binaryKind(left);
  return kind !== undefined && kind === binaryKind(right)
    && Buffer.compare(left as Uint8Array, right as Uint8Array) === 0;
};

/** Lists of one length with the same value at every index; a hole is the same only as a hole. */
const sameItems = (left: unknown[], right: unknown[]): boolean =>
  left.length === right.length
  && Array.from(left.keys()).every((index) =>
    Object.hasOwn(left, index) === Object.hasOwn(right, index) && sameValue(left[index], right[index]));

const sameValue = (left: unknown, right: unknown): boolean =>
  Object.is(left, right)
  || (left instanceof Date && right instanceof Date && left.getTime() === right.getTime())
  || sameBytes(left, right)
  || (Array.isArray(left) && Array.isArray(right) && sameItems(left, right));

/**
 * TypeORM merges the parameters of a common table expression into the outer query only while it generates the SQL, so
 * the SQL is generated once before the lookup parameters get their names. A name holds one value in the merged query, so
 * the model query is refused when its conditions and common table expressions give one name different values. An
 * insert, update or delete builder creates new names on every generation, so no lookup name is safe next to it.
 */
const mergeCteParameters = (builder: LookupQueryBuilder): void => {
  const expressions = builder.expressionMap?.commonTableExpressions;
  if (!expressions?.length) return;
  const writes = expressions.some(({ queryBuilder }) =>
    typeof queryBuilder !== "string" && queryBuilder.expressionMap?.queryType !== "select");
  if (writes) {
    throw new InternalException(
      "[@laratype/auth] A login lookup cannot use a model query with an insert, update or delete common table expression.",
    );
  }
  const own = { ...builder.expressionMap?.parameters };
  builder.getQuery?.();
  const merged = parametersOf(builder);
  const brought = [own, ...expressions.map(({ queryBuilder }) =>
    typeof queryBuilder === "string" ? {} : parametersOf(queryBuilder))];
  const replaced = brought.some((parameters) =>
    Object.entries(parameters).some(([name, value]) => !sameValue(value, merged[name])));
  if (replaced) {
    throw new InternalException(
      "[@laratype/auth] A login lookup cannot use a model query in which two conditions share a parameter name; "
      + "give each parameter its own name, and use a string condition with a named parameter instead of an object "
      + 'where, such as where("user.teamId = :team", { team }).',
    );
  }
};

/** Keeps the model's own WHERE clauses as one parenthesized condition before the lookup condition follows with AND. */
const wrapModelScope = (builder: LookupQueryBuilder): boolean => {
  const map = builder.expressionMap;
  if (!map || !Array.isArray(map.wheres) || map.wheres.length === 0) return false;
  const scope = map.wheres;
  map.wheres = [{ type: "and", condition: { operator: "brackets", condition: scope } }];
  return true;
};

/**
 * Renames lookup SQL parameters whose name the model's own conditions already use, so the model's bound values keep
 * their values. Names that do not collide stay as they are.
 */
const renameCollidingParameters = (
  builder: LookupQueryBuilder,
  sql: string,
  parameters: Record<string, unknown> | undefined,
): { sql: string; parameters: Record<string, unknown> | undefined } => {
  if (!parameters) return { sql, parameters };
  const taken = new Set(Object.keys(parametersOf(builder)));
  const names = new Map<string, string>();
  const renamed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parameters)) {
    let name = key;
    if (taken.has(name)) {
      let suffix = 1;
      while (taken.has(`${key}_${suffix}`)) suffix += 1;
      name = `${key}_${suffix}`;
    }
    taken.add(name);
    names.set(key, name);
    renamed[name] = value;
  }
  const text = sql.replace(/(^|[^:]):([A-Za-z_][A-Za-z0-9_]*)/g, (match, prefix: string, key: string) => {
    const name = names.get(key);
    return name === undefined ? match : `${prefix}:${name}`;
  });
  return { sql: text, parameters: renamed };
};

/**
 * Applies one lookup condition to the query builder the model set up: the model's own conditions stay one unit and the
 * lookup fields follow with AND, with the model's parameters kept when a lookup parameter has the same name. A model
 * without conditions keeps the plain `where()` SQL. Joins, `withDeleted()` and selects on the builder are untouched.
 */
export const applyLookupScope = <Q extends LookupQueryBuilder>(builder: Q, condition: LookupCondition): Q => {
  mergeCteParameters(builder);
  if (condition.kind === "fields") {
    if (wrapModelScope(builder)) {
      builder.andWhere(condition.fields);
    } else {
      builder.where(condition.fields);
    }
    return builder;
  }
  const scoped = renameCollidingParameters(builder, condition.sql, condition.parameters);
  if (wrapModelScope(builder)) {
    builder.andWhere(scoped.sql, scoped.parameters);
  } else {
    builder.where(scoped.sql, scoped.parameters);
  }
  return builder;
};
