import { types } from "node:util";
import type { EntityMetadata, ValueTransformer } from "typeorm";

/** The column type of `EntityMetadata.columns`, which TypeORM does not export from its root entry. */
export type ColumnMetadata = EntityMetadata["columns"][number];

/**
 * A top-level column of the entity whose property is `name` (docs/v1/database.md › Model: own column property
 * names only). A relation's join column carries `relationMetadata` (its `propertyName` is the relation property for
 * an owning `@ManyToOne`), and an embedded column's leaf name (`address.street`) is not a model property; both
 * return `undefined`.
 */
export const ownColumn = (metadata: EntityMetadata, name: string): ColumnMetadata | undefined =>
  metadata.columns.find(
    (column) =>
      column.propertyName === name && column.propertyPath === name && column.relationMetadata === undefined,
  );

/** The most characters a diagnostic echoes from a value; a longer one is cut with an ellipsis. */
const MAX_VALUE_LENGTH = 100;

/**
 * A diagnostic value: a string is quoted, anything else stringified, cut to 100 characters plus `…`. A value that
 * cannot be converted to a string (a null-prototype object, a throwing `toString`, a revoked Proxy) is named by its
 * type instead, so formatting a diagnostic never replaces the documented `ModelError` with a `TypeError`.
 */
export const formatValue = (value: unknown): string => {
  let text: string;
  if (typeof value === "string") {
    text = JSON.stringify(value);
  } else {
    try {
      text = String(value);
    } catch {
      try {
        text = valueType(value);
      } catch {
        // A revoked Proxy makes even Array.isArray() throw: its typeof is still safe
        text = typeof value;
      }
    }
  }
  return text.length > MAX_VALUE_LENGTH ? `${text.slice(0, MAX_VALUE_LENGTH)}…` : text;
};

/**
 * A real `Date`, including one from another realm or a subclass: `util.types.isDate` reads the internal slot, so an
 * object with `Date.prototype` but no slot is not one. It never calls the overridable `getTime()`.
 */
export const isValidDate = (value: unknown): value is Date =>
  types.isDate(value) && Number.isFinite(Date.prototype.getTime.call(value));

/** The type a diagnostic names for a refused value, never the value itself. */
export const valueType = (value: unknown): string => {
  if (Array.isArray(value)) return "array";
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "number") return Number.isFinite(value) ? "number" : "non-finite number";
  if (types.isDate(value)) return isValidDate(value) ? "Date" : "invalid Date";
  return typeof value;
};

/** A value `where()` accepts: something mysql2 binds as one parameter, never as SQL text. */
export type ScalarValue = string | number | bigint | boolean | Date | Buffer;

/**
 * Whether a value is a scalar `where()` accepts: a string, a finite number, a bigint, a boolean, a valid Date or a
 * Buffer. mysql2 binds only a Buffer as one parameter: it expands a plain Uint8Array (and every other typed array,
 * ArrayBuffer or DataView) into SQL text, so those are refused.
 */
export const isScalarValue = (value: unknown): value is ScalarValue =>
  typeof value === "string" ||
  typeof value === "bigint" ||
  typeof value === "boolean" ||
  (typeof value === "number" && Number.isFinite(value)) ||
  isValidDate(value) ||
  Buffer.isBuffer(value);

/**
 * Applies a column's `transformer.to` the way TypeORM's `find` does: a transformer array runs in declaration order
 * (docs/v1/database.md › Model).
 */
export const transformTo = (transformer: ValueTransformer | ValueTransformer[], value: unknown): unknown =>
  Array.isArray(transformer)
    ? transformer.reduce<unknown>((transformed, entry) => entry.to(transformed), value)
    : transformer.to(value);

/** The stable code a column value type refusal carries on its thrown error (docs/v1/database.md › Diagnostics). */
export const COLUMN_VALUE_TYPE = "COLUMN_VALUE_TYPE";

/** Marks an error thrown by the column value type rule with its stable code, keeping its class and message. */
export const withColumnValueType = <E extends Error>(error: E): E =>
  Object.assign(error, { code: COLUMN_VALUE_TYPE });

/** Every binary column type: only there is a `Uint8Array` a value, and mysql2 binds it as one hex parameter. */
const BINARY_COLUMN_TYPES: ReadonlySet<string> = new Set([
  "binary",
  "varbinary",
  "blob",
  "tinyblob",
  "mediumblob",
  "longblob",
  "bytea",
  "image",
]);

/** Whether the column is one of A9's binary types (a `Uint8Array` leaf is allowed there). */
export const isBinaryColumn = (column: Pick<ColumnMetadata, "type">): boolean => {
  const type = column.type;
  return typeof type === "string" && BINARY_COLUMN_TYPES.has(type.toLowerCase());
};

/** Whether the column's configured type is a JSON one: it owns its objects and arrays, so they pass through untouched. */
export const isJsonColumn = (column: Pick<ColumnMetadata, "type">): boolean =>
  typeof column.type === "string"
  && (column.type === "json" || column.type === "jsonb" || column.type === "simple-json");

/** The column kinds A10 #464 checks a scalar against (docs/v1/database.md › Model). */
type ColumnKind = "string" | "numeric" | "boolean" | "date" | "binary" | "json" | "unknown";

const STRING_COLUMN_TYPES: ReadonlySet<string> = new Set([
  "char",
  "character",
  "nchar",
  "native character",
  "national char",
  "varchar",
  "character varying",
  "varying character",
  "char varying",
  "nvarchar",
  "national varchar",
  "varchar2",
  "nvarchar2",
  "text",
  "tinytext",
  "mediumtext",
  "longtext",
  "ntext",
  "clob",
  "nclob",
  "citext",
  "alphanum",
  "shorttext",
  "long",
  "string",
  "uuid",
  "uniqueidentifier",
  "enum",
  "set",
  "simple-enum",
  "simple-array",
]);

const NUMERIC_COLUMN_TYPES: ReadonlySet<string> = new Set([
  "int",
  "int2",
  "int4",
  "int8",
  "int64",
  "integer",
  "smallint",
  "mediumint",
  "tinyint",
  "bigint",
  "unsigned big int",
  "float",
  "float4",
  "float8",
  "float64",
  "double",
  "double precision",
  "real",
  "decimal",
  "dec",
  "numeric",
  "fixed",
  "number",
  "smallmoney",
  "money",
  "smalldecimal",
]);

const BOOLEAN_COLUMN_TYPES: ReadonlySet<string> = new Set(["boolean", "bool"]);

const DATE_COLUMN_TYPES: ReadonlySet<string> = new Set([
  "date",
  "datetime",
  "datetime2",
  "datetimeoffset",
  "smalldatetime",
  "timestamp",
  "timestamptz",
  "timestamp without time zone",
  "timestamp with time zone",
  "timestamp with local time zone",
  "seconddate",
  "time",
  "timetz",
  "time with time zone",
  "time without time zone",
]);

/** One column's A10 type family, from its TypeORM constructor or driver type name. */
const columnKind = (column: Pick<ColumnMetadata, "type">): ColumnKind => {
  const type = column.type;
  if (isJsonColumn(column)) return "json";
  if (isBinaryColumn(column)) return "binary";
  if (type === String) return "string";
  if (type === Number) return "numeric";
  if (type === Boolean) return "boolean";
  if (type === Date) return "date";
  if (typeof type !== "string") return "unknown";
  const name = type.toLowerCase();
  if (STRING_COLUMN_TYPES.has(name)) return "string";
  if (NUMERIC_COLUMN_TYPES.has(name)) return "numeric";
  if (BOOLEAN_COLUMN_TYPES.has(name)) return "boolean";
  if (DATE_COLUMN_TYPES.has(name)) return "date";
  return "unknown";
};

/** A string that is one plain decimal literal: optional sign, digits, optional fraction (TypeORM's bigint / decimal). */
const DECIMAL_LITERAL = /^[+-]?[0-9]+(?:\.[0-9]+)?$/;

/** The failure reason of a value that is a scalar but does not fit its column's type. */
export type ColumnValueReason = "non-scalar" | "string" | "numeric" | "boolean" | "date" | "binary";

/** The result of the one column-value rule: the transformed scalar when it fits, or the failure reason. */
export type ColumnValueFit =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly reason: ColumnValueReason; readonly value: unknown };

/** Whether a scalar fits the column's type family; json owns its value and an unknown type takes any scalar. */
const scalarFits = (value: ScalarValue, kind: Exclude<ColumnKind, "json" | "binary">): boolean => {
  if (kind === "unknown") return true;
  if (kind === "string") return typeof value === "string" || isValidDate(value) || Buffer.isBuffer(value);
  if (kind === "numeric") {
    return (
      typeof value === "number" ||
      typeof value === "bigint" ||
      typeof value === "boolean" ||
      (typeof value === "string" && DECIMAL_LITERAL.test(value))
    );
  }
  if (kind === "boolean") {
    return (
      typeof value === "boolean" ||
      value === 0 ||
      value === 1 ||
      value === "0" ||
      value === "1"
    );
  }
  // date / time: Date or string
  return isValidDate(value) || typeof value === "string";
};

/**
 * Checks a value already in the column's database representation (no `transformer.to`): the rule for the column's
 * driver type family. A binary column takes a string, a Buffer or a Uint8Array; json owns its value; an unknown
 * driver type takes any scalar.
 */
export const fitColumnDatabaseValue = (value: unknown, column: ColumnMetadata): ColumnValueFit => {
  const kind = columnKind(column);
  if (kind === "json") return { ok: true, value };
  if (kind === "binary") {
    if (typeof value === "string" || Buffer.isBuffer(value) || value instanceof Uint8Array) {
      return { ok: true, value };
    }
    if (!isScalarValue(value)) return { ok: false, reason: "non-scalar", value };
    return { ok: false, reason: "binary", value };
  }
  if (!isScalarValue(value)) return { ok: false, reason: "non-scalar", value };
  return scalarFits(value, kind)
    ? { ok: true, value }
    : { ok: false, reason: kind as ColumnValueReason, value };
};

/**
 * The one internal rule to decide whether a value fits a column (A10 #464, docs/v1/database.md › Model).
 * A transformer column applies `transformer.to` first and checks the result with `fitColumnDatabaseValue()`; the
 * returned `value` is the transformed value, while a caller that hands the value to TypeORM's `find` keeps the
 * original so TypeORM applies `to` once. A non-scalar result on a non-json column is refused; a json column owns its
 * value. Binary and unknown driver types keep A9's behaviour (any scalar; `Uint8Array` is checked by the caller).
 */
export const fitColumnValue = (value: unknown, column: ColumnMetadata): ColumnValueFit => {
  if (column.transformer !== undefined) {
    const transformed = transformTo(column.transformer, value);
    if (isJsonColumn(column)) return { ok: true, value: transformed };
    return fitColumnDatabaseValue(transformed, column);
  }
  return fitColumnDatabaseValue(value, column);
};
