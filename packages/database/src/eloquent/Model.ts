import { Hash, isTrustedHash, type TrustedHash } from "@laratype/support";
import {
  BaseEntity,
  type ColumnType,
  type DeepPartial,
  type DeleteResult,
  EntityPropertyNotFoundError,
  type EntityMetadata,
  type FindManyOptions,
  type FindOneOptions,
  FindOperator,
  type FindOptionsWhere,
  In,
  Raw,
  type SaveOptions,
  type UpdateResult,
} from "typeorm";
import type { PickKeysByType } from "typeorm/common/PickKeysByType.js";
import type { QueryDeepPartialEntity } from "typeorm/query-builder/QueryPartialEntity.js";
import ModelError from "../exceptions/ModelError";
import ModelNotFoundException from "../exceptions/ModelNotFoundException";
import {
  type ColumnMetadata,
  type ColumnValueReason,
  fitColumnDatabaseValue,
  fitColumnValue,
  formatValue,
  isBinaryColumn,
  isJsonColumn,
  isScalarValue,
  isValidDate,
  ownColumn,
  type ScalarValue,
  transformTo,
  valueType,
  withColumnValueType,
} from "./internal";
import ModelQueryBuilder from "./ModelQueryBuilder";

/** A primary key value `find()` and `findOrFail()` take: a numeric id, a UUID / string id, or a bigint id. */
export type PrimaryKeyValue = string | number | bigint;

/** A model class: the instance type its statics return, plus the TypeORM `BaseEntity` statics they call. */
export type ModelClass<T extends BaseEntity = BaseEntity> = { new (): T } & typeof BaseEntity;

/**
 * The write input of `save()`, `update()` and `updateFor()`: a plain row where the credential column may also be a
 * `Hash.trusted()` value, stored as it is instead of being hashed again (docs/v1/database.md › Model). Each property
 * stays optional and deep like `DeepPartial`, but the `TrustedHash` brand is not made optional: an unbranded object
 * such as `{ password: {} }` or `{ password: { hash: 'x' } }` is a type error, not a `castPassword()` throw.
 */
export type TrustedInput<T> = {
  [K in keyof T]?: DeepPartial<T[K]> | TrustedHash;
};

/** The drivers whose route-key time range the lookup knows; any other driver takes the strict common range. */
type RouteKeyDriver = "mysql" | "postgres" | "mssql" | "unknown";

/**
 * The DataSource driver behind a model (docs/v1/database.md › BindableModel): MySQL / MariaDB's `TIME` is wider than
 * 24 hours, PostgreSQL's `time` ends at 24:00:00 and SQL Server's at 23:59:59.fffffff, so the route-key rule depends
 * on the driver and not only on the column type.
 */
const routeKeyDriver = (model: typeof Model): RouteKeyDriver => {
  const type = model.getRepository().manager?.connection?.driver?.options?.type;
  if (type === "mysql" || type === "mariadb" || type === "aurora-mysql") {
    return "mysql";
  }
  if (type === "postgres" || type === "aurora-postgres") {
    return "postgres";
  }
  return type === "mssql" ? "mssql" : "unknown";
};

/**
 * Integer column types whose route key is a number. `bigint` stays a string on purpose: a Number conversion loses
 * precision above 2^53, and TypeORM reads a bigint column as a string anyway.
 */
const NUMERIC_TYPES: readonly ColumnType[] = [
  Number,
  "int",
  "int2",
  "int4",
  "integer",
  "smallint",
  "mediumint",
  "tinyint",
];

const DATE_TYPES: readonly ColumnType[] = [
  Date,
  "date",
  "datetime",
  "datetime2",
  "datetimeoffset",
  "smalldatetime",
  "timestamp",
  "timestamp without time zone",
  "timestamp with time zone",
  "timestamp with local time zone",
  "timestamptz",
  "seconddate",
];

/**
 * Time-only column types keep the path string after validation: TypeORM hydrates a MySQL `TIME` as `"12:34:56"`,
 * which `new Date()` rejects, so they do not take the Date branch (docs/v1/database.md › BindableModel).
 */
const TIME_TYPES: readonly ColumnType[] = ["time", "timetz", "time with time zone", "time without time zone"];

/** Column types whose hydrated time carries a UTC offset (PostgreSQL `timetz` / `time with time zone`). */
const ZONED_TIME_TYPES: readonly ColumnType[] = ["timetz", "time with time zone"];

/**
 * A time key in the form MySQL `TIME` and PostgreSQL `time` / `timetz` hydrate: an optional leading `-` (MySQL's
 * negative TIME; positive times carry no sign), minutes and seconds 00-59, a fraction on the seconds, and an offset
 * for a zoned PostgreSQL column (docs/v1/database.md › BindableModel).
 */
const TIME_KEY =
  /^(?<time>-?[0-9]{1,3}:[0-5][0-9](?::[0-5][0-9](?:\.[0-9]{1,7})?)?)(?:(?<sign>[+-])(?<offsetHour>[0-9]{2})(?::(?<offsetMinute>[0-5][0-9]))?(?::(?<offsetSecond>[0-5][0-9]))?)?$/;

/** PostgreSQL's end of day: `24:00:00` with all-zero minutes and seconds is its only 24-hour time. */
const END_OF_DAY = /^24:00(?::00(?:\.0+)?)?$/;

/** A calendar date a `date` column hydrates: exactly `YYYY-MM-DD`. */
const DATE_ONLY_KEY = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;

/** Whether a year, month and day form a real calendar day: not `2024-02-30`, and no year zero. */
const isCalendarDay = (year: number, month: number, day: number): boolean => {
  // Neither PostgreSQL nor MySQL has a year zero in a DATE value
  if (year < 1 || month < 1 || month > 12) {
    return false;
  }
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!;
  return day >= 1 && day <= days;
};

/** Whether `key` is a real day in `YYYY-MM-DD` form (not `2024-02-30`, `0000-00-00`, or a timestamp). */
const isCalendarDate = (key: string): boolean => {
  const match = DATE_ONLY_KEY.exec(key);
  return match !== null && isCalendarDay(Number(match[1]), Number(match[2]), Number(match[3]));
};

/**
 * The day a datetime / timestamp string starts with: V8 normalizes an impossible one on parse (`2024-02-30T…`
 * becomes March 1), but a transformed string binds as the transformer returned it and the database rejects it.
 */
const LEADING_CALENDAR_DATE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})(?=$|[T ])/;

/** Whether a datetime / timestamp string carries no impossible `YYYY-MM-DD` day at its start. */
const hasRealCalendarDate = (key: string): boolean => {
  const match = LEADING_CALENDAR_DATE.exec(key);
  return match === null || isCalendarDay(Number(match[1]), Number(match[2]), Number(match[3]));
};

/**
 * Whether a time-only key is a representation the configured driver accepts (docs/v1/database.md › BindableModel):
 * MySQL / MariaDB `-838:59:59.000000`..`838:59:59.000000`, PostgreSQL `00:00:00`..`24:00:00` (24:00:00 exact), SQL
 * Server `00:00:00`..`23:59:59.fffffff`, and an unknown driver the strict common `00:00:00`..`23:59:59`. An offset is
 * only a PostgreSQL `timetz` form. A malformed key is the documented miss before the driver parses it; unrelated
 * database errors still propagate because this runs before the lookup.
 */
const isTimeKey = (type: ColumnType, key: string, driver: RouteKeyDriver): boolean => {
  const match = TIME_KEY.exec(key);
  const groups = match?.groups;
  if (groups?.time === undefined) {
    return false;
  }
  const time = groups.time;
  const hours = Math.abs(Number(time.split(":")[0]));
  if (driver === "mysql") {
    // MySQL's TIME ends at 838:59:59.000000: a fraction past that second is out of range, for either sign
    if (hours > 838 || /^-?838:59:59\.0*[1-9]/.test(time)) {
      return false;
    }
  } else if (time.startsWith("-") || hours > (driver === "postgres" ? 24 : 23)) {
    // PostgreSQL and SQL Server never hydrate a negative time; SQL Server stops at 23:59:59
    return false;
  } else if (driver === "postgres" && hours === 24 && !END_OF_DAY.test(time)) {
    return false;
  }
  if (groups.sign === undefined) {
    return true;
  }
  // A plain time never carries a zone; an offset belongs to PostgreSQL's timetz / time with time zone
  return ZONED_TIME_TYPES.includes(type) && driver === "postgres" && Number(groups.offsetHour) <= 15;
};

/**
 * Fractional column types are not route keys: `getRouteKey()` returns a `1.5` that a canonical number string cannot
 * round trip with a decimal's scale (e.g. `"1.50"`), so the configuration is refused instead of answering a 404 for
 * an existing row. A transformer owns the conversion when a model needs one.
 */
const FRACTIONAL_TYPES: readonly ColumnType[] = [
  "float",
  "float4",
  "float8",
  "float64",
  "double",
  "double precision",
  "dec",
  "decimal",
  "numeric",
  "real",
  "smallmoney",
  "money",
  "smalldecimal",
  "fixed",
  "number",
];

const BOOLEAN_TYPES: readonly ColumnType[] = [Boolean, "boolean", "bool"];

/** The UUID column types (PostgreSQL `uuid`, SQL Server `uniqueidentifier`): a canonical 8-4-4-4-12 hexadecimal key. */
const UUID_TYPES: readonly ColumnType[] = ["uuid", "uniqueidentifier"];

/** A canonical UUID in any case; a malformed key is a miss before the database parses it (`uuid` rejects one). */
const UUID_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An integer string: no sign but `-`, no leading zero, no exponent, no space, no decimal point. */
const INTEGER_KEY = /^-?(?:0|[1-9][0-9]*)$/;

/** A primary key `find()` and `findOrFail()` accept: a string, a bigint or a finite number. */
const isPrimaryKeyValue = (value: unknown): value is PrimaryKeyValue =>
  typeof value === "string" || typeof value === "bigint" || (typeof value === "number" && Number.isFinite(value));

/** The Model's message text, in one place (errors-and-comments.md › Errors). */
const errors = {
  noPrimaryKey: (model: string): string =>
    `[@laratype/database] ${model} has no primary key: mark one column with @PrimaryColumn or @PrimaryGeneratedColumn`,
  compositePrimaryKey: (model: string, columns: string[]): string =>
    `[@laratype/database] ${model} has a composite primary key (${columns.join(", ")}): the v1 Model needs one`
    + " primary key, so set static routeKeyName to the property a lookup uses",
  routeKeyNameNotAColumn: (model: string, name: string): string =>
    `[@laratype/database] ${model}.routeKeyName ${formatValue(name)} is not a column of the model`,
  fractionalRouteKey: (model: string, name: string): string =>
    `[@laratype/database] ${model} route key ${formatValue(name)} is a float or decimal column:`
    + " a route key must be an integer or string column, or a column with a transformer",
  missingRouteKey: (model: string, name: string): string =>
    `[@laratype/database] ${model} has no route key ${formatValue(name)} loaded:`
    + " select the column before getRouteKey()",
  findOrFailId: (model: string, value: unknown): string =>
    `[@laratype/database] ${model}.findOrFail() takes a string, number or bigint primary key,`
    + ` got ${valueType(value)}`,
  routeKeyNotScalar: (model: string, name: string, value: unknown): string =>
    `[@laratype/database] ${model} route key ${formatValue(name)} is not a string, number, bigint, boolean or Date,`
    + ` got ${valueType(value)}`,
  scopeNotModel: (model: string, key: string, value: unknown): string =>
    `[@laratype/database] ${model}.findByRouteKey(): the scope \`${key}\` is not a model instance, got ${valueType(value)}`,
  scopeNoRelation: (model: string, parent: string): string =>
    `[@laratype/database] ${model} has no relation to ${parent}: .scopeBindings() scopes a child lookup through a`
    + " relation whose target is the parent model",
  scopeNoJoinColumn: (model: string, relation: string): string =>
    `[@laratype/database] ${model} relation ${formatValue(relation)} has no join column: .scopeBindings() needs the`
    + " owning side of a relation to the parent",
  scopeComposite: (model: string, relation: string): string =>
    `[@laratype/database] ${model} relation ${formatValue(relation)} has a composite join column: .scopeBindings()`
    + " needs a single-column relation",
  scopeEmbedded: (model: string, relation: string, embedded: string): string =>
    `[@laratype/database] ${model} relation ${formatValue(relation)} is declared inside the embedded ${formatValue(embedded)}:`
    + " .scopeBindings() needs a relation on the model itself",
  scopeProto: (model: string): string =>
    `[@laratype/database] ${model} relation \`__proto__\` cannot scope a lookup: every object reads it as its prototype,`
    + " so the condition would be dropped",
  scopeAmbiguous: (model: string, parent: string, relations: string[]): string =>
    `[@laratype/database] ${model} has ${relations.length} relations to ${parent} (${relations.join(", ")}):`
    + ` .scopeBindings() cannot choose one; keep a single relation to ${parent}`,
  scopeRelationKind: (model: string, relation: string): string =>
    `[@laratype/database] ${model} relation ${formatValue(relation)} is not a many-to-one or an owning one-to-one`
    + " relation: .scopeBindings() needs the side that holds the join column",
  scopeDuplicate: (model: string, relation: string): string =>
    `[@laratype/database] ${model}: two scoped parents resolve to the relation ${formatValue(relation)}:`
    + " .scopeBindings() cannot scope the lookup by both",
  scopeNotLoaded: (model: string, parent: string, name: string): string =>
    `[@laratype/database] ${model} is scoped by ${parent}.${formatValue(name)}, which the parent instance has not`
    + " loaded: select it before .scopeBindings()",
  scopeNotScalar: (parent: string, name: string, value: unknown): string =>
    `[@laratype/database] ${parent}.${formatValue(name)} is not a string, number, bigint, boolean or Date, so it`
    + ` cannot scope a lookup: got ${valueType(value)}`,
  scopeTransformer: (model: string, relation: string): string =>
    `[@laratype/database] ${model} relation ${formatValue(relation)} references a column whose transformer.to() throws`
    + " on the parent value: .scopeBindings() cannot bind the parent key",
  scopeUnreadable: (model: string, parent: string, name: string): string =>
    `[@laratype/database] ${model} is scoped by ${parent}.${formatValue(name)}, which the parent instance could not read:`
    + " .scopeBindings() cannot bind the parent key",
  scopeRouteKey: (model: string, name: string): string =>
    `[@laratype/database] ${model} route key ${formatValue(name)} is also the relation's join column: .scopeBindings()`
    + " cannot scope the lookup by it",
  columnType: (path: string, reason: ColumnValueReason, value: unknown): string => {
    if (reason === "string") {
      return `[@laratype/database] findOneBy(): "${path}" is a string column: pass String(value), got ${valueType(value)}`;
    }
    if (reason === "numeric") {
      return `[@laratype/database] findOneBy(): "${path}" is a numeric column: pass a finite number, a bigint, a boolean or a plain decimal string, got ${valueType(value)}`;
    }
    if (reason === "boolean") {
      return `[@laratype/database] findOneBy(): "${path}" is a boolean column: pass a boolean, 0, 1, "0" or "1", got ${valueType(value)}`;
    }
    if (reason === "binary") {
      return `[@laratype/database] findOneBy(): "${path}" is a binary column: pass a string, a Buffer or a Uint8Array, got ${valueType(value)}`;
    }
    return `[@laratype/database] findOneBy(): "${path}" is a date/time column: pass a Date or a string, got ${valueType(value)}`;
  },
  transformerNotScalar: (path: string, value: unknown): string =>
    `[@laratype/database] findOneBy(): transformer for "${path}" returned ${valueType(value)}:`
    + " a transformer must return a scalar value on a non-json column",
  transformerArray: (path: string, value: unknown): string =>
    `[@laratype/database] findOneBy(): transformer for "${path}" returned ${valueType(value)}:`
    + " an array operator needs an array result",
  transformerGroup: (path: string): string =>
    `[@laratype/database] findOneBy(): And() and Or() are not supported on transformer column "${path}":`
    + " combine separate conditions or use Not() with one operator",
  transformerRaw: (path: string): string =>
    `[@laratype/database] findOneBy(): Raw(sql) is not supported on transformer column "${path}":`
    + " use Raw((alias) => ...) or Raw((alias) => ..., parameters)",
  relationArrayOperator: (path: string): string => {
    const key = path.includes(".") ? path.slice(path.lastIndexOf(".") + 1) : path;
    return `[@laratype/database] findOneBy(): a FindOperator inside the relation array "${path}" is not allowed:`
      + ` put the operator on "${path}" itself, for example \`{ ${key}: In([...]) }\``;
  },
  rowCount: (path: string, value: unknown): string =>
    `[@laratype/database] findOneBy(): a row-count operator on "${path}" takes a safe integer, got ${valueType(value)}`,
  writeDeeperRelation: (method: string, path: string): string =>
    `[@laratype/database] ${method}() cannot filter through the relation "${path}": a write query joins nothing`,
  writeRelationNoJoin: (method: string, path: string): string =>
    `[@laratype/database] ${method}() cannot filter by the relation "${path}": it has no join column on this model`,
  writeRelationArray: (method: string, path: string): string =>
    `[@laratype/database] ${method}() cannot filter by the relation array "${path}": a write filter takes one entity, key object or FindOperator`,
  writeRelationOperator: (method: string, path: string): string =>
    `[@laratype/database] ${method}() cannot filter by a FindOperator on the relation "${path}": it needs one join column`,
  writeRelationValue: (method: string, path: string, column: string): string =>
    `[@laratype/database] ${method}() cannot filter by the relation "${path}": the referenced column "${column}" has no value for its join column`,
  writeRelationKey: (method: string, path: string, key: string): string =>
    `[@laratype/database] ${method}() cannot filter by the relation "${path}": "${key}" is not a referenced join column`,
  writeRelationArrayValue: (method: string, path: string, key: string): string =>
    `[@laratype/database] ${method}() cannot filter by the relation "${path}": "${key}" cannot be an array`,
  writeEmbedNoCondition: (method: string, path: string): string =>
    `[@laratype/database] ${method}() cannot filter by the embed "${path}": it yields no condition`,
  writeParameterReserved: (method: string, name: string): string =>
    `[@laratype/database] ${method}() cannot bind the Raw() parameter ${formatValue(name)}:`
    + ' parameter names starting with "laratype_write_" and the parameters "discriminatorColumnValues" and "__proto__" are reserved',
  writeParameterConflict: (method: string, name: string): string =>
    `[@laratype/database] ${method}() cannot bind the Raw() parameter ${formatValue(name)}:`
    + " another Raw() in the same criteria sets it to a different value",
  finderRawParameter: (name: string): string =>
    `[@laratype/database] cannot bind the Raw() parameter ${formatValue(name)}:`
    + ' the parameters "discriminatorColumnValues" and "__proto__" are reserved',
  writePrimaryKeyOverride: (model: string, property: string, mapped: string): string =>
    `[@laratype/database] ${model} primaryKey ${formatValue(property)} is not the mapped primary key ${formatValue(mapped)}:`
    + " a write by id needs the mapped primary key, so pass a where object",
  primaryKeyAmbiguous: (model: string, property: string, path: string): string =>
    `[@laratype/database] ${model} primaryKey ${formatValue(property)} is ambiguous: the embedded primary key is`
    + ` ${formatValue(path)} and the model also has a column ${formatValue(property)}; set primaryKey to ${formatValue(path)}`,
  findByIdsIds: (model: string, value: unknown): string =>
    `[@laratype/database] ${model}.findByIds() takes an array of ids, got ${valueType(value)}`,
  idLookupKey: (method: string, model: string, key: string, path: string): string => {
    const label = key === path ? formatValue(key) : `${formatValue(key)} at ${formatValue(path)}`;
    return `[@laratype/database] ${method}() id map key ${label} is not a primary key column of ${model}:`
      + " pass only primary key columns in an id map";
  },
};

const WRITE_PARAMETER_PREFIX = "laratype_write_";
/** A parameter TypeORM builds itself for a single-table-inheritance child query (QueryBuilder.getParameters()). */
const TYPEORM_DISCRIMINATOR_PARAMETER = "discriminatorColumnValues";
const RESERVED_RAW_PARAMETER_NAMES: ReadonlySet<string> = new Set([TYPEORM_DISCRIMINATOR_PARAMETER, "__proto__"]);

/** One check for Raw() parameter names in writes (prefix reserved too) and in finder where fragments. */
const isReservedRawParameter = (name: string, includeWritePrefix: boolean): boolean =>
  RESERVED_RAW_PARAMETER_NAMES.has(name) || (includeWritePrefix && name.startsWith(WRITE_PARAMETER_PREFIX));

/** Every own parameter name, including a non-enumerable `__proto__` defined on the parameters object. */
const rawParameterNames = (parameters: unknown): string[] =>
  parameters !== null && typeof parameters === "object" ? Object.getOwnPropertyNames(parameters) : [];

/**
 * The column the route key reads. A `routeKeyName` names an own column. Without it the key is the primary key, resolved
 * as the id lookups resolve it (`resolvePrimaryIdColumn`), so a composite or ambiguous one throws; a key inside an
 * embed is its column, addressed by its property path.
 */
const findRouteKeyColumn = (
  model: typeof Model,
  metadata: EntityMetadata,
): { property: string; column: ColumnMetadata | undefined } => {
  // `null` is unset too, as `??` reads it
  const name = model.routeKeyName ?? undefined;
  if (name !== undefined) {
    return { property: name, column: ownColumn(metadata, name) };
  }
  const target = resolvePrimaryIdColumn(model, metadata);
  if (target.column.embeddedMetadata !== undefined && target.column.relationMetadata === undefined) {
    return { property: target.column.propertyPath, column: target.column };
  }
  return { property: target.property, column: ownColumn(metadata, target.property) };
};

/**
 * The route key property and its column, checked as a configuration (docs/v1/database.md › BindableModel): the column
 * `findRouteKeyColumn` answers, and not a float / decimal column unless a transformer owns its conversion. A bad
 * configuration throws.
 */
const routeKeyColumn = (model: typeof Model): {
  metadata: EntityMetadata;
  property: string;
  column: ColumnMetadata;
  driver: RouteKeyDriver;
} => {
  const metadata = model.getRepository().metadata;
  const { property, column } = findRouteKeyColumn(model, metadata);
  if (column === undefined) {
    throw new ModelError(errors.routeKeyNameNotAColumn(metadata.targetName, property));
  }
  if (column.transformer === undefined && FRACTIONAL_TYPES.includes(column.type)) {
    throw new ModelError(errors.fractionalRouteKey(metadata.targetName, property));
  }
  return { metadata, property, column, driver: routeKeyDriver(model) };
};

/**
 * Converts a raw path string to the type of the route key column (docs/v1/database.md › BindableModel).
 * `undefined` is a key that cannot convert: `findByRouteKey()` answers it as a miss, never as a throw.
 */
const convertRouteKey = (
  column: ColumnMetadata,
  key: string,
  driver: RouteKeyDriver,
): string | number | boolean | Date | undefined => {
  const type = column.type;
  if (NUMERIC_TYPES.includes(type)) {
    // The round-trip check refuses 1e3, " 1", "01", "1.0" and values above 2^53, which Number cannot hold exactly
    return INTEGER_KEY.test(key) && String(Number(key)) === key && Number.isSafeInteger(Number(key))
      ? Number(key)
      : undefined;
  }
  if (TIME_TYPES.includes(type)) {
    // A MySQL TIME hydrates as "HH:MM:SS" and a PostgreSQL time as a string too, never a Date; a malformed one is a
    // miss before the driver parses the bind (PostgreSQL throws QueryFailedError on a bad time)
    return isTimeKey(type, key, driver) ? key : undefined;
  }
  if (type === "date") {
    // TypeORM hydrates a DATE column as "YYYY-MM-DD"; binding new Date(key) would shift the day in a negative-UTC process
    return isCalendarDate(key) ? key : undefined;
  }
  if (DATE_TYPES.includes(type)) {
    const date = new Date(key);
    return Number.isNaN(date.getTime()) ? undefined : date;
  }
  if (UUID_TYPES.includes(type)) {
    // PostgreSQL rejects a malformed uuid as a bind error; answer it as the documented miss before the lookup
    return UUID_KEY.test(key) ? key : undefined;
  }
  if (BOOLEAN_TYPES.includes(type)) {
    if (key === "true" || key === "1") return true;
    if (key === "false" || key === "0") return false;
    return undefined;
  }
  if (column.enum !== undefined && !column.enum.some((value) => String(value) === key)) {
    // PostgreSQL rejects a value outside an enum's labels; answer it as the documented miss before the lookup
    return undefined;
  }
  return key;
};

/**
 * A value `getRouteKey()` can return and a route consumer can serialize. It is narrower than `isScalarValue()`: a
 * route key is never a `Buffer`, and a non-finite number cannot route.
 */
const isRouteKeyValue = (value: unknown): value is string | number | bigint | boolean | Date =>
  typeof value === "string" ||
  typeof value === "bigint" ||
  typeof value === "boolean" ||
  (typeof value === "number" && Number.isFinite(value)) ||
  isValidDate(value);

/**
 * Applies the plain path's column-type rule to a value `transformer.to` returned (docs/v1/database.md › BindableModel).
 * A string is only validated and binds as the transformer returned it, so a `date` / `datetime` / integer string does
 * not become a `Date` (which the driver would serialize in the process timezone); MySQL takes the parsed boolean for a
 * boolean column because a `TINYINT` compares text numerically. A typed value must match the column's class and enum
 * labels. `undefined` is a miss.
 */
const checkRouteKeyType = (
  column: ColumnMetadata,
  value: ScalarValue,
  driver: RouteKeyDriver,
): ScalarValue | undefined => {
  const type = column.type;
  if (typeof value === "string") {
    const converted = convertRouteKey(column, value, driver);
    if (converted === undefined) {
      return undefined;
    }
    // A datetime / timestamp string binds as the transformer returned it, so an impossible day V8 normalizes on
    // parse (`2024-02-30T…`) must be a miss before the database rejects the bind
    if (DATE_TYPES.includes(type) && type !== "date" && !hasRealCalendarDate(value)) {
      return undefined;
    }
    // MySQL stores a boolean as TINYINT and compares a string numerically ('true' is 0), so it takes the boolean
    // the column rule parsed; another driver parses the text bind itself and keeps the transformer's string
    return driver === "mysql" && BOOLEAN_TYPES.includes(type) ? converted : value;
  }
  if (NUMERIC_TYPES.includes(type)) {
    return typeof value === "number" && Number.isSafeInteger(value) ? value : undefined;
  }
  if (DATE_TYPES.includes(type)) {
    return isValidDate(value) ? value : undefined;
  }
  if (BOOLEAN_TYPES.includes(type)) {
    return typeof value === "boolean" ? value : undefined;
  }
  if (UUID_TYPES.includes(type) || TIME_TYPES.includes(type)) {
    // A uuid and a time are strings on the wire: a number or a Date from a transformer is not the column's type
    return undefined;
  }
  if (column.enum !== undefined && !column.enum.some((entry) => String(entry) === String(value))) {
    return undefined;
  }
  return value;
};

/**
 * One scoped lookup condition (H14 #163): the join column of this model's relation to a parent, and the value the
 * parent holds in the column that relation references. Both are read from TypeORM's metadata and the parent
 * instance, never from the request.
 */
interface ScopeCondition {
  readonly property: string;
  readonly value: ScalarValue;
}

/**
 * The conditions a `.scopeBindings()` lookup adds (docs/v1/http.md › Model binding › Scoped bindings, H14 #163): one
 * per parent model in `scope`, from the relation whose target is the parent's class and its owning join column. The
 * child must relate to its immediate parent (the last entry, path order); an earlier parent adds a condition only when
 * exactly one usable relation exists, and is skipped otherwise (each level was already scoped by its own parent).
 * For the immediate parent, more than one usable relation, a relation that is not many-to-one or an owning one-to-one,
 * a relation with no join column, a relation with a composite join column, a relation declared inside an embedded and a
 * parent property that is not loaded are configuration errors (a lookup that silently ignored the parent would read
 * another parent's row, and one that picked a relation would choose a tenant for the app). A relation named `__proto__`
 * is refused for every parent: the where dictionary would read it as its prototype and drop the filter. An earlier
 * parent is transitive: it adds a condition only when it has one usable relation, and is skipped otherwise. A parent
 * key that is `null` references nothing: `undefined`, which the lookup answers as a miss. Every value must be scalar,
 * so it is bound as a parameter and never becomes SQL (a transformer that hydrates an object is refused).
 */
const scopeConditions = (model: typeof Model, metadata: EntityMetadata, scope: Readonly<Record<string, object>>): ScopeCondition[] | undefined => {
  const conditions: ScopeCondition[] = [];
  const properties = new Set<string>();
  const entries = Object.entries(scope);
  const immediate = entries.length - 1;
  for (const [index, [key, parent]] of entries.entries()) {
    if (parent === null || typeof parent !== "object") {
      throw new ModelError(errors.scopeNotModel(metadata.targetName, key, parent));
    }
    const target = (parent as { constructor?: unknown }).constructor;
    const parentName = targetName(target);
    const matching = (metadata.relations ?? []).filter((entry) => {
      // Match the parent's own class, or a scope value that is an instance of the relation's target (a subclass)
      const relationTarget: unknown = entry.inverseEntityMetadata?.target;
      return relationTarget === target || (typeof relationTarget === "function" && parent instanceof relationTarget);
    });
    // Only the side that holds the join column can filter this table: a one-to-many, a many-to-many or a non-owning
    // one-to-one names the parent's table instead. The immediate parent is required; an earlier one is transitive.
    const usable = matching.filter((entry) => entry.isManyToOne === true || entry.isOneToOneOwner === true);
    if (matching.length === 0 || usable.length === 0) {
      if (index === immediate) {
        throw new ModelError(
          matching.length === 0
            ? errors.scopeNoRelation(metadata.targetName, parentName)
            : errors.scopeRelationKind(metadata.targetName, matching[0]!.propertyName),
        );
      }
      continue;
    }
    if (usable.length > 1) {
      // The scope cannot choose one: using the first would let the app's relation order pick the tenant
      if (index === immediate) {
        throw new ModelError(errors.scopeAmbiguous(metadata.targetName, parentName, usable.map((entry) => entry.propertyName)));
      }
      continue;
    }
    const relation = usable[0]!;
    // A relation declared inside an embedded class lives at `embedded.property`: `join.propertyName` drops the
    // embedded path, so the where key TypeORM receives is not a property of the child (it throws
    // EntityPropertyNotFoundError). This PR builds flat joins only; the immediate parent is a configuration error and
    // an earlier one is transitive.
    const embedded = relation.embeddedMetadata?.propertyName;
    if (embedded !== undefined) {
      if (index === immediate) {
        throw new ModelError(errors.scopeEmbedded(metadata.targetName, relation.propertyName, embedded));
      }
      continue;
    }
    // A relation over `(tenantId, code)` filtered by `tenantId` alone is not a scope: two parents that share the first
    // component would answer the same lookup. Refuse it rather than reading another parent's row.
    if ((relation.joinColumns?.length ?? 0) > 1) {
      if (index === immediate) {
        throw new ModelError(errors.scopeComposite(metadata.targetName, relation.propertyName));
      }
      continue;
    }
    const join = relation.joinColumns?.[0];
    const referenced = join?.referencedColumn;
    if (join === undefined || referenced === undefined) {
      throw new ModelError(errors.scopeNoJoinColumn(metadata.targetName, relation.propertyName));
    }
    // A `__proto__` relation (or join column) would become the where dictionary's prototype, dropping the parent
    // filter (fail-open). It is never a usable scope, for the immediate or an earlier parent.
    if (relation.propertyName === "__proto__" || join.propertyName === "__proto__") {
      throw new ModelError(errors.scopeProto(metadata.targetName));
    }
    if (properties.has(join.propertyName)) {
      // Two scope entries resolved to the same relation: the later value would overwrite the earlier in the where. The
      // immediate parent is a configuration error; an earlier one is transitive and skipped.
      if (index === immediate) {
        throw new ModelError(errors.scopeDuplicate(metadata.targetName, relation.propertyName));
      }
      continue;
    }
    let value: unknown;
    try {
      value = (parent as Record<string, unknown>)[referenced.propertyName];
    } catch {
      // A getter that throws (a hostile Proxy, a computed property) is a configuration error, never SQL text
      throw new ModelError(errors.scopeUnreadable(metadata.targetName, parentName, referenced.propertyName));
    }
    if (value === undefined) {
      throw new ModelError(errors.scopeNotLoaded(metadata.targetName, parentName, referenced.propertyName));
    }
    // A null parent key references no row: no child can match, which is a miss (never `= NULL`, never a dropped filter)
    if (value === null) {
      return undefined;
    }
    // A transformer hydrates the parent value, so the referenced column's to() converts it back before it is bound (as
    // the route key does); a throwing to() is a configuration error, never SQL text
    let bound: unknown = value;
    if (referenced.transformer !== undefined) {
      try {
        bound = transformTo(referenced.transformer, value);
      } catch {
        throw new ModelError(errors.scopeTransformer(metadata.targetName, relation.propertyName));
      }
    }
    if (!isScalarValue(bound)) {
      throw new ModelError(errors.scopeNotScalar(parentName, referenced.propertyName, bound));
    }
    properties.add(join.propertyName);
    conditions.push({ property: join.propertyName, value: bound });
  }
  return conditions;
};

/** A class name for a diagnostic, never trusting a hostile function (a Proxy's `get` can throw). */
const targetName = (target: unknown): string => {
  try {
    const name = (target as { name?: unknown }).name;
    return typeof name === "string" && name !== "" ? name : "the parent model";
  } catch {
    return "the parent model";
  }
};

/**
 * The scoped conditions as `Raw` find operators: each value is a named parameter, so the driver binds it as one value
 * and no parent value (a string with quotes, an object a hostile transformer hydrated) can become SQL text.
 */
const scopeWhere = (conditions: readonly ScopeCondition[]): Record<string, ReturnType<typeof Raw>> => {
  // Null prototype: every condition becomes an own data property, so a `__proto__` key can never be lost to the
  // prototype setter. `scopeConditions` refuses such a relation, and this keeps the writer fail-closed anyway.
  const where: Record<string, ReturnType<typeof Raw>> = Object.create(null);
  conditions.forEach((condition, index) => {
    where[condition.property] = Raw((aliasPath) => `${aliasPath} = :scope${index}`, { [`scope${index}`]: condition.value });
  });
  return where;
};

/**
 * The route-key where clause, plus the scoped conditions (H14 #163): the route key goes through the same `Raw` form, so
 * a transformed key hydrates the same shape as a plain one.
 */
const routeKeyWhere = (column: ColumnMetadata, value: ScalarValue, conditions: readonly ScopeCondition[]): Record<string, unknown> => ({
  ...lookupColumnValueMap(column, Raw((aliasPath) => `${aliasPath} = :routeKey`, { routeKey: value })),
  ...scopeWhere(conditions),
});

/**
 * Looks the model up by an already converted route key through `findOne`, so a transformed key (and a plain SQL
 * Server `time` key, which the driver's `Time` parameter rejects) hydrates the same shape as a plain key: eager
 * relations and the single row (TypeORM's `take: 1`). The `raw` operator carries the value as a named parameter.
 * TypeORM 0.3.26 applies `transformer.to` to a find operator's value, but a `Raw` built from a generator has an
 * empty value list, so the column's transformer does not run a second time (Model › findByRouteKey).
 */
const findOneByRouteKey = <T extends BaseEntity>(
  model: ModelClass<T>,
  column: ColumnMetadata,
  value: ScalarValue,
  conditions: readonly ScopeCondition[] = [],
): Promise<T | null> => {
  const options = {
    // The alias path comes from the entity metadata and TypeORM's query alias, never from the caller's path string
    where: routeKeyWhere(column, value, conditions),
  } as FindOneOptions<BaseEntity>;
  return model.findOne(options) as Promise<T | null>;
};

/**
 * The credential value of one write: a `Hash.trusted()` value is stored as it is, every other value is hashed with
 * `Hash.makeAsync()` (scrypt on the libuv pool), even a string that looks like a hash, so request input never chooses
 * the stored credential. The facade call keeps a custom Hasher's async fallback.
 */
const castPassword = async (model: string, key: string, value: unknown): Promise<string> => {
  if (isTrustedHash(value)) return value.hash;
  if (typeof value !== "string") {
    throw new TypeError(
      `[@laratype/database] ${model} credential cast: "${key}" takes a string or Hash.trusted(hash), got ${valueType(value)}`,
    );
  }
  return Hash.makeAsync(value);
};

const cast = async (model: string, input: Record<string, any>, passwordField: string): Promise<Record<string, any>> => {
  const result: Record<string, any> = {};
  for (const key in input) {
    const value = input[key];
    // A TrustedHash only means something for the credential column; anywhere else it would reach TypeORM as an object
    if (key !== passwordField && isTrustedHash(value)) {
      throw new TypeError(
        `[@laratype/database] ${model} credential cast: Hash.trusted() is only for the "${passwordField}" column, not "${key}"`,
      );
    }
    result[key] = key === passwordField ? await castPassword(model, key, value) : value;
  }
  return result;
}

/** The diagnostic of a credential key in a findOneBy() where: a salted hash never matches, so the lookup is refused. */
const passwordLookup =
  "[@laratype/database] findOneBy() cannot look a user up by password: look the user up without it, then check the password with Hash.check()";

/** A lookup that names a nested entity without a full primary key is refused before the query. */
const nestedEntityKeyOnly =
  "[@laratype/database] findOneBy() takes a nested entity only by its primary key: save or load it first";

/** A where that sets no condition at all is refused: TypeORM builds no WHERE and matches any row. */
const emptyWhere =
  "[@laratype/database] findOneBy() takes at least one condition: an empty where matches any row; "
  + "leave the filter out of find(), findAndCount(), count() or exists() to read all rows";

/** A null or undefined where value is refused: TypeORM skips it. */
const nullWhere = (path: string, value: null | undefined): string =>
  `[@laratype/database] findOneBy() cannot filter "${path}" with ${value === null ? "null" : "undefined"}: write IsNull() for SQL NULL`;

/** A where array element that is not a where object is refused: TypeORM would skip it. */
const whereNotObject = (path: string, value: unknown): string =>
  `[@laratype/database] findOneBy() takes a where object${path === "" ? "" : ` at "${path}"`}, got ${valueType(value)}`;

/** A primitive or value-type object on a relation key is refused. */
const relationNotWhere = (path: string): string => {
  const key = path.includes(".") ? path.slice(path.lastIndexOf(".") + 1) : path;
  return `[@laratype/database] findOneBy(): "${path}" is a relation: pass an entity, a plain object or a FindOperator, for example \`{ ${key}: { id: 1 } }\``;
};

/** An operator on a relation compares the join column, so it can only bind the related row's single key leaf. */
const relationOperatorKeyOnly = (path: string): string =>
  `[@laratype/database] findOneBy(): a FindOperator on "${path}" takes the related row's primary key, not a where object`;

/** The deepest where container chain the rewrite accepts; beyond it the query is refused, never a stack overflow. */
const MAX_WHERE_DEPTH = 32;

/** The deepest nested relation chain the rewrite accepts, separate from the container cap. */
const MAX_RELATION_DEPTH = 8;

/** The most containers one rewrite accepts; a shared sub-where would otherwise expand on every use. */
const MAX_WHERE_NODES = 10_000;

const whereTooDeep =
  `[@laratype/database] findOneBy() cannot rewrite a where nested deeper than ${MAX_WHERE_DEPTH} levels`;

const whereRelationTooDeep =
  `[@laratype/database] findOneBy() cannot rewrite a where nested deeper than ${MAX_RELATION_DEPTH} relation levels`;

const whereTooLarge =
  `[@laratype/database] findOneBy() cannot rewrite a where with more than ${MAX_WHERE_NODES} objects: a shared where must not expand exponentially`;

const cyclicWhere =
  "[@laratype/database] findOneBy() cannot rewrite a cyclic where: a where object cannot contain itself";

/** The diagnostic when an entity instance is used as a plain column value; it is never a valid one. */
const columnNotEntity = (key: string): string =>
  `[@laratype/database] findOneBy(): \`${key}\` is a column, not a relation: pass the key value, not an entity`;

/** The diagnostic when a non-primitive value reaches a plain scalar column (no transformer, not json). */
const columnNotPrimitive = (key: string): string =>
  `[@laratype/database] findOneBy(): \`${key}\` is a column, not a relation: pass the column value, not an object`;

/** The counters of one rewrite: the ancestor chain for a cycle, the containers it added, and how many it visited. */
interface WhereState {
  readonly seen: WeakSet<object>;
  /** A json column value, or an accepted transformer value, passed through untouched: one condition, not a container. */
  readonly leaves: WeakSet<object>;
  /** How many containers the rewrite has visited so far, against the node budget. */
  nodes: number;
  /** Finder where fragments refuse the reserved Raw() parameter names; writes check them in their own compiler. */
  readonly checkRawParameters?: boolean;
  /** A where built by an id lookup from already checked ids: its own branches do not count against the caller budget. */
  readonly internal?: boolean;
}

/** Where objects built by the id lookups from caller ids; only those are exempt from the caller node budget. */
const internalLookupWheres = new WeakSet<object>();

/**
 * Refuses a finder where's Raw() parameters whose names TypeORM or the write compiler also uses
 * (`discriminatorColumnValues`, `__proto__`). The walk is bounded by the where depth cap and visits each operator once.
 */
const checkOperatorRawParameters = (operator: FindOperator<unknown>, state: WhereState): void => {
  if (state.checkRawParameters !== true) return;
  const seen = new WeakSet<object>();
  const visit = (current: FindOperator<unknown>, depth: number): void => {
    if (depth > MAX_WHERE_DEPTH) throw new Error(whereTooDeep);
    if (seen.has(current)) return;
    seen.add(current);
    for (const name of rawParameterNames(current.objectLiteralParameters)) {
      if (isReservedRawParameter(name, false)) throw new Error(errors.finderRawParameter(name));
    }
    const child = current.child;
    if (child !== undefined) {
      visit(child, depth + 1);
      return;
    }
    const value = current.value;
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index += 1) {
        const element = value[index];
        if (element instanceof FindOperator) visit(element, depth + 1);
      }
    }
  };
  visit(operator, 0);
};

/**
 * Counts a container before it is walked. The depth cap bounds one chain; this bounds a shared sub-where, which is
 * rewritten once per use and could otherwise expand exponentially while staying under the depth cap.
 */
const enterWhereNode = (state: WhereState): void => {
  if (state.internal === true) return;
  state.nodes += 1;
  if (state.nodes > MAX_WHERE_NODES) throw new Error(whereTooLarge);
};

/**
 * A value a plain column takes: a scalar (`where()`'s rule), or a `Uint8Array` on a binary column. Every other view
 * is refused: mysql2 binds a `Uint16Array`, the other typed arrays and a `DataView` as text, never as binary.
 */
const isColumnLeaf = (value: unknown, column: ColumnMetadata): boolean =>
  isScalarValue(value) || (value instanceof Uint8Array && isBinaryColumn(column));

/** Throws the documented diagnostic for a value that failed `fitColumnValue()` / `fitColumnDatabaseValue()`. */
const throwColumnFit = (fit: Extract<ReturnType<typeof fitColumnValue>, { ok: false }>, column: ColumnMetadata, path: string, key: string): never => {
  if (fit.reason === "non-scalar") {
    if (column.transformer !== undefined) throw withColumnValueType(new Error(errors.transformerNotScalar(path, fit.value)));
    throw new Error(columnNotPrimitive(key));
  }
  throw withColumnValueType(new Error(errors.columnType(path, fit.reason, fit.value)));
};

/**
 * Applies the A10 column-value rule to one leaf of findOneBy() (docs/v1/database.md › Model): a scalar must fit the
 * column's type, a transformer's result must fit the database type, and a non-scalar result on a non-json column is
 * refused. The original value is never replaced: TypeORM applies `transformer.to` once when it builds the query.
 */
const assertColumnFits = (value: unknown, column: ColumnMetadata, path: string, key: string): void => {
  const fit = fitColumnValue(value, column);
  if (!fit.ok) throwColumnFit(fit, column, path, key);
};

/** Whether the value's class is registered as an entity in the DataSource (or it is a BaseEntity). */
const isEntityInstance = (value: object, metadata: EntityMetadata): boolean => {
  if (value instanceof BaseEntity) return true;
  const constructor = Object.getPrototypeOf(value)?.constructor as unknown;
  return metadata.connection.entityMetadatas.some((entity) => entity.target === constructor);
};

/**
 * Checks a value on a column key read-only: an own or inherited-enumerable credential key at any level refuses, but the
 * value itself is never rebuilt, so a typed array, DataView, Map, Set, Date, Buffer or library value keeps its identity.
 * Relation and embedded rules are deliberately not applied here: the value is a column value, not a where container.
 * The walk shares the rewrite's node budget, so a shared JSON value cannot expand on every use.
 */
const assertNoCredential = (
  value: unknown,
  credentialField: string,
  state: WhereState,
  depth: number,
): void => {
  if (value === null || typeof value !== "object") return;
  if (depth > MAX_WHERE_DEPTH) throw new Error(whereTooDeep);
  if (value instanceof FindOperator || value instanceof Date) return;
  // An own credential key refuses a view too: a typed array or Buffer can carry an expando property.
  if (Object.prototype.hasOwnProperty.call(value, credentialField)) throw new Error(passwordLookup);
  // A view carries no indexed credential key (a typed array has only its indices, a DataView none), so it returns
  // before the for...in walk. ArrayBuffer.isView covers a typed array, a DataView and a Buffer.
  if (ArrayBuffer.isView(value)) return;
  if (state.seen.has(value)) throw new Error(cyclicWhere);
  enterWhereNode(state);
  state.seen.add(value);
  try {
    for (const key in value) {
      if (key === credentialField) throw new Error(passwordLookup);
      assertNoCredential((value as Record<string, unknown>)[key], credentialField, state, depth + 1);
    }
  } finally {
    state.seen.delete(value);
  }
};

/** Whether a value is a primary-key leaf: a string, a finite number or a bigint (never a boolean or an object). */
const isKeyLeaf = (value: unknown): value is string | number | bigint =>
  typeof value === "string"
  || typeof value === "bigint"
  || (typeof value === "number" && Number.isFinite(value));

/** A plain object: an object literal or a null-prototype map, never an entity, a Date, a Buffer or a FindOperator. */
const isPlainObject = (value: object): boolean => {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/** The credential column of a metadata's target: a Model's own `passwordField`, otherwise the default. */
const passwordFieldOf = (metadata: EntityMetadata): string => {
  const target = metadata.target;
  if (typeof target !== "function" || !(target === Model || target.prototype instanceof Model)) return "password";
  const field = (target as typeof Model).passwordField;
  return typeof field === "string" ? field : "password";
};

/**
 * A fresh id map for a nested entity, or `undefined` when its primary key is missing or partial. Every primary column
 * must hold a primitive leaf; a null, undefined, NaN, Infinity, boolean, object or array makes the whole map unusable,
 * so a partial filter is never passed through.
 */
const entityIdMap = (metadata: EntityMetadata, entity: object): Record<string, unknown> | undefined => {
  for (const column of metadata.primaryColumns) {
    if (!isKeyLeaf(column.getEntityValue(entity))) return undefined;
  }
  const id = metadata.getEntityIdMap(entity);
  if (id === undefined) return undefined;
  const copy = (map: object): Record<string, unknown> | undefined => {
    const result: Record<string, unknown> = Object.create(null);
    let leaves = 0;
    for (const key of Object.keys(map)) {
      const value = (map as Record<string, unknown>)[key];
      if (value !== null && typeof value === "object") {
        if (Array.isArray(value) || !isPlainObject(value)) return undefined;
        const nested = copy(value);
        if (nested === undefined) return undefined;
        result[key] = nested;
        leaves += 1;
      } else if (isKeyLeaf(value)) {
        result[key] = value;
        leaves += 1;
      } else {
        return undefined;
      }
    }
    return leaves > 0 ? result : undefined;
  };
  return copy(id);
};

/** Whether a rewritten relation where has a leaf TypeORM will not skip: null and undefined are skipped, a FindOperator is set. */
const hasSetCondition = (where: unknown, leaves: WeakSet<object>): boolean => {
  if (where === null || where === undefined) return false;
  if (typeof where === "object" && leaves.has(where)) return true;
  if (Array.isArray(where)) return where.some((entry) => hasSetCondition(entry, leaves));
  if (typeof where !== "object") return true;
  if (!isPlainObject(where)) return true;
  return Object.keys(where).some((key) => hasSetCondition((where as Record<string, unknown>)[key], leaves));
};

/** A relation's metadata, derived from the lookup the rewrite already uses. */
type WhereRelation = NonNullable<ReturnType<EntityMetadata["findRelationWithPropertyPath"]>>;

/**
 * The single scalar value an operator on a relation compares: the related row's key. `undefined` when the key is
 * missing, partial, or composite (an operator binds one join column, so a composite key needs a where object).
 */
const operatorKeyLeaf = (metadata: EntityMetadata, value: object): unknown => {
  if (metadata.primaryColumns.length !== 1) return undefined;
  const id = entityIdMap(metadata, value);
  if (id === undefined) return undefined;
  const keys = Object.keys(id);
  if (keys.length !== 1) return undefined;
  const leaf = id[keys[0]!];
  return isKeyLeaf(leaf) ? leaf : undefined;
};

/** Whether a plain operator value names only the related row's primary-key properties, with no other column. */
const hasOnlyPrimaryKeys = (metadata: EntityMetadata, value: object): boolean =>
  Object.keys(value).every((key) =>
    metadata.primaryColumns.some((column) => column.propertyName === key || column.propertyPath === key),
  );

/** Rebuilds a FindOperator with a rewritten value, keeping its type, flags, SQL generator and object-literal parameters. */
const operatorWithValue = (operator: FindOperator<unknown>, value: unknown): FindOperator<unknown> =>
  new FindOperator(
    operator.type,
    value,
    operator.useParameter,
    operator.multipleParameters,
    operator.getSql,
    operator.objectLiteralParameters,
  );

/** Whether an operator's value is a list of operators (`And` / `Or`), not a list of column values. */
const isOperatorGroup = (operator: FindOperator<unknown>): boolean =>
  operator.type === "and" || operator.type === "or";

/** Operators whose value is an array of leaves even though TypeORM does not mark them `multipleParameters`. */
const ARRAY_OPERATOR_TYPES: ReadonlySet<string> = new Set([
  "any",
  "arrayContains",
  "arrayContainedBy",
  "arrayOverlap",
]);

/** The comparison operators TypeORM turns into a row count on a to-many relation. */
const COUNT_OPERATOR_TYPES: ReadonlySet<string> = new Set([
  "lessThan",
  "lessThanOrEqual",
  "moreThan",
  "moreThanOrEqual",
]);

/** Whether a relation is to-many: TypeORM reads a comparison operator on it as a row count, never as a join column. */
const isToManyRelation = (relation: WhereRelation): boolean =>
  relation.isOneToMany || relation.isManyToMany;

/** Whether the relation's join column references the related row's single primary key. */
const referencesSinglePrimaryKey = (relation: WhereRelation): boolean => {
  const primary = relation.inverseEntityMetadata.primaryColumns;
  const join = relation.joinColumns;
  return primary.length === 1 && join.length === 1 && join[0]?.referencedColumn === primary[0];
};

/** The column a relation's single join column references, when the relation has exactly one join column. */
const relationReferencedColumn = (relation: WhereRelation): ColumnMetadata | undefined => {
  const join = relation.joinColumns.length === 1 ? relation.joinColumns[0] : undefined;
  return join?.referencedColumn;
};

/**
 * Resolves a scalar operator value on a relation key (A10 #464): a row-count operator on a to-many relation takes a
 * safe integer only; otherwise the value is compared with the join column, so the referenced column's transformer
 * (when present) is applied once and the rewritten operator binds that exact transformed value, checked against the
 * database type without applying the transformer again.
 */
const resolveRelationScalar = (
  value: unknown,
  relation: WhereRelation,
  label: string,
  counted: boolean,
): unknown => {
  if (counted) {
    if (typeof value !== "number" || !Number.isSafeInteger(value)) throw new Error(errors.rowCount(label, value));
    return value;
  }
  const referenced = relationReferencedColumn(relation);
  if (referenced === undefined) return value;
  const transformed = referenced.transformer === undefined
    ? value
    : transformTo(referenced.transformer, value);
  const fit = fitColumnDatabaseValue(transformed, referenced);
  if (!fit.ok) {
    if (fit.reason === "non-scalar") {
      if (referenced.transformer !== undefined) throw withColumnValueType(new Error(errors.transformerNotScalar(label, fit.value)));
      throw new Error(relationNotWhere(label));
    }
    throw withColumnValueType(new Error(errors.columnType(label, fit.reason, fit.value)));
  }
  return transformed;
};

/**
 * Rewrites one value inside a FindOperator on a relation key: an entity, or an operator's plain key object, becomes the
 * key leaf TypeORM binds to the join column; a nested operator is rewritten; a plain where object with anything but the
 * key is refused, because an operator compares one column and cannot join the related row. An entity or key object is
 * refused when the join column does not reference the single primary key (it would bind the primary key to another
 * column) or when a to-many comparison operator would count rows instead. A scalar is checked against the referenced
 * column's type (or is a safe integer for a row-count operator); a view stays only when it is a `Uint8Array` and the
 * relation's single join column references a binary column.
 */
const rewriteRelationOperatorValue = (
  value: unknown,
  relation: WhereRelation,
  state: WhereState,
  depth: number,
  relationDepth: number,
  label: string,
  refusesKey: boolean,
  counted: boolean,
): unknown => {
  if (depth > MAX_WHERE_DEPTH) throw new Error(whereTooDeep);
  const metadata = relation.inverseEntityMetadata;
  if (value === null || value === undefined) throw new Error(nullWhere(label, value));
  if (value instanceof FindOperator) {
    return rewriteRelationOperator(value, relation, state, depth + 1, relationDepth, label, counted);
  }
  if (typeof value !== "object") {
    return resolveRelationScalar(value, relation, label, counted);
  }
  if (isEntityInstance(value, metadata)) {
    if (refusesKey || !referencesSinglePrimaryKey(relation)) throw new Error(relationOperatorKeyOnly(label));
    const key = operatorKeyLeaf(metadata, value);
    if (key === undefined) {
      throw new Error(metadata.primaryColumns.length === 1 ? nestedEntityKeyOnly : relationOperatorKeyOnly(label));
    }
    return resolveRelationScalar(key, relation, label, counted);
  }
  if (isPlainObject(value)) {
    if (refusesKey || !referencesSinglePrimaryKey(relation)) throw new Error(relationOperatorKeyOnly(label));
    const rewritten = rewriteWhere(value, metadata, state, depth + 1, "", label, relationDepth, true);
    if (!hasSetCondition(rewritten, state.leaves) || !hasOnlyPrimaryKeys(metadata, value)) {
      throw new Error(relationOperatorKeyOnly(label));
    }
    const key = typeof rewritten === "object" && rewritten !== null
      ? operatorKeyLeaf(metadata, rewritten)
      : undefined;
    if (key === undefined) throw new Error(relationOperatorKeyOnly(label));
    return resolveRelationScalar(key, relation, label, counted);
  }
  if (value instanceof Date || Buffer.isBuffer(value)) {
    return resolveRelationScalar(value, relation, label, counted);
  }
  if (ArrayBuffer.isView(value)) {
    if (counted) throw new Error(errors.rowCount(label, value));
    const referenced = relationReferencedColumn(relation);
    if (value instanceof Uint8Array && referenced !== undefined && isBinaryColumn(referenced)) return value;
    throw new Error(relationNotWhere(label));
  }
  throw new Error(relationNotWhere(label));
};

/**
 * Rewrites a FindOperator on a relation key by its value: `In([user])`, `Not(user)`, `Equal(user)`, `Between(a, b)` and
 * `And` / `Or` groups. An operator with no parameter (`IsNull()`, `IsNotNull()`, `Raw()`) is kept as the developer wrote
 * it, and so is an operator whose values are already scalars. A multi-value operator with a non-array value is refused,
 * and a comparison operator on a to-many relation refuses an entity or key object and takes a safe integer only.
 */
const rewriteRelationOperator = (
  operator: FindOperator<unknown>,
  relation: WhereRelation,
  state: WhereState,
  depth: number,
  relationDepth: number,
  label: string,
  counted = false,
): FindOperator<unknown> => {
  if (depth > MAX_WHERE_DEPTH) throw new Error(whereTooDeep);
  enterWhereNode(state);
  const nextCounted = counted || (isToManyRelation(relation) && COUNT_OPERATOR_TYPES.has(operator.type));
  const child = operator.child;
  if (child !== undefined) {
    const rewritten = rewriteRelationOperator(child, relation, state, depth + 1, relationDepth, label, nextCounted);
    return rewritten === child ? operator : operatorWithValue(operator, rewritten);
  }
  if (!operator.useParameter) return operator;
  const value = operator.value;
  if (value === null || value === undefined) throw new Error(nullWhere(label, value));
  if (operator.multipleParameters || Array.isArray(value)) {
    if (!Array.isArray(value)) throw new Error(relationNotWhere(label));
    let changed = false;
    const rewritten = new Array<unknown>(value.length);
    for (let index = 0; index < value.length; index += 1) {
      rewritten[index] = rewriteRelationOperatorValue(
        value[index],
        relation,
        state,
        depth + 1,
        relationDepth,
        label,
        nextCounted,
        nextCounted,
      );
      if (rewritten[index] !== value[index]) changed = true;
    }
    return changed ? operatorWithValue(operator, rewritten) : operator;
  }
  const rewritten = rewriteRelationOperatorValue(
    value,
    relation,
    state,
    depth + 1,
    relationDepth,
    label,
    nextCounted,
    nextCounted,
  );
  return rewritten === value ? operator : operatorWithValue(operator, rewritten);
};

/** Internal `IS NULL` raw operators are SQL leaves, not caller Raw() fragments, so writes do not add extra parentheses. */
const internalRawOperators = new WeakSet<object>();

const isNullRawOperator = (): FindOperator<unknown> => {
  const operator = Raw((aliasPath) => `${aliasPath} IS NULL`);
  internalRawOperators.add(operator);
  return operator;
};

/**
 * Rewrites a FindOperator on a plain scalar column: an operator with no parameter (`IsNull()`, `Raw()`) passes, `And` /
 * `Or` keep their operator lists, a multi-value or array operator checks each element by the column value rule and null
 * rules, and every other value must fit the column's type. A transformer column checks `transformer.to`'s result and
 * returns a copy so TypeORM's in-place `transformValue` never mutates the caller's operator; `And` / `Or` and
 * `Raw(sql)` are refused there, `IsNull()` becomes an `IS NULL` raw condition, and an array-valued operator applies
 * `to` once to the whole array (or per element only when the operator has multiple parameters), then checks each
 * element of the transformed array against the database type. Every visited operator counts against the node budget,
 * before any early return.
 */
const rewriteColumnOperator = (
  operator: FindOperator<unknown>,
  column: ColumnMetadata,
  key: string,
  label: string,
  state: WhereState,
  depth: number,
): FindOperator<unknown> => {
  if (depth > MAX_WHERE_DEPTH) throw new Error(whereTooDeep);
  enterWhereNode(state);
  const transformer = column.transformer;
  if (transformer !== undefined) {
    if (isOperatorGroup(operator)) throw new Error(errors.transformerGroup(label));
    if (operator.type === "raw" && operator.getSql === undefined) throw new Error(errors.transformerRaw(label));
    if (operator.type === "isNull") return isNullRawOperator();
  }
  const copyForTypeORM = (value: unknown): FindOperator<unknown> =>
    transformer === undefined ? operator : operatorWithValue(operator, value);
  // The child runs first: Not() delegates useParameter to its child, so Not(IsNull()) and Not(Raw(sql)) must reach the
  // child before any early return (A10 #464).
  const child = operator.child;
  if (child !== undefined) {
    const rewrittenChild = rewriteColumnOperator(child, column, key, label, state, depth + 1);
    return transformer === undefined ? operator : operatorWithValue(operator, rewrittenChild);
  }
  if (!operator.useParameter) return copyForTypeORM(operator.value);
  const value = operator.value;
  if (value === null || value === undefined) throw new Error(nullWhere(label, value));
  if (operator.multipleParameters || ARRAY_OPERATOR_TYPES.has(operator.type)) {
    if (!Array.isArray(value)) throw new Error(columnNotPrimitive(key));
    for (let index = 0; index < value.length; index += 1) {
      const element = value[index];
      if (element instanceof FindOperator) {
        if (!isOperatorGroup(operator)) throw new Error(columnNotPrimitive(key));
        rewriteColumnOperator(element, column, key, label, state, depth + 1);
        continue;
      }
      if (element === null || element === undefined) throw new Error(nullWhere(label, element));
      if (transformer === undefined || operator.multipleParameters) {
        assertColumnFits(element, column, label, key);
      }
    }
    if (transformer !== undefined && !operator.multipleParameters) {
      const transformed = transformTo(transformer, value);
      if (!Array.isArray(transformed)) throw withColumnValueType(new Error(errors.transformerArray(label, transformed)));
      for (let index = 0; index < transformed.length; index += 1) {
        const element = transformed[index];
        if (element === null || element === undefined) throw new Error(nullWhere(label, element));
        const fit = fitColumnDatabaseValue(element, column);
        if (!fit.ok) throwColumnFit(fit, column, label, key);
      }
    }
    return copyForTypeORM(value);
  }
  if (value === null || value === undefined) throw new Error(nullWhere(label, value));
  assertColumnFits(value, column, label, key);
  return copyForTypeORM(value);
};

/**
 * Rewrites a FindOperator on a json column that has a transformer (A10 #464): TypeORM runs the same `transformValue`
 * there, so the transformer operator rules apply (And / Or and Raw(sql) are refused, IsNull() becomes an IS NULL raw
 * condition, Not() handles its child first, and TypeORM receives a copy so the caller's operator is never mutated).
 * Json owns its values: values, arrays and objects are never type-checked or walked, and `to()` runs once per query
 * from TypeORM's own transform on that copy.
 */
const rewriteTransformedJsonOperator = (
  operator: FindOperator<unknown>,
  label: string,
  state: WhereState,
  depth: number,
): FindOperator<unknown> => {
  if (depth > MAX_WHERE_DEPTH) throw new Error(whereTooDeep);
  enterWhereNode(state);
  if (isOperatorGroup(operator)) throw new Error(errors.transformerGroup(label));
  if (operator.type === "raw" && operator.getSql === undefined) throw new Error(errors.transformerRaw(label));
  if (operator.type === "isNull") return isNullRawOperator();
  const child = operator.child;
  if (child !== undefined) {
    return operatorWithValue(operator, rewriteTransformedJsonOperator(child, label, state, depth + 1));
  }
  return operatorWithValue(operator, operator.value);
};

/**
 * Counts a FindOperator graph on a json column against the node budget without walking its values (A10 #464): nested
 * operators in `And` / `Or` or a child operator count, while data values, arrays and objects are left as they are.
 */
const countColumnOperator = (operator: FindOperator<unknown>, state: WhereState, depth: number): void => {
  if (depth > MAX_WHERE_DEPTH) throw new Error(whereTooDeep);
  enterWhereNode(state);
  if (!operator.useParameter) return;
  const child = operator.child;
  if (child !== undefined) {
    countColumnOperator(child, state, depth + 1);
    return;
  }
  const value = operator.value;
  if (!Array.isArray(value)) return;
  for (let index = 0; index < value.length; index += 1) {
    const element = value[index];
    if (element instanceof FindOperator) countColumnOperator(element, state, depth + 1);
  }
};

/**
 * Rewrites one element of a relation array, or the relation value itself: an entity becomes its primary-key map, a
 * plain object is a nested where with the target's metadata, a FindOperator follows its own rule. A nested array is
 * refused (TypeORM would read it as another OR level, never as an entity or key object); a primitive, Date, Buffer or
 * any other object is refused too.
 */
const rewriteRelationElement = (
  value: unknown,
  relation: WhereRelation,
  state: WhereState,
  depth: number,
  relationDepth: number,
  label: string,
): unknown => {
  if (Array.isArray(value)) throw new Error(relationNotWhere(label));
  if (value === null || value === undefined) throw new Error(nullWhere(label, value));
  if (value instanceof FindOperator) {
    return rewriteRelationOperator(value, relation, state, depth, relationDepth, label);
  }
  if (typeof value !== "object") throw new Error(relationNotWhere(label));
  if (isPlainObject(value)) {
    const rewritten = rewriteWhere(value, relation.inverseEntityMetadata, state, depth, "", label, relationDepth);
    if (!hasSetCondition(rewritten, state.leaves)) throw new Error(nestedEntityKeyOnly);
    return rewritten;
  }
  if (isEntityInstance(value, relation.inverseEntityMetadata)) {
    const id = entityIdMap(relation.inverseEntityMetadata, value);
    if (id === undefined) throw new Error(nestedEntityKeyOnly);
    return id;
  }
  throw new Error(relationNotWhere(label));
};

/**
 * Rewrites the value on a relation key (docs/v1/database.md › Model): a dense array is TypeORM's OR over its elements,
 * and every element must set a condition. A FindOperator inside a relation array is refused with its own diagnostic
 * pointing to the relation key itself; the array walk is index-based, so a hole is refused as undefined instead of
 * being skipped by `map` / `some`.
 */
const rewriteRelationValue = (
  value: unknown,
  relation: WhereRelation,
  state: WhereState,
  depth: number,
  relationDepth: number,
  label: string,
): unknown => {
  if (!Array.isArray(value)) {
    if (value instanceof FindOperator) checkOperatorRawParameters(value, state);
    return rewriteRelationElement(value, relation, state, depth, relationDepth, label);
  }
  if (value.length === 0) throw new Error(nestedEntityKeyOnly);
  const rewritten = new Array<unknown>(value.length);
  for (let index = 0; index < value.length; index += 1) {
    const element = value[index];
    if (element instanceof FindOperator) {
      checkOperatorRawParameters(element, state);
      throw new Error(errors.relationArrayOperator(label));
    }
    rewritten[index] = rewriteRelationElement(element, relation, state, depth + 1, relationDepth, label);
  }
  for (let index = 0; index < rewritten.length; index += 1) {
    if (!hasSetCondition(rewritten[index], state.leaves)) throw new Error(nestedEntityKeyOnly);
  }
  return rewritten;
};

/**
 * Rewrites an embedded property's value. An embedded is a where container, so every entry must be an object; a null or
 * undefined leaf is refused by the null rule, a primitive or value-type object is refused like a non-object where, and
 * a class-instance container is walked like a plain one.
 */
const rewriteEmbeddedValue = (
  value: unknown,
  metadata: EntityMetadata,
  state: WhereState,
  depth: number,
  relationDepth: number,
  path: string,
  label: string,
): unknown => {
  const isContainer = (entry: unknown): entry is object =>
    entry !== null
    && typeof entry === "object"
    && !(entry instanceof FindOperator)
    && !(entry instanceof Date)
    && !Buffer.isBuffer(entry)
    && !ArrayBuffer.isView(entry)
    && !isEntityInstance(entry, metadata);
  if (Array.isArray(value)) {
    const rewritten = new Array<unknown>(value.length);
    for (let index = 0; index < value.length; index += 1) {
      const entry = value[index];
      if (entry === null || entry === undefined) throw new Error(nullWhere(label, entry));
      if (!isContainer(entry)) throw new Error(whereNotObject(label, entry));
      rewritten[index] = rewriteWhere(entry, metadata, state, depth + 2, path, label, relationDepth);
    }
    return rewritten;
  }
  if (value === null || value === undefined) throw new Error(nullWhere(label, value));
  if (!isContainer(value)) throw new Error(whereNotObject(label, value));
  return rewriteWhere(value, metadata, state, depth + 1, path, label, relationDepth);
};

/**
 * Rewrites a finder's where into a new value before any query (docs/v1/database.md › Model): findOneBy() and every
 * inherited finder that takes a where share this rewrite (A10 #464). A nested entity becomes its primary-key map, a
 * relation value must be an entity, a plain object, a FindOperator or a dense array of those, a scalar must fit its
 * column type, and a credential key in a plain where object is refused with the existing diagnostic. The caller's
 * object is never mutated. A null or undefined value at any level is refused, because TypeORM skips it. The `seen`
 * set holds only the ancestors of the current object, so a real cycle throws; a shared
 * sub-object is rewritten for each use, bounded by the node budget. The `depth` counts containers (the root where is
 * 1) up to 32, and nested relations have their own cap of 8 levels, so a hostile chain cannot overflow the stack; the
 * budget makes the total work linear in the caller's input.
 */
const rewriteWhere = (
  where: unknown,
  metadata: EntityMetadata,
  state: WhereState,
  depth: number,
  prefix: string,
  label: string,
  relationDepth: number,
  skipColumnChecks = false,
): unknown => {
  if (depth > MAX_WHERE_DEPTH) throw new Error(whereTooDeep);
  if (relationDepth > MAX_RELATION_DEPTH) throw new Error(whereRelationTooDeep);
  enterWhereNode(state);
  if (state.seen.has(where as object)) throw new Error(cyclicWhere);
  state.seen.add(where as object);
  try {
    if (Array.isArray(where)) {
      // A where array is TypeORM's OR: every branch must be a where object that sets a condition.
      if (where.length === 0) throw new Error(emptyWhere);
      const rewritten = new Array<unknown>(where.length);
      for (let index = 0; index < where.length; index += 1) {
        const entry = where[index];
        const branchLabel = label === "" ? `[${index}]` : `${label}[${index}]`;
        if (entry === null || entry === undefined) throw new Error(nullWhere(branchLabel, entry));
        if (typeof entry !== "object" || Array.isArray(entry) || entry instanceof FindOperator
          || entry instanceof Date || Buffer.isBuffer(entry) || ArrayBuffer.isView(entry)) {
          throw new Error(whereNotObject(branchLabel, entry));
        }
        const branch = rewriteWhere(entry, metadata, state, depth + 1, prefix, branchLabel, relationDepth, skipColumnChecks);
        if (!hasSetCondition(branch, state.leaves)) throw new Error(emptyWhere);
        rewritten[index] = branch;
      }
      return rewritten;
    }
    if (where instanceof FindOperator) {
      checkOperatorRawParameters(where, state);
      return where;
    }
    const credentialField = passwordFieldOf(metadata);
    // Any object with an own credential key is refused, a class instance included (the 0.5 top-level check did too)
    if (Object.prototype.hasOwnProperty.call(where, credentialField)) {
      throw new Error(passwordLookup);
    }
    // Every enumerable key TypeORM's buildWhere reads, own or inherited, plus the own-key check above for a
    // non-enumerable credential key. The result is a plain object built with Object.fromEntries, so a `__proto__` key
    // stays a data property instead of running a prototype setter.
    const entries: Array<[string, unknown]> = [];
    for (const key in where as Record<string, unknown>) {
      if (key === credentialField) throw new Error(passwordLookup);
      const value = (where as Record<string, unknown>)[key];
      const path = prefix === "" ? key : `${prefix}.${key}`;
      const keyLabel = label === "" ? key : `${label}.${key}`;
      if (value === null || value === undefined) throw new Error(nullWhere(keyLabel, value));
      // TypeORM reads a strict column before a relation, so a column with the relation's property path shadows it.
      const strictColumn = metadata.findColumnWithPropertyPathStrict?.(path);
      const relation = strictColumn === undefined ? metadata.findRelationWithPropertyPath?.(path) : undefined;
      const embedded = metadata.findEmbeddedWithPropertyPath?.(path);
      const column = strictColumn ?? metadata.findColumnWithPropertyPath?.(path);
      if (relation !== undefined) {
        if (relationDepth >= MAX_RELATION_DEPTH) throw new Error(whereRelationTooDeep);
        entries.push([
          key,
          rewriteRelationValue(value, relation, state, depth + 1, relationDepth + 1, keyLabel),
        ]);
        continue;
      }
      if (embedded !== undefined) {
        // An embedded key is a where container, never a column leaf: a Date, Buffer or FindOperator here would add no
        // condition (or make TypeORM read its own keys as the embedded path), so it takes the where-object refusal.
        entries.push([key, rewriteEmbeddedValue(value, metadata, state, depth, relationDepth, path, keyLabel)]);
        continue;
      }
      if (value instanceof FindOperator) {
        checkOperatorRawParameters(value, state);
        // A json column counts the operator graph but never walks its values; with a transformer it takes the
        // transformer operator rules too (TypeORM runs transformValue there). Any other column checks each value.
        if (column !== undefined && !skipColumnChecks) {
          if (isJsonColumn(column)) {
            if (column.transformer === undefined) {
              countColumnOperator(value, state, depth + 1);
            } else {
              entries.push([key, rewriteTransformedJsonOperator(value, keyLabel, state, depth + 1)]);
              continue;
            }
          } else {
            entries.push([key, rewriteColumnOperator(value, column, key, keyLabel, state, depth + 1)]);
            continue;
          }
        }
        entries.push([key, value]);
        continue;
      }
      if (value instanceof Date || Buffer.isBuffer(value)) {
        // A json column with a transformer owns its value; TypeORM calls to() once on the value it receives
        if (
          column !== undefined
          && !skipColumnChecks
          && !(isJsonColumn(column) && column.transformer !== undefined)
        ) {
          assertColumnFits(value, column, keyLabel, key);
        }
        entries.push([key, value]);
        continue;
      }
      if (Array.isArray(value)) {
        // A json column owns its array untouched; a transformer checks its result but keeps the original so TypeORM
        // applies `to` once. On a plain scalar column every element must fit the column's type.
        if (skipColumnChecks) {
          entries.push([key, value]);
          continue;
        }
        if (column !== undefined && isJsonColumn(column)) {
          assertNoCredential(value, credentialField, state, depth + 1);
          state.leaves.add(value);
          entries.push([key, value]);
          continue;
        }
        if (column !== undefined && column.transformer !== undefined) {
          assertNoCredential(value, credentialField, state, depth + 1);
          assertColumnFits(value, column, keyLabel, key);
          state.leaves.add(value);
          entries.push([key, value]);
          continue;
        }
        if (column !== undefined) {
          for (let index = 0; index < value.length; index += 1) {
            const element = value[index];
            if (element === null || element === undefined) throw new Error(nullWhere(keyLabel, element));
            assertColumnFits(element, column, keyLabel, key);
          }
          entries.push([key, value]);
          continue;
        }
        entries.push([key, rewriteWhere(value, metadata, state, depth + 1, prefix, keyLabel, relationDepth)]);
        continue;
      }
      if (value !== null && typeof value === "object") {
        // An entity instance is never a column value, whatever column shape it lands on.
        if (isEntityInstance(value, metadata)) throw new Error(columnNotEntity(key));
        if (column !== undefined && isJsonColumn(column)) {
          assertNoCredential(value, credentialField, state, depth + 1);
          state.leaves.add(value);
          entries.push([key, value]);
          continue;
        }
        if (column !== undefined && column.transformer !== undefined) {
          // The value is checked read-only for a credential key; its transformer result must fit the database type.
          assertNoCredential(value, credentialField, state, depth + 1);
          if (!skipColumnChecks) assertColumnFits(value, column, keyLabel, key);
          state.leaves.add(value);
          entries.push([key, value]);
          continue;
        }
        if (column !== undefined && !skipColumnChecks && !isColumnLeaf(value, column)) {
          throw new Error(columnNotPrimitive(key));
        }
        assertNoCredential(value, credentialField, state, depth + 1);
        entries.push([key, value]);
        continue;
      }
      if (
        column !== undefined
        && !skipColumnChecks
        && !(isJsonColumn(column) && column.transformer !== undefined)
      ) {
        assertColumnFits(value, column, keyLabel, key);
      }
      entries.push([key, value]);
    }
    return Object.fromEntries(entries);
  } finally {
    state.seen.delete(where as object);
  }
};

/**
 * The root of a findOneBy() where: null, undefined, a non-object, an empty object and an empty array are refused,
 * because TypeORM builds no WHERE for them and findOneBy() would return the first row. A root array is TypeORM's OR:
 * every branch must be a where object with a condition.
 */
const rewriteWhereRoot = (where: unknown, metadata: EntityMetadata): unknown => {
  if (where === null || where === undefined) throw new Error(emptyWhere);
  if (typeof where !== "object" || where instanceof FindOperator || where instanceof Date
    || Buffer.isBuffer(where) || ArrayBuffer.isView(where)) {
    throw new Error(whereNotObject("", where));
  }
  const state: WhereState = {
    seen: new WeakSet(),
    leaves: new WeakSet(),
    nodes: 0,
    checkRawParameters: true,
    internal: internalLookupWheres.has(where),
  };
  const rewritten = rewriteWhere(where, metadata, state, 1, "", "", 0);
  if (!hasSetCondition(rewritten, state.leaves)) throw new Error(emptyWhere);
  return rewritten;
};

/**
 * Guards the `where` of a `...By` finder or an aggregate (A10 #464): an omitted argument keeps TypeORM's all-rows
 * meaning, while a given argument (even `undefined`, `null`, `{}` or `[]`) goes through the same rewrite as
 * `findOneBy()`.
 */
const guardFinderWhere = (
  provided: boolean,
  where: unknown,
  metadata: EntityMetadata,
): FindOptionsWhere<BaseEntity> | undefined =>
  provided ? (rewriteWhereRoot(where, metadata) as FindOptionsWhere<BaseEntity>) : undefined;

/**
 * Copies a guarded options object without losing an option TypeORM reads from a prototype (a class getter such as
 * `take`). Own properties keep their descriptors; class getters and prototype data properties become enumerable own
 * values, because TypeORM's findOne() spreads the options object before reading it. `where` is overridden below.
 */
const copyGuardedOptions = <O extends object>(options: O): Record<string, unknown> => {
  const guarded = Object.create(Object.getPrototypeOf(options)) as Record<string, unknown>;
  for (const key of Reflect.ownKeys(options)) {
    if (key === "where") continue;
    const descriptor = Object.getOwnPropertyDescriptor(options, key);
    if (descriptor === undefined) continue;
    if ("value" in descriptor) {
      Object.defineProperty(guarded, key, {
        value: descriptor.value,
        enumerable: descriptor.enumerable,
        writable: true,
        configurable: true,
      });
    } else if (descriptor.get !== undefined) {
      const value = (options as Record<string | symbol, unknown>)[key];
      Object.defineProperty(guarded, key, {
        value,
        enumerable: descriptor.enumerable,
        writable: true,
        configurable: true,
      });
    }
  }
  for (
    let prototype = Object.getPrototypeOf(options);
    prototype !== null && prototype !== Object.prototype;
    prototype = Object.getPrototypeOf(prototype)
  ) {
    for (const key of Reflect.ownKeys(prototype)) {
      if (key === "constructor" || key === "where" || typeof key !== "string") continue;
      if (Object.prototype.hasOwnProperty.call(guarded, key)) continue;
      const descriptor = Object.getOwnPropertyDescriptor(prototype, key);
      if (descriptor === undefined || (descriptor.get === undefined && typeof descriptor.value === "function")) {
        continue;
      }
      let value: unknown;
      if ("value" in descriptor) {
        value = descriptor.value;
      } else if (descriptor.get !== undefined) {
        value = (options as Record<string, unknown>)[key];
      } else {
        continue;
      }
      Object.defineProperty(guarded, key, { value, enumerable: true, writable: true, configurable: true });
    }
  }
  return guarded;
};

/**
 * Guards the options form of find / findOne / findOneOrFail / findAndCount / exists / count: a missing `where` key
 * keeps TypeORM's meaning (all rows for the list forms; findOne's own requirement), while a present `where` key,
 * even `undefined`, goes through the same rewrite as `findOneBy()`.
 */
const guardOptionsWhere = <O extends object>(options: O, metadata: EntityMetadata): O => {
  if (options === null || typeof options !== "object" || !("where" in options)) return options;
  const where = (options as { where?: unknown }).where;
  const guarded = copyGuardedOptions(options);
  Object.defineProperty(guarded, "where", {
    value: rewriteWhereRoot(where, metadata),
    enumerable: true,
    writable: true,
    configurable: true,
  });
  return guarded as O;
};

/** The write methods that filter by criteria (A11); `softDelete` and `restore` live only on TypeORM's Repository. */
type WriteMethod = "update" | "delete";

interface WriteState extends WhereState {
  readonly method: WriteMethod;
  readonly model: typeof Model;
}

interface WriteSqlContext {
  readonly escape: (name: string) => string;
  readonly params: Record<string, unknown>;
  readonly driverType: string;
  add(value: unknown): string;
  addParams(parameters: Record<string, unknown>): void;
}

type CapturedWriteValue =
  | { readonly kind: "value"; readonly value: unknown; readonly raw: unknown }
  | { readonly kind: "operator"; readonly operator: FindOperator<unknown>; readonly raw: FindOperator<unknown> };

const createWriteSql = (metadata: EntityMetadata, method: WriteMethod): WriteSqlContext => {
  const driver = metadata.connection.driver;
  const params: Record<string, unknown> = {};
  const rawParams = new Map<string, unknown>();
  let index = 0;
  return {
    escape: (name) => driver.escape(name),
    params,
    driverType: driver.options.type,
    add(value) {
      const name = `${WRITE_PARAMETER_PREFIX}${index++}`;
      params[name] = value;
      return `:${name}`;
    },
    addParams(parameters) {
      for (const key of rawParameterNames(parameters)) {
        if (isReservedRawParameter(key, true)) {
          throw new Error(errors.writeParameterReserved(method, key));
        }
      }
      const entries = Object.entries(parameters);
      for (const [key, value] of entries) {
        if (rawParams.has(key) && !Object.is(rawParams.get(key), value)) {
          throw new Error(errors.writeParameterConflict(method, key));
        }
      }
      for (const [key, value] of entries) {
        rawParams.set(key, value);
        params[key] = value;
      }
    },
  };
};

const isPrimitiveIdCandidate = (value: unknown): boolean =>
  value === null
  || value === undefined
  || typeof value !== "object"
  || value instanceof Date
  || Buffer.isBuffer(value)
  || value instanceof Uint8Array;

interface PrimaryIdTarget {
  readonly property: string;
  readonly column: ColumnMetadata;
  readonly mapped: boolean;
  readonly mappedProperty: string;
}

/**
 * An own column for the primary-key resolver: a normal column or a declared column used as a relation's join column.
 * A virtual relation join column (no declared property) is not an own column.
 */
const ownOrJoinColumn = (metadata: EntityMetadata, name: string): ColumnMetadata | undefined =>
  metadata.columns.find(
    (column) =>
      column.propertyName === name && column.propertyPath === name && column.isVirtual !== true,
  );

/**
 * The column a primitive id names: find, findOrFail, findOneById, findByIds, update and delete all resolve it here
 * (docs/v1/database.md › Model). A composite primary key is refused before `primaryKey` is read, whatever a model
 * overrides it to, because one primitive id would filter only one part of the key. `primaryKey` may be the mapped
 * primary column's property path or, for an embedded key, its property name when no own column has that name; another
 * own column is a lookup column (writes refuse it); anything else is an unknown property.
 */
const resolvePrimaryIdColumn = (model: typeof Model, metadata: EntityMetadata): PrimaryIdTarget => {
  const primaryColumns = metadata.primaryColumns ?? [];
  if (primaryColumns.length === 0) {
    throw new ModelError(errors.noPrimaryKey(metadata.targetName));
  }
  if (primaryColumns.length > 1) {
    throw new ModelError(
      errors.compositePrimaryKey(metadata.targetName, primaryColumns.map((column) => column.propertyName)),
    );
  }
  const mapped = primaryColumns[0]!;
  const mappedPath = mapped.propertyPath ?? mapped.propertyName;
  const property = model.primaryKey;
  if (property === mappedPath) {
    return { property, column: mapped, mapped: true, mappedProperty: mapped.propertyName };
  }
  if (property === mapped.propertyName) {
    if (mapped.embeddedMetadata !== undefined && ownOrJoinColumn(metadata, property) !== undefined) {
      throw new ModelError(errors.primaryKeyAmbiguous(metadata.targetName, property, mappedPath));
    }
    return { property, column: mapped, mapped: true, mappedProperty: mapped.propertyName };
  }
  const own = ownOrJoinColumn(metadata, property);
  if (own !== undefined) {
    return { property, column: own, mapped: false, mappedProperty: mapped.propertyName };
  }
  throw new EntityPropertyNotFoundError(property, metadata);
};

/** The write by id rule: a primitive write needs the mapped primary key, not another own column. */
const writePrimaryColumn = (model: typeof Model, metadata: EntityMetadata): PrimaryIdTarget => {
  const target = resolvePrimaryIdColumn(model, metadata);
  if (!target.mapped) {
    throw new ModelError(errors.writePrimaryKeyOverride(metadata.targetName, target.property, target.mappedProperty));
  }
  return target;
};

const writeErrorMessage = (text: string, method?: WriteMethod): string =>
  method === undefined
    ? text
    : text.replace("[@laratype/database] findOneBy()", `[@laratype/database] ${method}()`);

/** Fits a value to its column, returns the transformed database value, and marks every refusal for a key with the code. */
const bindWriteColumnValue = (
  value: unknown,
  column: ColumnMetadata,
  path: string,
  key: string,
  codeAlways: boolean,
  method?: WriteMethod,
): unknown => {
  const fit = fitColumnValue(value, column);
  if (fit.ok) return fit.value;
  if (codeAlways) {
    const message = (text: string): string => writeErrorMessage(text, method);
    if (fit.reason === "non-scalar") {
      if (column.transformer !== undefined) {
        throw withColumnValueType(new Error(message(errors.transformerNotScalar(path, fit.value))));
      }
      throw withColumnValueType(new Error(message(columnNotPrimitive(key))));
    }
    throw withColumnValueType(new Error(message(errors.columnType(path, fit.reason, fit.value))));
  }
  throwColumnFit(fit, column, path, key);
};

/** Renders a branch's conditions with TypeORM's parentheses: one condition is bare, several are ANDed in parentheses. */
const renderWriteBranch = (conditions: readonly string[]): string =>
  conditions.length === 1 ? conditions[0]! : `(${conditions.join(" AND ")})`;

/** The primitive-id write condition, matching TypeORM's IN list or its transformer bracket form. */
const renderPrimaryIdCondition = (
  column: ColumnMetadata,
  values: readonly unknown[],
  ctx: WriteSqlContext,
): string => {
  const sqlColumn = ctx.escape(column.databaseName);
  const parameters = values.map((value) => ctx.add(value));
  if (column.transformer !== undefined || column.relationMetadata !== undefined || column.embeddedMetadata !== undefined) {
    return `(${parameters.map((parameter) => `(${sqlColumn} = ${parameter})`).join(" OR ")})`;
  }
  return `${sqlColumn} IN (${parameters.join(", ")})`;
};

/** One SQL condition leaf from a FindOperator whose values are already in their database representation. */
const compileWriteOperator = (
  operator: FindOperator<unknown>,
  sqlColumn: string,
  ctx: WriteSqlContext,
): string => {
  const type = operator.type;
  if (type === "raw") {
    if (operator.objectLiteralParameters !== undefined) ctx.addParams(operator.objectLiteralParameters);
    if (operator.getSql !== undefined) {
      const sql = operator.getSql(sqlColumn);
      return internalRawOperators.has(operator) ? sql : `(${sql})`;
    }
    return `(${sqlColumn} = ${String(operator.value)})`;
  }
  if (type === "isNull") return `${sqlColumn} IS NULL`;
  if (type === "not") {
    const child = operator.child;
    if (child !== undefined) return `NOT(${compileWriteOperator(child, sqlColumn, ctx)})`;
    return `${sqlColumn} != ${ctx.add(operator.value)}`;
  }
  if (type === "and" || type === "or") {
    const children = operator.value as FindOperator<unknown>[];
    return `(${children.map((child) => compileWriteOperator(child, sqlColumn, ctx)).join(type === "and" ? " AND " : " OR ")})`;
  }
  if (type === "between") {
    const parameters: string[] = [];
    for (const value of operator.value as Iterable<unknown>) parameters.push(ctx.add(value));
    return `${sqlColumn} BETWEEN ${parameters[0]} AND ${parameters[1]}`;
  }
  if (type === "in") {
    const parameters: string[] = [];
    for (const value of operator.value as Iterable<unknown>) parameters.push(ctx.add(value));
    if (parameters.length === 0) return "0=1";
    return `${sqlColumn} IN (${parameters.join(", ")})`;
  }
  const value = operator.value;
  if (type === "jsonContains" && value !== null && typeof value === "object") {
    return `${sqlColumn} ::jsonb @> ${ctx.add(JSON.stringify(value))}`;
  }
  if (!operator.useParameter) return `${sqlColumn} = ${String(value)}`;
  const parameter = ctx.add(value);
  switch (type) {
    case "equal":
      return `${sqlColumn} = ${parameter}`;
    case "lessThan":
      return `${sqlColumn} < ${parameter}`;
    case "lessThanOrEqual":
      return `${sqlColumn} <= ${parameter}`;
    case "moreThan":
      return `${sqlColumn} > ${parameter}`;
    case "moreThanOrEqual":
      return `${sqlColumn} >= ${parameter}`;
    case "like":
      return `${sqlColumn} LIKE ${parameter}`;
    case "ilike":
      return ctx.driverType === "postgres" || ctx.driverType === "cockroachdb"
        ? `${sqlColumn} ILIKE ${parameter}`
        : `UPPER(${sqlColumn}) LIKE UPPER(${parameter})`;
    case "any":
      return `${sqlColumn} = ANY(${parameter})`;
    case "arrayContains":
      return `${sqlColumn} @> ${parameter}`;
    case "arrayContainedBy":
      return `${sqlColumn} <@ ${parameter}`;
    case "arrayOverlap":
      return `${sqlColumn} && ${parameter}`;
    case "jsonContains":
      return `${sqlColumn} ::jsonb @> ${parameter}`;
    default:
      throw new TypeError(`Unsupported FindOperator ${operator.constructor.name}`);
  }
};

/**
 * Validates a FindOperator on a transformer column for a write and returns a fresh operator whose values are the
 * transformed database values; `transformer.to` runs once per value and the caller's operator is never mutated.
 */
const rewriteWriteTransformedOperator = (
  operator: FindOperator<unknown>,
  column: ColumnMetadata,
  key: string,
  label: string,
  state: WriteState,
  depth: number,
): FindOperator<unknown> => {
  if (depth > MAX_WHERE_DEPTH) throw new Error(whereTooDeep);
  enterWhereNode(state);
  const transformer = column.transformer!;
  if (isOperatorGroup(operator)) throw new Error(errors.transformerGroup(label));
  if (operator.type === "raw" && operator.getSql === undefined) throw new Error(errors.transformerRaw(label));
  if (operator.type === "isNull") return isNullRawOperator();
  const child = operator.child;
  if (child !== undefined) {
    return operatorWithValue(operator, rewriteWriteTransformedOperator(child, column, key, label, state, depth + 1));
  }
  if (!operator.useParameter) return operatorWithValue(operator, operator.value);
  const value = operator.value;
  if (value === null || value === undefined) throw new Error(nullWhere(label, value));
  if (operator.multipleParameters || ARRAY_OPERATOR_TYPES.has(operator.type)) {
    if (!Array.isArray(value)) throw new Error(columnNotPrimitive(key));
    if (operator.multipleParameters) {
      const transformed = new Array<unknown>(value.length);
      for (let index = 0; index < value.length; index += 1) {
        const element = value[index];
        if (element instanceof FindOperator) throw new Error(columnNotPrimitive(key));
        if (element === null || element === undefined) throw new Error(nullWhere(label, element));
        const fit = fitColumnValue(element, column);
        if (!fit.ok) throwColumnFit(fit, column, label, key);
        transformed[index] = fit.value;
      }
      return operatorWithValue(operator, transformed);
    }
    const transformed = transformTo(transformer, value);
    if (!Array.isArray(transformed)) throw withColumnValueType(new Error(errors.transformerArray(label, transformed)));
    for (let index = 0; index < transformed.length; index += 1) {
      const element = transformed[index];
      if (element === null || element === undefined) throw new Error(nullWhere(label, element));
      const fit = fitColumnDatabaseValue(element, column);
      if (!fit.ok) throwColumnFit(fit, column, label, key);
    }
    return operatorWithValue(operator, transformed);
  }
  const fit = fitColumnValue(value, column);
  if (!fit.ok) throwColumnFit(fit, column, label, key);
  return operatorWithValue(operator, fit.value);
};

/** Validates a FindOperator on a column and returns the operator whose bound values are already transformed once. */
const writeColumnOperator = (
  operator: FindOperator<unknown>,
  column: ColumnMetadata,
  key: string,
  label: string,
  state: WriteState,
  depth: number,
): FindOperator<unknown> => {
  if (isJsonColumn(column)) {
    if (column.transformer === undefined) {
      countColumnOperator(operator, state, depth + 1);
      return operator;
    }
    const copy = rewriteTransformedJsonOperator(operator, label, state, depth + 1);
    copy.transformValue(column.transformer);
    return copy;
  }
  if (column.transformer === undefined) {
    return rewriteColumnOperator(operator, column, key, label, state, depth);
  }
  return rewriteWriteTransformedOperator(operator, column, key, label, state, depth);
};

/** One column's condition for a write; the value is fitted and transformed once, into the parameter that is bound. */
const compileWriteColumnValue = (
  value: unknown,
  column: ColumnMetadata,
  key: string,
  label: string,
  metadata: EntityMetadata,
  credentialField: string,
  state: WriteState,
  depth: number,
  ctx: WriteSqlContext,
  capture: Map<string, CapturedWriteValue> | undefined,
  insideRelation: boolean,
): string => {
  const sqlColumn = ctx.escape(column.databaseName);
  if (value instanceof FindOperator) {
    const operator = writeColumnOperator(value, column, key, label, state, depth);
    capture?.set(column.propertyPath, { kind: "operator", operator, raw: value });
    return compileWriteOperator(operator, sqlColumn, ctx);
  }
  const condition = (bound: unknown, raw: unknown): string => {
    capture?.set(column.propertyPath, { kind: "value", value: bound, raw });
    return `${sqlColumn} = ${ctx.add(bound)}`;
  };
  if (value instanceof Date || Buffer.isBuffer(value)) {
    return condition(bindWriteColumnValue(value, column, label, key, false), value);
  }
  if (Array.isArray(value)) {
    if (isJsonColumn(column)) {
      assertNoCredential(value, credentialField, state, depth + 1);
      return condition(bindWriteColumnValue(value, column, label, key, false), value);
    }
    if (column.transformer !== undefined) {
      assertNoCredential(value, credentialField, state, depth + 1);
      return condition(bindWriteColumnValue(value, column, label, key, false), value);
    }
    if (value.length === 0) {
      throw new Error(insideRelation ? nestedEntityKeyOnly : emptyWhere);
    }
    for (let index = 0; index < value.length; index += 1) {
      const element = value[index];
      if (element === null || element === undefined) throw new Error(nullWhere(label, element));
      bindWriteColumnValue(element, column, label, key, false);
    }
    return condition(value, value);
  }
  if (value !== null && typeof value === "object") {
    if (isEntityInstance(value, metadata)) throw new Error(columnNotEntity(key));
    if (isJsonColumn(column)) {
      assertNoCredential(value, credentialField, state, depth + 1);
      return condition(bindWriteColumnValue(value, column, label, key, false), value);
    }
    if (column.transformer !== undefined) {
      assertNoCredential(value, credentialField, state, depth + 1);
      return condition(bindWriteColumnValue(value, column, label, key, false), value);
    }
    if (!isColumnLeaf(value, column)) throw new Error(columnNotPrimitive(key));
    assertNoCredential(value, credentialField, state, depth + 1);
    return condition(bindWriteColumnValue(value, column, label, key, false), value);
  }
  return condition(bindWriteColumnValue(value, column, label, key, false), value);
};

/**
 * Refuses every key of a relation object that is not one of the relation's referenced join columns: a write query
 * binds only those columns.
 */
const assertRelationOnlyJoinKeys = (
  value: Record<string, unknown>,
  metadata: EntityMetadata,
  joinColumns: ReadonlyArray<{ readonly referencedColumn?: ColumnMetadata }>,
  method: WriteMethod,
  label: string,
): void => {
  const allowed = new Set(joinColumns.map((join) => join.referencedColumn!.propertyPath));
  const credentialField = passwordFieldOf(metadata);
  const classify = (path: string): "leaf" | "container" | undefined => {
    if (allowed.has(path)) return "leaf";
    for (const allowedPath of allowed) {
      if (allowedPath.startsWith(`${path}.`)) return "container";
    }
    return undefined;
  };
  const walk = (container: Record<string, unknown>, prefix: string): void => {
    for (const key in container) {
      // Credential and nested relation keys keep their own diagnostics from the validation walk.
      if (key === credentialField) continue;
      const path = prefix === "" ? key : `${prefix}.${key}`;
      const entry = container[key];
      if (Array.isArray(entry)) throw new Error(errors.writeRelationArrayValue(method, label, path));
      const kind = classify(path);
      if (kind === undefined) {
        if (metadata.findRelationWithPropertyPath?.(path) !== undefined) continue;
        throw new Error(errors.writeRelationKey(method, label, path));
      }
      if (kind !== "container") continue;
      if (
        entry !== null
        && typeof entry === "object"
        && !(entry instanceof FindOperator)
        && !(entry instanceof Date)
        && !Buffer.isBuffer(entry)
        && !ArrayBuffer.isView(entry)
      ) {
        walk(entry as Record<string, unknown>, path);
      }
    }
  };
  walk(value, "");
};

/** Compiles a relation key on a write to the join column conditions; a write query joins nothing. */
const compileWriteRelation = (
  value: unknown,
  relation: WhereRelation,
  state: WriteState,
  depth: number,
  relationDepth: number,
  label: string,
  ctx: WriteSqlContext,
  metadata: EntityMetadata,
): string[] => {
  const joinColumns = relation.joinColumns ?? [];
  if (
    (!relation.isManyToOne && !relation.isOneToOneOwner)
    || joinColumns.length === 0
    || joinColumns.some((join) => join.referencedColumn === undefined)
  ) {
    throw new Error(errors.writeRelationNoJoin(state.method, label));
  }
  if (value instanceof FindOperator) {
    if (joinColumns.length !== 1) throw new Error(errors.writeRelationOperator(state.method, label));
    const join = joinColumns[0]!;
    const operator = rewriteRelationOperator(value, relation, state, depth + 1, relationDepth, label);
    return [compileWriteOperator(operator, ctx.escape(join.databaseName), ctx)];
  }
  if (Array.isArray(value)) throw new Error(errors.writeRelationArray(state.method, label));
  if (value === null || value === undefined) throw new Error(nullWhere(label, value));
  if (typeof value !== "object") throw new Error(relationNotWhere(label));
  const entity = isEntityInstance(value, relation.inverseEntityMetadata);
  let capture: Map<string, CapturedWriteValue> | undefined;
  if (!entity && !isPlainObject(value)) throw new Error(relationNotWhere(label));
  if (entity) {
    if (entityIdMap(relation.inverseEntityMetadata, value) === undefined) throw new Error(nestedEntityKeyOnly);
  } else {
    capture = new Map();
    assertRelationOnlyJoinKeys(
      value as Record<string, unknown>,
      relation.inverseEntityMetadata,
      joinColumns,
      state.method,
      label,
    );
    const validationCtx = createWriteSql(relation.inverseEntityMetadata, state.method);
    const conditions = compileWriteBranch(
      value as Record<string, unknown>,
      relation.inverseEntityMetadata,
      state,
      depth + 1,
      "",
      label,
      relationDepth + 1,
      validationCtx,
      state.model,
      capture,
      true,
    );
    if (conditions.length === 0) throw new Error(nestedEntityKeyOnly);
  }
  const conditions: string[] = [];
  for (const join of joinColumns) {
    const referenced = join.referencedColumn!;
    let bound: unknown;
    const entry = capture?.get(referenced.propertyPath);
    if (entity) {
      const raw = referenced.getEntityValue(value as object);
      if (!raw) throw new Error(errors.writeRelationValue(state.method, label, referenced.propertyName));
      bound = bindWriteColumnValue(raw, referenced, `${label}.${referenced.propertyName}`, referenced.propertyName, false);
    } else {
      if (entry === undefined) {
        throw new Error(errors.writeRelationValue(state.method, label, referenced.propertyName));
      }
      if (!entry.raw) throw new Error(errors.writeRelationValue(state.method, label, referenced.propertyName));
      if (entry.kind === "operator") {
        conditions.push(compileWriteOperator(entry.operator, ctx.escape(join.databaseName), ctx));
        continue;
      }
      bound = entry.value;
    }
    conditions.push(`${ctx.escape(join.databaseName)} = ${ctx.add(bound)}`);
  }
  return conditions;
};

/** Compiles an embedded where object or array on a write; the columns are flat columns of the same table. */
const compileWriteEmbeddedValue = (
  value: unknown,
  metadata: EntityMetadata,
  state: WriteState,
  depth: number,
  relationDepth: number,
  path: string,
  label: string,
  ctx: WriteSqlContext,
  capture: Map<string, CapturedWriteValue> | undefined,
  insideRelation: boolean,
): string[] => {
  const isContainer = (entry: unknown): entry is Record<string, unknown> =>
    entry !== null
    && typeof entry === "object"
    && !(entry instanceof FindOperator)
    && !(entry instanceof Date)
    && !Buffer.isBuffer(entry)
    && !ArrayBuffer.isView(entry)
    && !isEntityInstance(entry, metadata);
  if (Array.isArray(value)) {
    if (value.length === 0) throw new Error(insideRelation ? nestedEntityKeyOnly : emptyWhere);
    const branches: string[] = [];
    for (let index = 0; index < value.length; index += 1) {
      const entry = value[index];
      const entryLabel = `${label}[${index}]`;
      if (entry === null || entry === undefined) throw new Error(nullWhere(entryLabel, entry));
      if (!isContainer(entry)) throw new Error(whereNotObject(entryLabel, entry));
      const conditions = compileWriteBranch(
        entry,
        metadata,
        state,
        depth + 2,
        path,
        entryLabel,
        relationDepth,
        ctx,
        state.model,
        capture,
        insideRelation,
      );
      if (conditions.length === 0) throw new Error(errors.writeEmbedNoCondition(state.method, entryLabel));
      branches.push(renderWriteBranch(conditions));
    }
    return [branches.length === 1 ? branches[0]! : `(${branches.join(" OR ")})`];
  }
  if (value === null || value === undefined) throw new Error(nullWhere(label, value));
  if (!isContainer(value)) throw new Error(whereNotObject(label, value));
  const conditions = compileWriteBranch(
    value,
    metadata,
    state,
    depth + 1,
    path,
    label,
    relationDepth,
    ctx,
    state.model,
    capture,
    insideRelation,
  );
  if (conditions.length === 0) throw new Error(errors.writeEmbedNoCondition(state.method, label));
  return conditions;
};

/** Compiles one where object's conditions for a write, with the same checks as the finder rewrite. */
const compileWriteBranch = (
  where: Record<string, unknown>,
  metadata: EntityMetadata,
  state: WriteState,
  depth: number,
  prefix: string,
  label: string,
  relationDepth: number,
  ctx: WriteSqlContext,
  model: typeof Model,
  capture: Map<string, CapturedWriteValue> | undefined,
  insideRelation: boolean,
): string[] => {
  if (depth > MAX_WHERE_DEPTH) throw new Error(whereTooDeep);
  enterWhereNode(state);
  if (state.seen.has(where)) throw new Error(cyclicWhere);
  state.seen.add(where);
  try {
    const credentialField = passwordFieldOf(metadata);
    if (Object.prototype.hasOwnProperty.call(where, credentialField)) throw new Error(passwordLookup);
    const conditions: string[] = [];
    for (const key in where) {
      if (key === credentialField) throw new Error(passwordLookup);
      const value = where[key];
      const path = prefix === "" ? key : `${prefix}.${key}`;
      const keyLabel = label === "" ? key : `${label}.${key}`;
      if (value === null || value === undefined) throw new Error(nullWhere(keyLabel, value));
      const strictColumn = metadata.findColumnWithPropertyPathStrict?.(path);
      const relation = strictColumn === undefined ? metadata.findRelationWithPropertyPath?.(path) : undefined;
      const embedded = metadata.findEmbeddedWithPropertyPath?.(path);
      const column = strictColumn ?? metadata.findColumnWithPropertyPath?.(path);
      if (relation !== undefined) {
        if (insideRelation || relationDepth > 0 || prefix !== "" || relation.embeddedMetadata !== undefined) {
          throw new Error(errors.writeDeeperRelation(state.method, keyLabel));
        }
        const added = compileWriteRelation(
          value,
          relation,
          state,
          depth + 1,
          relationDepth + 1,
          keyLabel,
          ctx,
          metadata,
        );
        if (added.length === 0) throw new Error(insideRelation ? nestedEntityKeyOnly : emptyWhere);
        conditions.push(...added);
        continue;
      }
      if (embedded !== undefined) {
        const added = compileWriteEmbeddedValue(
          value,
          metadata,
          state,
          depth,
          relationDepth,
          path,
          keyLabel,
          ctx,
          capture,
          insideRelation,
        );
        if (added.length === 0) throw new Error(errors.writeEmbedNoCondition(state.method, keyLabel));
        conditions.push(...added);
        continue;
      }
      if (column === undefined) throw new EntityPropertyNotFoundError(path, metadata);
      const condition = compileWriteColumnValue(
        value,
        column,
        key,
        keyLabel,
        metadata,
        credentialField,
        state,
        depth,
        ctx,
        capture,
        insideRelation,
      );
      if (condition.length === 0) throw new Error(insideRelation ? nestedEntityKeyOnly : emptyWhere);
      conditions.push(condition);
    }
    return conditions;
  } finally {
    state.seen.delete(where);
  }
};

/** Compiles write criteria (primitive ids, an object where or an OR array) into SQL and its bound parameters. */
const compileWriteCriteria = (
  model: typeof Model,
  metadata: EntityMetadata,
  criteria: unknown,
  method: WriteMethod,
): { sql: string; parameters: Record<string, unknown> } => {
  const ctx = createWriteSql(metadata, method);
  const state: WriteState = { seen: new WeakSet(), leaves: new WeakSet(), nodes: 0, method, model };
  if (Array.isArray(criteria)) {
    if (criteria.length === 0) throw new Error(emptyWhere);
    if (criteria.every(isPrimitiveIdCandidate)) {
      const { property, column } = writePrimaryColumn(model, metadata);
      const values: unknown[] = [];
      for (let index = 0; index < criteria.length; index += 1) {
        const entry = criteria[index];
        if (entry === null || entry === undefined) {
          throw withColumnValueType(new Error(writeErrorMessage(columnNotPrimitive(property), method)));
        }
        values.push(bindWriteColumnValue(entry, column, property, property, true, method));
      }
      return {
        sql: renderPrimaryIdCondition(column, values, ctx),
        parameters: ctx.params,
      };
    }
    const branches = new Array<string>(criteria.length);
    for (let index = 0; index < criteria.length; index += 1) {
      const entry = criteria[index];
      const branchLabel = `[${index}]`;
      if (entry === null || entry === undefined) throw new Error(nullWhere(branchLabel, entry));
      if (
        typeof entry !== "object"
        || Array.isArray(entry)
        || entry instanceof FindOperator
        || entry instanceof Date
        || Buffer.isBuffer(entry)
        || ArrayBuffer.isView(entry)
      ) {
        throw new Error(whereNotObject(branchLabel, entry));
      }
      const conditions = compileWriteBranch(
        entry as Record<string, unknown>,
        metadata,
        state,
        2,
        "",
        branchLabel,
        0,
        ctx,
        model,
        undefined,
        false,
      );
      if (conditions.length === 0) throw new Error(emptyWhere);
      branches[index] = renderWriteBranch(conditions);
    }
    return {
      sql: branches.length === 1 ? branches[0]! : `(${branches.join(" OR ")})`,
      parameters: ctx.params,
    };
  }
  if (criteria === null || criteria === undefined) throw new Error(emptyWhere);
  if (typeof criteria === "object") {
    if (criteria instanceof FindOperator || (ArrayBuffer.isView(criteria) && !(criteria instanceof Uint8Array))) {
      throw new Error(whereNotObject("", criteria));
    }
    if (!(criteria instanceof Date) && !Buffer.isBuffer(criteria) && !(criteria instanceof Uint8Array)) {
      const conditions = compileWriteBranch(
        criteria as Record<string, unknown>,
        metadata,
        state,
        1,
        "",
        "",
        0,
        ctx,
        model,
        undefined,
        false,
      );
      if (conditions.length === 0) throw new Error(emptyWhere);
      return { sql: renderWriteBranch(conditions), parameters: ctx.params };
    }
  }
  const { property, column } = writePrimaryColumn(model, metadata);
  const value = bindWriteColumnValue(criteria, column, property, property, true, method);
  return {
    sql: renderPrimaryIdCondition(column, [value], ctx),
    parameters: ctx.params,
  };
};

/** The two id-lookup methods whose diagnostics name the method that was called. */
type LookupMethod = "findOneById" | "findByIds";

interface LookupParameterState {
  next: number;
}

interface LookupColumnValue {
  readonly column: ColumnMetadata;
  readonly bound: unknown;
}

/** A node in the allowed key tree of an id map: the primary columns and their embedded and relation paths. */
interface LookupKeyNode {
  readonly children: Map<string, LookupKeyNode>;
  column?: ColumnMetadata;
}

const isPrimitiveLookupId = (value: unknown): value is string | number | bigint | boolean | Date | Buffer | Uint8Array =>
  typeof value === "string"
  || typeof value === "number"
  || typeof value === "bigint"
  || typeof value === "boolean"
  || value instanceof Date
  || isValidDate(value)
  || Buffer.isBuffer(value)
  || value instanceof Uint8Array;

const isLookupModelInstance = (model: typeof Model, value: object): boolean => {
  const prototype = (model as unknown as { prototype?: unknown }).prototype;
  if (prototype === null || (typeof prototype !== "object" && typeof prototype !== "function")) return false;
  return Object.prototype.isPrototypeOf.call(prototype, value);
};

const addLookupKeyPath = (root: LookupKeyNode, path: string, column: ColumnMetadata): void => {
  if (path === "") return;
  let node = root;
  for (const part of path.split(".")) {
    let child = node.children.get(part);
    if (child === undefined) {
      child = { children: new Map() };
      node.children.set(part, child);
    }
    node = child;
  }
  node.column = column;
};

const buildLookupKeyTree = (metadata: EntityMetadata, columns: readonly ColumnMetadata[]): LookupKeyNode => {
  const root: LookupKeyNode = { children: new Map() };
  for (const column of columns) {
    const path = column.propertyPath ?? column.propertyName;
    addLookupKeyPath(root, path, column);
    const relation = column.relationMetadata;
    if (relation !== undefined) {
      const referenced = column.referencedColumn ?? relation.joinColumns?.[0]?.referencedColumn;
      const referencedPath = referenced?.propertyPath ?? referenced?.propertyName ?? "id";
      const parentPrefix = column.embeddedMetadata !== undefined && path.includes(".")
        ? `${path.slice(0, path.lastIndexOf("."))}.`
        : "";
      addLookupKeyPath(root, `${parentPrefix}${relation.propertyName}.${referencedPath}`, column);
    }
  }
  return root;
};

/** Every key an id map owns or inherits, including a class prototype getter and a non-enumerable own key. */
const lookupMapKeys = (value: object): string[] => {
  const seen = new Set<string>();
  const keys: string[] = [];
  const add = (key: string): void => {
    if (seen.has(key)) return;
    seen.add(key);
    keys.push(key);
  };
  if (Array.isArray(value)) {
    // An array's own `length` is an internal slot, not a key; its indices are outside the primary columns
    for (const key of Object.keys(value)) add(key);
  } else {
    for (const key of Object.getOwnPropertyNames(value)) add(key);
  }
  for (const key in value as Record<string, unknown>) add(key);
  let prototype: object | null = Object.getPrototypeOf(value);
  while (prototype !== null && prototype !== Object.prototype && prototype !== Array.prototype) {
    for (const key of Object.getOwnPropertyNames(prototype)) {
      if (key === "constructor") continue;
      const descriptor = Object.getOwnPropertyDescriptor(prototype, key);
      if (descriptor === undefined) continue;
      if (descriptor.get === undefined && typeof descriptor.value === "function") continue;
      add(key);
    }
    prototype = Object.getPrototypeOf(prototype);
  }
  return keys;
};

const LOOKUP_NUMERIC_TYPES: ReadonlySet<string> = new Set([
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
const LOOKUP_BOOLEAN_TYPES: ReadonlySet<string> = new Set(["boolean", "bool"]);
const LOOKUP_DECIMAL_LITERAL = /^[+-]?[0-9]+(?:\.[0-9]+)?$/;

const isNumericLookupColumn = (column: ColumnMetadata): boolean => {
  if (column.type === Number) return true;
  return typeof column.type === "string" && LOOKUP_NUMERIC_TYPES.has(column.type.toLowerCase());
};

const isBooleanLookupColumn = (column: ColumnMetadata): boolean => {
  if (column.type === Boolean) return true;
  return typeof column.type === "string" && LOOKUP_BOOLEAN_TYPES.has(column.type.toLowerCase());
};

const canonicalLookupDecimal = (text: string): string => {
  let sign = "";
  let body = text;
  if (body.startsWith("+")) body = body.slice(1);
  else if (body.startsWith("-")) {
    sign = "-";
    body = body.slice(1);
  }
  const dot = body.indexOf(".");
  let whole = dot === -1 ? body : body.slice(0, dot);
  let fraction = dot === -1 ? "" : body.slice(dot + 1);
  whole = whole.replace(/^0+(?=\d)/, "");
  if (whole === "") whole = "0";
  fraction = fraction.replace(/0+$/, "");
  if (whole === "0" && fraction === "") sign = "";
  return fraction === "" ? `${sign}${whole}` : `${sign}${whole}.${fraction}`;
};

const canonicalLookupNumeric = (value: unknown): string | undefined => {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return undefined;
    if (Object.is(value, -0)) return "0";
    const text = String(value);
    return LOOKUP_DECIMAL_LITERAL.test(text) ? canonicalLookupDecimal(text) : text;
  }
  if (typeof value === "string" && LOOKUP_DECIMAL_LITERAL.test(value)) {
    return canonicalLookupDecimal(value);
  }
  return undefined;
};

const canonicalLookupBoolean = (value: unknown): string | undefined => {
  if (value === true || value === 1 || value === "1") return "1";
  if (value === false || value === 0 || value === "0") return "0";
  return undefined;
};

/** Whether two fitted values for one id-map column name the same database value. */
const sameLookupMapValue = (column: ColumnMetadata, left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true;
  if (left instanceof Date && right instanceof Date) {
    return Object.is(Date.prototype.getTime.call(left), Date.prototype.getTime.call(right));
  }
  if (Buffer.isBuffer(left) && Buffer.isBuffer(right)) return left.equals(right);
  if (left instanceof Uint8Array && right instanceof Uint8Array) {
    if (left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (left[index] !== right[index]) return false;
    }
    return true;
  }
  if (isNumericLookupColumn(column)) {
    const leftNumber = canonicalLookupNumeric(left);
    const rightNumber = canonicalLookupNumeric(right);
    return leftNumber !== undefined && rightNumber !== undefined && leftNumber === rightNumber;
  }
  if (isBooleanLookupColumn(column)) {
    const leftBoolean = canonicalLookupBoolean(left);
    const rightBoolean = canonicalLookupBoolean(right);
    return leftBoolean !== undefined && rightBoolean !== undefined && leftBoolean === rightBoolean;
  }
  return false;
};

/**
 * Fits one already-read id value to its column: a value that does not fit and a `transformer.to` that throws are
 * misses; only the transformer call is caught, so a throwing getter on the input keeps rejecting.
 */
const fitLookupValue = (raw: unknown, column: ColumnMetadata): LookupColumnValue | undefined => {
  if (raw === null || raw === undefined) return undefined;
  if (column.transformer !== undefined) {
    let transformed: unknown;
    try {
      transformed = transformTo(column.transformer, raw);
    } catch {
      return undefined;
    }
    if (isJsonColumn(column)) return { column, bound: transformed };
    const fit = fitColumnDatabaseValue(transformed, column);
    if (!fit.ok) return undefined;
    return { column, bound: fit.value };
  }
  const fit = fitColumnValue(raw, column);
  if (!fit.ok) return undefined;
  return { column, bound: fit.value };
};

interface LookupIdMapRead {
  readonly raw: Map<ColumnMetadata, unknown[]>;
  miss: boolean;
}

/**
 * Reads every key of an id map once: checks the key against the primary-column tree, records its non-empty value for
 * the leaf column, and recurses into embedded/relation containers. In a container slot only `null`, `undefined` and an
 * object without keys are empty; any other non-readable value marks the whole map a miss. Empty entries are skipped; a
 * getter that throws propagates. After the whole map is read, every primary column must have a fitted value.
 */
const readLookupIdMapNode = (
  value: object,
  node: LookupKeyNode,
  path: string,
  method: LookupMethod,
  metadata: EntityMetadata,
  read: LookupIdMapRead,
): void => {
  for (const key of lookupMapKeys(value)) {
    const fullPath = path === "" ? key : `${path}.${key}`;
    const child = node.children.get(key);
    if (child === undefined) {
      throw new ModelError(errors.idLookupKey(method, metadata.targetName, key, fullPath));
    }
    const entry = (value as Record<string, unknown>)[key];
    if (child.column !== undefined && child.children.size === 0) {
      if (entry === null || entry === undefined) continue;
      const entries = read.raw.get(child.column);
      if (entries === undefined) read.raw.set(child.column, [entry]);
      else entries.push(entry);
      continue;
    }
    if (entry === null || entry === undefined) continue;
    if (
      typeof entry !== "object"
      || entry instanceof Date
      || Buffer.isBuffer(entry)
      || ArrayBuffer.isView(entry)
    ) {
      read.miss = true;
      continue;
    }
    readLookupIdMapNode(entry, child, fullPath, method, metadata, read);
  }
};

const readLookupIdMapValues = (
  metadata: EntityMetadata,
  source: object,
  method: LookupMethod,
): LookupColumnValue[] | undefined => {
  const primaryColumns = metadata.primaryColumns ?? [];
  if (primaryColumns.length === 0) {
    throw new ModelError(errors.noPrimaryKey(metadata.targetName));
  }
  const read: LookupIdMapRead = { raw: new Map(), miss: false };
  readLookupIdMapNode(
    source,
    buildLookupKeyTree(metadata, primaryColumns),
    "",
    method,
    metadata,
    read,
  );
  if (read.miss) return undefined;
  const values: LookupColumnValue[] = [];
  for (const column of primaryColumns) {
    const entries = read.raw.get(column);
    if (entries === undefined || entries.length === 0) return undefined;
    let fitted: LookupColumnValue | undefined;
    for (const entry of entries) {
      const candidate = fitLookupValue(entry, column);
      if (candidate === undefined) return undefined;
      if (fitted === undefined) fitted = candidate;
      else if (!sameLookupMapValue(column, fitted.bound, candidate.bound)) return undefined;
    }
    if (fitted === undefined) return undefined;
    values.push(fitted);
  }
  return values;
};

const readLookupEntityValues = (metadata: EntityMetadata, source: object): LookupColumnValue[] | undefined => {
  const primaryColumns = metadata.primaryColumns ?? [];
  if (primaryColumns.length === 0) {
    throw new ModelError(errors.noPrimaryKey(metadata.targetName));
  }
  const values: LookupColumnValue[] = [];
  for (const column of primaryColumns) {
    const raw = typeof column.getEntityValue === "function"
      ? column.getEntityValue(source)
      : (source as Record<string, unknown>)[column.propertyName];
    const fitted = fitLookupValue(raw, column);
    if (fitted === undefined) return undefined;
    values.push(fitted);
  }
  return values;
};

/** Builds a where map from the column's metadata path, never from createValueMap()'s value conversion. */
const lookupColumnValueMap = (column: ColumnMetadata, value: unknown): Record<string, unknown> => {
  const path = column.propertyPath ?? column.propertyName;
  const parts = path.split(".");
  const root: Record<string, unknown> = {};
  let target = root;
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]!;
    if (index === parts.length - 1) {
      Object.defineProperty(target, part, { value, enumerable: true, writable: true, configurable: true });
    } else {
      const child: Record<string, unknown> = {};
      Object.defineProperty(target, part, { value: child, enumerable: true, writable: true, configurable: true });
      target = child;
    }
  }
  return root;
};

/** Merges column-shaped id maps (embedded keys keep their nested object) without prototype setters. */
const mergeLookupMaps = (target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> => {
  for (const [key, value] of Object.entries(source)) {
    const existing = Object.prototype.hasOwnProperty.call(target, key) ? target[key] : undefined;
    if (
      value !== null
      && typeof value === "object"
      && isPlainObject(value)
      && existing !== null
      && typeof existing === "object"
      && isPlainObject(existing)
    ) {
      mergeLookupMaps(existing as Record<string, unknown>, value as Record<string, unknown>);
    } else {
      Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
    }
  }
  return target;
};

/**
 * A transformer primary key is bound once from its fitted database value through a Raw() named parameter, so the
 * guard's type check and TypeORM's query build do not apply `transformer.to` again.
 */
const lookupConditionValue = (column: ColumnMetadata, bound: unknown, state: LookupParameterState): unknown => {
  if (column.transformer === undefined) return bound;
  const name = `laratype_id_${state.next++}`;
  return Raw((alias) => `${alias} = :${name}`, { [name]: bound });
};

const lookupListConditionValue = (
  column: ColumnMetadata,
  bounds: readonly unknown[],
  state: LookupParameterState,
): unknown => {
  if (column.transformer === undefined) return In(bounds as unknown[]);
  const names = bounds.map(() => `laratype_id_${state.next++}`);
  const parameters: Record<string, unknown> = {};
  names.forEach((name, index) => {
    parameters[name] = bounds[index];
  });
  return Raw((alias) => `${alias} IN (${names.map((name) => `:${name}`).join(", ")})`, parameters);
};

const lookupMapWhere = (
  values: readonly LookupColumnValue[],
  state: LookupParameterState,
): Record<string, unknown> => {
  const where: Record<string, unknown> = {};
  for (const { column, bound } of values) {
    const condition = lookupConditionValue(column, bound, state);
    mergeLookupMaps(where, lookupColumnValueMap(column, condition));
  }
  internalLookupWheres.add(where);
  return where;
};

/** Resolves a primitive id through the shared primary-key resolver, or `undefined` when it does not fit. */
const resolvePrimitiveLookup = (
  model: typeof Model,
  metadata: EntityMetadata,
  id: unknown,
): LookupColumnValue | undefined => {
  const target = resolvePrimaryIdColumn(model, metadata);
  return fitLookupValue(id, target.column);
};

/** Reads an entity instance by its mapped primary key, or an id map by its mapped primary key columns. */
const resolveObjectLookup = (
  model: typeof Model,
  metadata: EntityMetadata,
  id: object,
  method: LookupMethod,
): LookupColumnValue[] | undefined =>
  isLookupModelInstance(model, id)
    ? readLookupEntityValues(metadata, id)
    : readLookupIdMapValues(metadata, id, method);

const fillableGuard = (input: Record<string, any>, fillable: string[]) => {
  const result: Record<string, any> = {};
  for (const key in input) {
    if(fillable.includes(key)) {
      result[key] = input[key];
    }
  }
  return result;
}

export default class Model extends BaseEntity {
  
  static readonly fillable: string[] = [];

  /**
   * The credential column: `save()`, `update()` and `updateFor()` hash a plain value in it, and `findOneBy()` refuses
   * it. A model that stores the password in another column overrides it, and the guard's `passwordField` names the same.
   */
  static readonly passwordField: string = 'password';

  /**
   * The column a lookup by route uses when a model does not set `routeKeyName`; read from the TypeORM metadata, as
   * `ModelManagement.getPrimaryKeyFromModel` does in 0.5. A model with no primary column, or a composite primary key,
   * throws: the v1 Model needs one primary key (docs/v1/database.md › Model).
   */
  static get primaryKey(): string {
    const metadata = this.getRepository().metadata;
    const columns = metadata.primaryColumns;
    if (columns.length === 0) {
      throw new ModelError(errors.noPrimaryKey(metadata.targetName));
    }
    if (columns.length > 1) {
      throw new ModelError(
        errors.compositePrimaryKey(metadata.targetName, columns.map((column) => column.propertyName)),
      );
    }
    return columns[0]!.propertyName;
  }

  /**
   * The property `findByRouteKey()` filters on, the primary key when unset. It is a model property name, not a database
   * column name: `static override readonly routeKeyName = 'slug'` looks posts up by slug.
   */
  static readonly routeKeyName: string | undefined = undefined;

  /**
   * The typed query of this model (docs/v1/database.md › Model): `User.query().where('email', email).first()`.
   * The one-argument form is TypeORM's raw `query(sql, parameters)`, kept for 0.5 callers.
   */
  static query<T extends BaseEntity>(this: ModelClass<T>): ModelQueryBuilder<T>;

  /**
   * @deprecated Use `getRepository().query(sql, parameters)` for raw SQL: `query()` returns the query builder.
   */
  static query<T extends BaseEntity>(
    this: ModelClass<T>,
    sql: string,
    parameters?: readonly unknown[],
  ): Promise<any>;

  static query(sql?: string, parameters?: readonly unknown[]): any {
    if (sql === undefined) {
      return new ModelQueryBuilder(this.getRepository());
    }
    return super.query(sql, parameters as unknown[] | undefined);
  }

  /**
   * Finds one model by its primary key. A string, number or bigint is the key; no argument, `undefined` or an
   * options object keeps TypeORM's list form (0.5 compatibility). A missing key resolves `null`, and so do a key that
   * does not fit the column `primaryKey` names and a `transformer.to` that throws on the key.
   *
   * Never pass request input to the list form: use `findOrFail()` or `query().where()` for request input.
   */
  static find<T extends BaseEntity>(
    this: ModelClass<T>,
    id: PrimaryKeyValue,
  ): Promise<T | null>;

  /** The 0.5 / TypeORM list form: every entity, or the one `options` select. */
  static find<T extends BaseEntity>(
    this: ModelClass<T>,
    options?: FindManyOptions<T>,
  ): Promise<T[]>;

  static async find(idOrOptions?: any): Promise<any> {
    if (typeof idOrOptions === "string" || typeof idOrOptions === "number" || typeof idOrOptions === "bigint") {
      const metadata = this.getRepository().metadata;
      const resolved = resolvePrimitiveLookup(this as unknown as typeof Model, metadata, idOrOptions);
      if (resolved === undefined) return null;
      const where = lookupMapWhere([resolved], { next: 0 });
      return this.findOne({ where } as FindOneOptions<Model>);
    }
    return super.find(guardOptionsWhere(idOrOptions, this.getRepository().metadata));
  }

  /**
   * The options form of `exists`: a present `where` key runs through the same guard as `findOneBy()` (A10 #464).
   */
  static async exists<T extends BaseEntity>(
    this: ModelClass<T>,
    options?: FindManyOptions<T>,
  ): Promise<boolean> {
    const guarded = options === undefined ? options : guardOptionsWhere(options, this.getRepository().metadata);
    return super.exists(guarded as never);
  }

  /**
   * The options form of `count`: a present `where` key runs through the same guard as `findOneBy()` (A10 #464).
   */
  static async count<T extends BaseEntity>(
    this: ModelClass<T>,
    options?: FindManyOptions<T>,
  ): Promise<number> {
    const guarded = options === undefined ? options : guardOptionsWhere(options, this.getRepository().metadata);
    return super.count(guarded as never);
  }

  /**
   * `existsBy(where)` through the same guard as `findOneBy()` (A10 #464); an omitted argument keeps TypeORM's meaning.
   */
  static async existsBy<T extends BaseEntity>(
    this: ModelClass<T>,
    where: FindOptionsWhere<T>,
  ): Promise<boolean> {
    const metadata = this.getRepository().metadata;
    const guarded = guardFinderWhere(arguments.length > 0, where, metadata);
    return super.existsBy(guarded as never);
  }

  /**
   * `countBy(where)` through the same guard as `findOneBy()` (A10 #464); an omitted argument keeps TypeORM's meaning.
   */
  static async countBy<T extends BaseEntity>(
    this: ModelClass<T>,
    where: FindOptionsWhere<T>,
  ): Promise<number> {
    const metadata = this.getRepository().metadata;
    const guarded = guardFinderWhere(arguments.length > 0, where, metadata);
    return super.countBy(guarded as never);
  }

  /** `sum(columnName, where)` through the same guard; an omitted `where` keeps TypeORM's all-rows meaning (A10 #464). */
  static async sum<T extends BaseEntity>(
    this: ModelClass<T>,
    columnName: PickKeysByType<T, number>,
    where: FindOptionsWhere<T>,
  ): Promise<number | null> {
    const metadata = this.getRepository().metadata;
    const guarded = guardFinderWhere(arguments.length >= 2, where, metadata);
    return super.sum(columnName as never, guarded as never);
  }

  /** `average(columnName, where)` through the same guard; an omitted `where` keeps TypeORM's all-rows meaning (A10 #464). */
  static async average<T extends BaseEntity>(
    this: ModelClass<T>,
    columnName: PickKeysByType<T, number>,
    where: FindOptionsWhere<T>,
  ): Promise<number | null> {
    const metadata = this.getRepository().metadata;
    const guarded = guardFinderWhere(arguments.length >= 2, where, metadata);
    return super.average(columnName as never, guarded as never);
  }

  /** `minimum(columnName, where)` through the same guard; an omitted `where` keeps TypeORM's all-rows meaning (A10 #464). */
  static async minimum<T extends BaseEntity>(
    this: ModelClass<T>,
    columnName: PickKeysByType<T, number>,
    where: FindOptionsWhere<T>,
  ): Promise<number | null> {
    const metadata = this.getRepository().metadata;
    const guarded = guardFinderWhere(arguments.length >= 2, where, metadata);
    return super.minimum(columnName as never, guarded as never);
  }

  /** `maximum(columnName, where)` through the same guard; an omitted `where` keeps TypeORM's all-rows meaning (A10 #464). */
  static async maximum<T extends BaseEntity>(
    this: ModelClass<T>,
    columnName: PickKeysByType<T, number>,
    where: FindOptionsWhere<T>,
  ): Promise<number | null> {
    const metadata = this.getRepository().metadata;
    const guarded = guardFinderWhere(arguments.length >= 2, where, metadata);
    return super.maximum(columnName as never, guarded as never);
  }

  /**
   * Finds one model by its primary key, or throws `ModelNotFoundException` (an HTTP 404 through the existing
   * exception filter) instead of resolving `null`. A non-primitive key or a non-finite number is refused: unlike
   * `find()`, it never falls through to the 0.5 list form, so request input can go here (docs/v1/database.md › Model).
   */
  static findOrFail<T extends BaseEntity>(
    this: ModelClass<T>,
    id: PrimaryKeyValue,
  ): Promise<T>;

  static async findOrFail(id: PrimaryKeyValue): Promise<any> {
    if (!isPrimaryKeyValue(id)) {
      throw new ModelError(errors.findOrFailId(this.getRepository().metadata.targetName, id));
    }
    const found = await this.find(id);
    if (found === null || found === undefined) {
      throw new ModelNotFoundException(this.getRepository().metadata.targetName, id);
    }
    return found;
  }

  /**
   * Looks a model up by its route key (docs/v1/database.md › BindableModel): `routeKeyName`, or the primary key.
   * The raw path string is converted to the route key column's type first (or through the column's transformer, whose
   * result is checked against the column's type), and a key that cannot convert or a transformer that throws resolves
   * `null`. The lookup goes through `findOne`, so eager relations and a single row match a plain key.
   *
   * `scope` (H14 #163, `r.scopeBindings()`) scopes the lookup to the models already bound for the route's earlier path
   * params: each is matched through this model's relation to it, with its referenced column value bound as a
   * parameter. A parent that is missing (a `null` key), another parent's child, or no row resolves `null`; a model with
   * no relation to a parent, a relation without an owning join column and a parent value that is not loaded are
   * configuration errors. `scope` must be declared as a plain second parameter: `Function.length` is what the router
   * checks, and a default or rest parameter does not count.
   */
  static findByRouteKey<T extends BaseEntity>(
    this: ModelClass<T>,
    key: string,
    scope?: Readonly<Record<string, object>>,
  ): Promise<T | null>;

  static async findByRouteKey(key: string, scope?: Readonly<Record<string, object>>): Promise<any> {
    const { property, column, driver, metadata } = routeKeyColumn(this);
    // The route key is a path string: a JS caller's other type is a miss, never a coercion or a throw
    if (typeof key !== "string") {
      return null;
    }
    const conditions = scope === undefined || Object.keys(scope).length === 0 ? [] : scopeConditions(this, metadata, scope);
    // A parent key that references no row: no child can match it
    if (conditions === undefined) {
      return null;
    }
    // The route-key condition and a join column cannot be the same column: one where-entry would overwrite the other
    if (conditions.some((condition) => condition.property === property)) {
      throw new ModelError(errors.scopeRouteKey(metadata.targetName, property));
    }
    let routeKey: ScalarValue | undefined;
    try {
      // A transformer owns the conversion: the path string is what getRouteKey() emitted, so transformer.to takes it
      const converted = column.transformer === undefined
        ? convertRouteKey(column, key, driver)
        : transformTo(column.transformer, key);
      if (converted === undefined || !isScalarValue(converted)) {
        return null;
      }
      // A transformed value is in the column's database representation, so the plain path's type rule applies to it
      routeKey = checkRouteKeyType(column, converted, driver);
    } catch {
      // A throwing transformer (or a value whose scalar check throws, such as a hostile Proxy) is a 404, not a 500
      return null;
    }
    if (routeKey === undefined) {
      return null;
    }
    // A key that does not fit the route key column is a miss (the same 404 as a missing row), never an error. A
    // column transformer's route key was already checked by checkRouteKeyType() above.
    if (column.transformer === undefined && !fitColumnDatabaseValue(routeKey, column).ok) {
      return null;
    }
    if (column.transformer === undefined && conditions.length === 0) {
      // SQL Server types a plain `time` bind as a `Time` parameter, whose tedious validator runs Date.parse on the
      // string (NaN for time-only text) and rejects it. The raw form keeps the exact text, fractional digits
      // included, and SQL Server converts the untyped parameter to time.
      if (driver === "mssql" && TIME_TYPES.includes(column.type)) {
        return findOneByRouteKey(this, column, routeKey, conditions);
      }
      return this.findOne({ where: lookupColumnValueMap(column, routeKey) } as FindOneOptions<Model>);
    }
    return findOneByRouteKey(this, column, routeKey, conditions);
  }

  /**
   * Saves all given entities in the database.
   * If entities do not exist in the database then inserts, otherwise updates.
   */
  static save<T extends BaseEntity>(
    this: ModelClass<T>,
    entities: Array<DeepPartial<T> | TrustedInput<T>>,
    options?: SaveOptions,
  ): Promise<T[]>;
  /**
   * Saves a given entity in the database.
   * If entity does not exist in the database then inserts, otherwise updates.
   */
  static save<T extends BaseEntity>(
    this: ModelClass<T>,
    entity: DeepPartial<T> | TrustedInput<T>,
    options?: SaveOptions,
  ): Promise<T>;

  static async save(data: any, options?: SaveOptions) {
    if(Array.isArray(data)) {
      const input: Record<string, any>[] = [];
      // Sequential: each derivation costs 16 MiB, so an array must not queue one per row at once
      for (const item of data) {
        input.push(await cast(this.name, fillableGuard(item, this.fillable), this.passwordField));
      }
      return super.save(input, options);
    }

    const input = await cast(this.name, fillableGuard(data, this.fillable), this.passwordField);
    return super.save(input, options);
  }

  static update<T extends BaseEntity>(
    this: ModelClass<T>,
    criteria: any,
    data: QueryDeepPartialEntity<T> | TrustedInput<T>,
  ): Promise<UpdateResult>;

  static async update(criteria: any, data: any): Promise<UpdateResult> {
    const repository = this.getRepository();
    const where = compileWriteCriteria(this, repository.metadata, criteria, "update");
    const input = await cast(this.name, fillableGuard(data, this.fillable), this.passwordField);
    const query = repository.createQueryBuilder().update(repository.metadata.target).set(input);
    query.where(where.sql, where.parameters);
    return query.execute();
  }

  /**
   * Updates the given model with provided data.
   */
  static updateFor<T extends BaseEntity>(
    this: ModelClass<T>,
    model: T,
    data: DeepPartial<T> | TrustedInput<T>,
  ): Promise<T>;

  static async updateFor(model: any, data: any) {
    const input = await cast(this.name, fillableGuard(data, this.fillable), this.passwordField);
    for (const field in input) {
      if(Object.prototype.hasOwnProperty.call(model, field)) {
        model[field] = input[field];
      }
    }

    await model.save();
    return model;
  }

  /**
   * Finds first entity that matches given conditions. A nested entity becomes its primary-key map before the query, so
   * TypeORM never compares the non-key columns of a loaded row or an unsaved one; an entity without a full primitive
   * primary key rejects, and a where object that names the credential column rejects too.
   */
  static findOneBy<T extends BaseEntity>(this: ModelClass<T>, where: FindOptionsWhere<T>): any;

  // Not cast: a salted password hash never matches in a where clause; check it with Hash.check() after the lookup
  static async findOneBy(where: any): Promise<any> {
    // The credential column is a model setting: a top-level lookup by it is refused before the metadata read, and a root
    // OR array is checked here too because each branch is a where object of this model.
    const credentialField = typeof this.passwordField === "string" ? this.passwordField : "password";
    const hasCredential = (value: unknown): boolean =>
      value !== null && typeof value === "object" && !Array.isArray(value)
      && Object.prototype.hasOwnProperty.call(value, credentialField);
    if (hasCredential(where) || (Array.isArray(where) && where.some(hasCredential))) {
      throw new Error(passwordLookup);
    }
    // A nested entity is matched by its key only: its other columns (a credential, a reset token) never reach the SQL,
    // every relation value must be a real filter, and a where that sets no condition is refused.
    const rewritten = rewriteWhereRoot(where, this.getRepository().metadata);
    return super.findOneBy(rewritten as FindOptionsWhere<BaseEntity>);
  }

  /**
   * The value of this model's route key (docs/v1/database.md › BindableModel): `static routeKeyName`, or the primary
   * key, in the type the column declares. The column must be loaded: a partial select that omits it throws instead of
   * emitting an unusable `undefined`. A value a transformer's `from` hydrated as an object, or any other non-route-key
   * value, throws too.
   */
  getRouteKey(): string | number | bigint | boolean | Date {
    const model = this.constructor as typeof Model;
    const { metadata, property } = routeKeyColumn(model);
    // A route key inside an embed is read along its property path
    const value = property.split(".").reduce<unknown>((target, part) => (target as Record<string, unknown> | null | undefined)?.[part], this);
    // A falsey key (0, false, "", 0n) is valid; a missing or null one is not loaded and cannot route
    if (value === undefined || value === null) {
      throw new ModelError(errors.missingRouteKey(metadata.targetName, property));
    }
    // A transformer.from() can hydrate an object, which no route consumer can serialize: refuse it at the source
    if (!isRouteKeyValue(value)) {
      throw new ModelError(errors.routeKeyNotScalar(metadata.targetName, property, value));
    }
    return value;
  }
}

/**
 * The inherited finders whose return type mentions T are attached to Model as runtime overrides after the class:
 * a class static override of BaseEntity's generic `this` methods breaks TypeScript's static-side check, while these
 * functions keep the inherited TypeORM signatures and return types unchanged (A10 #464, docs/v1/database.md › Model).
 */
async function guardedFindOne<T extends BaseEntity>(
  this: ModelClass<T>,
  options: FindOneOptions<T>,
): Promise<T | null> {
  const guarded = guardOptionsWhere(options, this.getRepository().metadata);
  const base = BaseEntity.findOne as unknown as (this: unknown, options: unknown) => Promise<T | null>;
  return base.call(this, guarded);
}

async function guardedFindOneOrFail<T extends BaseEntity>(
  this: ModelClass<T>,
  options: FindOneOptions<T>,
): Promise<T> {
  const guarded = guardOptionsWhere(options, this.getRepository().metadata);
  const base = BaseEntity.findOneOrFail as unknown as (this: unknown, options: unknown) => Promise<T>;
  return base.call(this, guarded);
}

async function guardedFindAndCount<T extends BaseEntity>(
  this: ModelClass<T>,
  options?: FindManyOptions<T>,
): Promise<[T[], number]> {
  const guarded = options === undefined ? options : guardOptionsWhere(options, this.getRepository().metadata);
  const base = BaseEntity.findAndCount as unknown as (this: unknown, options: unknown) => Promise<[T[], number]>;
  return base.call(this, guarded);
}

async function guardedFindBy<T extends BaseEntity>(
  this: ModelClass<T>,
  where: FindOptionsWhere<T>,
): Promise<T[]> {
  const metadata = this.getRepository().metadata;
  const guarded = guardFinderWhere(arguments.length > 0, where, metadata);
  const base = BaseEntity.findBy as unknown as (this: unknown, where: unknown) => Promise<T[]>;
  return base.call(this, guarded);
}

async function guardedFindOneByOrFail<T extends BaseEntity>(
  this: ModelClass<T>,
  where: FindOptionsWhere<T>,
): Promise<T> {
  const metadata = this.getRepository().metadata;
  const guarded = guardFinderWhere(arguments.length > 0, where, metadata);
  const base = BaseEntity.findOneByOrFail as unknown as (this: unknown, where: unknown) => Promise<T>;
  return base.call(this, guarded);
}

async function guardedFindAndCountBy<T extends BaseEntity>(
  this: ModelClass<T>,
  where: FindOptionsWhere<T>,
): Promise<[T[], number]> {
  const metadata = this.getRepository().metadata;
  const guarded = guardFinderWhere(arguments.length > 0, where, metadata);
  const base = BaseEntity.findAndCountBy as unknown as (this: unknown, where: unknown) => Promise<[T[], number]>;
  return base.call(this, guarded);
}

/** `Model.delete(criteria)` through the write guard and the same compiled where as `update()` (A11). */
async function guardedDelete<T extends BaseEntity>(this: ModelClass<T>, criteria: any): Promise<DeleteResult> {
  const repository = this.getRepository();
  const where = compileWriteCriteria(this as unknown as typeof Model, repository.metadata, criteria, "delete");
  const query = repository.createQueryBuilder().delete().from(repository.metadata.target);
  query.where(where.sql, where.parameters);
  return query.execute();
}

/**
 * `findByIds(ids)` (A12 #477): on a single primary key every id (primitive, entity instance or id map) that names the
 * same column goes into one `In` condition; a composite key's id maps become OR branches over the mapped primary key
 * columns, and ids that do not fit are left out. A non-array rejects with `TypeError`; an empty result set resolves
 * `[]` without a query.
 */
async function guardedFindByIds<T extends BaseEntity>(this: ModelClass<T>, ids: any[]): Promise<T[]> {
  const repository = this.getRepository();
  const metadata = repository.metadata;
  const model = this as unknown as typeof Model;
  if (!Array.isArray(ids)) {
    throw new TypeError(errors.findByIdsIds(metadata.targetName, ids));
  }
  const singleKey = (metadata.primaryColumns ?? []).length === 1;
  const singleValues = new Map<ColumnMetadata, unknown[]>();
  const addSingleValue = (value: LookupColumnValue): void => {
    const bounds = singleValues.get(value.column);
    if (bounds === undefined) singleValues.set(value.column, [value.bound]);
    else bounds.push(value.bound);
  };
  let primitiveColumn: ColumnMetadata | undefined;
  const mapEntries: LookupColumnValue[][] = [];
  for (let index = 0; index < ids.length; index += 1) {
    const id = ids[index];
    if (id === null || id === undefined) continue;
    if (isPrimitiveLookupId(id)) {
      if (primitiveColumn === undefined) {
        primitiveColumn = resolvePrimaryIdColumn(model, metadata).column;
      }
      const fitted = fitLookupValue(id, primitiveColumn);
      if (fitted !== undefined) addSingleValue(fitted);
      continue;
    }
    if (typeof id !== "object") continue;
    const values = resolveObjectLookup(model, metadata, id as object, "findByIds");
    if (values === undefined) continue;
    if (singleKey && values.length === 1) {
      addSingleValue(values[0]!);
    } else {
      mapEntries.push(values);
    }
  }
  const state: LookupParameterState = { next: 0 };
  const branches: unknown[] = [];
  for (const [column, bounds] of singleValues) {
    const condition = lookupListConditionValue(column, bounds, state);
    branches.push(mergeLookupMaps({}, lookupColumnValueMap(column, condition)));
  }
  for (const values of mapEntries) {
    branches.push(lookupMapWhere(values, state));
  }
  if (branches.length === 0) return [];
  const where = branches.length === 1 ? branches[0]! : branches;
  internalLookupWheres.add(where as object);
  const finder = this as unknown as { find(options: unknown): Promise<T[]> };
  return finder.find({ where });
}

/**
 * `findOneById(id)` (A12 #477): a primitive id names the resolved column, an entity instance uses its mapped primary
 * key, and any other object is an id map read by the mapped primary columns only. A miss resolves `null` before any
 * query; a key outside the primary columns in an id map rejects.
 */
async function guardedFindOneById<T extends BaseEntity>(this: ModelClass<T>, id: any): Promise<T | null> {
  const repository = this.getRepository();
  const metadata = repository.metadata;
  const model = this as unknown as typeof Model;
  if (id === null || id === undefined) return null;
  let values: LookupColumnValue[] | undefined;
  if (isPrimitiveLookupId(id)) {
    const resolved = resolvePrimitiveLookup(model, metadata, id);
    if (resolved === undefined) return null;
    values = [resolved];
  } else if (typeof id === "object") {
    values = resolveObjectLookup(model, metadata, id as object, "findOneById");
    if (values === undefined) return null;
  } else {
    return null;
  }
  const where = lookupMapWhere(values, { next: 0 });
  const finder = this as unknown as { findOne(options: unknown): Promise<T | null> };
  return finder.findOne({ where });
}

/** `preload(entityLike)` with a primary key that does not fit resolved `undefined` before any query (A11). */
async function guardedPreload<T extends BaseEntity>(
  this: ModelClass<T>,
  entityLike: DeepPartial<T>,
): Promise<T | undefined> {
  const repository = this.getRepository();
  const metadata = repository.metadata;
  const values: unknown[] = [];
  let missing = false;
  for (const column of metadata.primaryColumns) {
    let value: unknown;
    try {
      value = column.getEntityValue(entityLike as object);
    } catch {
      return undefined;
    }
    if (value === null || value === undefined) {
      missing = true;
      break;
    }
    values.push(value);
  }
  if (!missing) {
    try {
      for (let index = 0; index < metadata.primaryColumns.length; index += 1) {
        if (!fitColumnValue(values[index], metadata.primaryColumns[index]!).ok) return undefined;
      }
    } catch {
      return undefined;
    }
  }
  const preloader = repository as unknown as { preload(like: unknown): Promise<T | undefined> };
  return preloader.preload(entityLike);
}

Object.assign(Model, {
  findOne: guardedFindOne,
  findOneOrFail: guardedFindOneOrFail,
  findAndCount: guardedFindAndCount,
  findBy: guardedFindBy,
  findOneByOrFail: guardedFindOneByOrFail,
  findAndCountBy: guardedFindAndCountBy,
  delete: guardedDelete,
  findByIds: guardedFindByIds,
  findOneById: guardedFindOneById,
  preload: guardedPreload,
});
