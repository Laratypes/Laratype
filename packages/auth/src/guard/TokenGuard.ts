import type { Request } from "@laratype/http";
import { Model, ModelQueryBuilder, type EntityMetadata, type Repository } from "@laratype/database";
import { Facade } from "@laratype/core";
import { Hash, ModelManagement, InternalException } from "@laratype/support";
import type { Hasher } from "@laratype/support";
import JWTVerification from "../verifications/jwt";
import UnsupportedVerificationModeException from "../exceptions/UnsupportVerificationModeException";
import { applyLookupScope, type LookupQueryBuilder } from "./lookupScope";
import { passwordFieldOf } from "./passwordField";
import type { GuardConfig } from "./tokens";

const ALIAS = "user";

/** The pending dummy hash of each Hasher class, so an unknown user takes as long as a wrong password on it. */
const dummyHashes = new WeakMap<object, Promise<string>>();

/** The Hasher the `Hash` facade resolves for this dummy check, so its build and its check run the same instance. */
const activeHasher = (): Hasher => Facade.getFacadeApplication().make(Hash.accessor);

/**
 * The dummy hash's cache key: the Hasher's class, not the instance, so a transient binding of one class (a provider's
 * `bind(Hasher, CustomHasher)`) shares one dummy instead of building one per check. An instance without its own class
 * (a null-prototype object, or an object literal whose constructor is `Object`) is its own key, so two object-literal
 * Hashers never share a dummy. A hostile Hasher whose `constructor` read throws (a Proxy, or an own getter) is keyed by
 * its instance too: the login must still check a dummy rather than fail the read before the check.
 */
const hasherKey = (hasher: Hasher): object => {
  try {
    const type: unknown = hasher.constructor;
    return typeof type === "function" && type !== Object ? type : hasher;
  } catch {
    return hasher;
  }
};

/** The dummy hash of `hasher`'s key, built once; a rejected build is dropped so the next request retries it. */
const dummyHash = (hasher: Hasher): Promise<string> => {
  const key = hasherKey(hasher);
  let pending = dummyHashes.get(key);
  if (!pending) {
    pending = hasher.makeAsync("").catch((error) => {
      dummyHashes.delete(key);
      throw error;
    });
    dummyHashes.set(key, pending);
  }
  return pending;
};

/** A value a lookup can compare in the query: a string, a boolean, or a finite number. */
const isLookupValue = (value: unknown): value is string | boolean | number =>
  typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value));

/** One primary column: `propertyPath` nests a column inside an embed (`data.region`). */
interface PrimaryColumn {
  propertyName: string;
  propertyPath?: string;
}

/** The slice of a model a token lookup and the rehash update need: its name and its primary columns. */
interface PrimaryKeyModel {
  name: string;
  getRepository(): {
    metadata?: {
      primaryColumns?: PrimaryColumn[];
      /** The primary columns' values of one row; a null part stays in the map, a missing one drops it. */
      getEntityIdMap?(row: unknown): Record<string, unknown> | undefined;
    };
  };
}

/** The token lookup's query builder: the shared scope operations plus reading its one row. */
interface LookupQuery extends LookupQueryBuilder {
  getOne(): Promise<unknown>;
}

/** A model a token lookup can use: the primary key metadata plus its `findOneBy(where)` lookup. */
interface TokenLookupModel extends PrimaryKeyModel {
  findOneBy(where: Record<string, unknown>): Promise<unknown>;
  createQueryBuilder?(alias?: string): LookupQuery;
}

/**
 * The primary key's property name, read from the metadata. A token names a user by one value, so a model without a
 * primary column, with a composite key or with a key inside an embed is a configuration error.
 */
const primaryKeyOf = (model: PrimaryKeyModel): string => {
  const columns = model.getRepository().metadata?.primaryColumns;
  const column = columns?.[0];
  if (!column) {
    throw new InternalException(`[@laratype/auth] Model ${model.name} does not have a primary key defined.`);
  }
  if (columns.length > 1 || (column.propertyPath ?? column.propertyName) !== column.propertyName) {
    throw new InternalException(
      `[@laratype/auth] Model ${model.name} has a composite or embedded primary key; `
      + "a token guard needs a model with one top-level primary column.",
    );
  }
  return column.propertyName;
};

/**
 * Whether a thrown error is the refusal of the column value rule itself (docs/v1/database.md › Diagnostics). An error
 * a column transformer throws is passed on whatever its `code` is, so its stable prefix and code are both required.
 */
const isColumnRuleRefusal = (error: unknown): boolean => {
  try {
    if (!(error instanceof Error)) return false;
    const { code, message } = error as { code?: unknown; message?: unknown };
    return code === "COLUMN_VALUE_TYPE"
      && typeof message === "string"
      && (message.startsWith("[@laratype/database] where() ")
        || message.startsWith("[@laratype/database] findOneBy(): "));
  } catch {
    // An error that cannot be read is not the rule's refusal: the caller passes it on
    return false;
  }
};

/** Whether `name` is an embedded object itself, top-level or nested, refused as a lookup field. */
const isEmbedName = (metadata: EntityMetadata, name: string): boolean =>
  (metadata.allEmbeddeds ?? metadata.embeddeds ?? []).some((embedded) => embedded.propertyPath === name);

/** Whether `name` is a dotted path inside an embed, which TypeORM's object where reads with an undefined value. */
const isEmbeddedPath = (metadata: EntityMetadata, name: string): boolean =>
  (metadata.allEmbeddeds ?? metadata.embeddeds ?? []).some((embedded) => name.startsWith(`${embedded.propertyPath}.`));

/** Whether `name` is a relation whose foreign key is also a declared column, which TypeORM's object where reads undefined. */
const isDeclaredForeignKeyRelation = (metadata: EntityMetadata, name: string): boolean => {
  const relation = (metadata.relations ?? []).find(
    (candidate) =>
      candidate.propertyPath === name
      && (candidate.isManyToOne === true || candidate.isOneToOneOwner === true),
  );
  if (relation === undefined || relation.joinColumns?.length !== 1) return false;
  return relation.joinColumns[0]!.propertyName !== relation.propertyName;
};

/** The many-to-one or owning one-to-one relation whose property path is `name`, if any. */
const lookupRelation = (metadata: EntityMetadata, name: string): EntityMetadata["relations"][number] | undefined =>
  (metadata.relations ?? []).find(
    (relation) =>
      relation.propertyPath === name
      && (relation.isManyToOne === true || relation.isOneToOneOwner === true),
  );

/**
 * The column a lookup field name is checked against: a column whose `propertyPath` is `name` (a top-level column,
 * a declared foreign-key column or a relation's join column), else the single join column of a many-to-one or owning
 * one-to-one relation whose `propertyPath` is `name`.
 */
const lookupColumn = (metadata: EntityMetadata, name: string): EntityMetadata["columns"][number] | undefined => {
  const column = (metadata.columns ?? []).find((candidate) => candidate.propertyPath === name);
  if (column !== undefined) return column;
  const relation = lookupRelation(metadata, name);
  return relation?.joinColumns?.length === 1 ? relation.joinColumns[0] : undefined;
};

/** Whether `name` is a many-to-one or owning one-to-one relation with two or more join columns. */
const isCompositeRelation = (metadata: EntityMetadata, name: string): boolean => {
  const relation = lookupRelation(metadata, name);
  return relation !== undefined && (relation.joinColumns?.length ?? 0) >= 2;
};

/**
 * Looks a model up by a token id through `findOneBy({ [primaryKey]: id })`: the id is tried as given first, and only
 * when that lookup is refused with `COLUMN_VALUE_TYPE` and the id is a finite number is it tried once more as
 * `String(id)`. An id that is not a string, a finite number or a bigint answers `false` before any query; a second
 * refusal answers `false`; every other error rejects.
 */
const findUserByKey = async <T>(model: TokenLookupModel, id: unknown): Promise<T | false> => {
  const primaryKey = primaryKeyOf(model);
  if (typeof id !== "string" && typeof id !== "number" && typeof id !== "bigint") return false;
  if (typeof id === "number" && !Number.isFinite(id)) return false;
  const lookup = async (key: string | number | bigint): Promise<T | false> => {
    try {
      const user = (await model.findOneBy({ [primaryKey]: key })) as T | null | undefined;
      return user ?? false;
    } catch (error) {
      if (!isColumnRuleRefusal(error)) throw error;
      if (typeof key !== "number" || !Number.isFinite(key)) return false;
      return lookup(String(key));
    }
  };
  return lookup(id);
};

/** A primary column's value in the id map: an embed nests it under the embed's property (`{ data: { region } }`). */
const idPart = (id: Record<string, unknown>, column: PrimaryColumn): unknown =>
  (column.propertyPath ?? column.propertyName)
    .split(".")
    .reduce<unknown>((value, key) => (value as Record<string, unknown> | null | undefined)?.[key], id);

/**
 * The criteria naming one row by every primary column, or `undefined` when the model has no primary key, the row is
 * missing part of its key, or a part is null. A composite key's `model.getId()` is an object, so only the id map names
 * the row.
 */
const primaryKeyWhere = (model: PrimaryKeyModel, row: unknown): Record<string, unknown> | undefined => {
  const metadata = model.getRepository().metadata;
  // An update without a primary column would match every row the other criteria match
  if (!metadata?.primaryColumns?.length) return undefined;
  const id = metadata.getEntityIdMap?.(row);
  if (!id) return undefined;
  // TypeORM keeps a null part in the id map, and `= NULL` matches no row (or another shape may match another row)
  if (metadata.primaryColumns.some((column) => {
    const part = idPart(id, column);
    return part === null || part === undefined;
  })) {
    return undefined;
  }
  return id;
};

/**
 * Whether `model` overrides the static createQueryBuilder(), directly or through a parent class. A model class from
 * another copy of the package inherits the same TypeORM BaseEntity method when TypeORM is shared, so it is not an
 * override; a copy that carries its own TypeORM compares unequal and takes the extra scope query below.
 */
const overridesCreateQueryBuilder = (model: PrimaryKeyModel): boolean => {
  const create = (model as { createQueryBuilder?: unknown }).createQueryBuilder;
  return typeof create === "function" && create !== Model.createQueryBuilder;
};

/**
 * Records that `record` was just used: one update of `last_used_at` only, addressed by the token model's full primary
 * key. A token model without a top-level `last_used_at` column that TypeORM may update has nothing to write.
 */
const markUsed = async (tokenModel: typeof Model, record: unknown): Promise<void> => {
  const repository = tokenModel.getRepository();
  if (!repository.metadata.findColumnWithPropertyPath("last_used_at")?.isUpdate) return;
  const key = primaryKeyWhere(tokenModel, record);
  // An update without the whole key could reach other records
  if (!key) {
    throw new InternalException(
      `[@laratype/auth] Model ${tokenModel.name} read a token record without its primary key; `
      + "a token model's query must select every primary column.",
    );
  }
  const values: Record<string, Date> = { last_used_at: new Date() };
  await repository.update(key, values);
};

/**
 * When the model overrides createQueryBuilder(), checks that the row findOneBy() loaded is still in that query scope:
 * one more query by the row's full primary key through the same helper. A model without the override gets no query.
 */
const userInModelScope = async (model: TokenLookupModel, user: unknown): Promise<boolean> => {
  if (!overridesCreateQueryBuilder(model) || typeof model.createQueryBuilder !== "function") return true;
  const criteria = primaryKeyWhere(model, user);
  if (!criteria) return false;
  const query = applyLookupScope(model.createQueryBuilder(ALIAS), { kind: "fields", fields: criteria });
  const row = await query.getOne();
  return row !== null && row !== undefined;
};

/**
 * The one dummy check a login that reaches a password check pays, so its duration only depends on the password, not the
 * account. The bound Hasher builds and checks it, so a rebind runs the new algorithm and cost. A rejected build answers
 * as a wrong password and is dropped, so the next request builds it again.
 */
const payDummyCheck = async (password: string): Promise<void> => {
  try {
    const hasher = activeHasher();
    await hasher.checkAsync(password, await dummyHash(hasher));
  } catch {
    // swallowed on purpose: the dummy check evens out the timing and never decides the login
  }
};

/** Whether a token record's model is one the guard loads: the provider itself, or a subclass of it. */
const isProviderModel = (model: unknown, provider: unknown): boolean => {
  if (model === provider) return true;
  return typeof model === "function" && typeof provider === "function" && model.prototype instanceof provider;
};

export type JWTSignOptions = {
  expiresIn?: number;
  name: string;
  abilities: string;
}

/**
 * A guard that authenticates a request by its bearer token, built by `AuthManager` from one entry of
 * `app/config/auth.ts` (A4 #151). Tokens are JWTs; with a PersonalAccessToken model, each token is also stored
 * and must have a live record.
 */
export default class TokenGuard<User = any> {

  constructor(
    /** The guard's key in `app/config/auth.ts`. */
    public readonly name: string,
    public readonly config: GuardConfig,
    /** The PersonalAccessToken model, when the app has one. */
    protected readonly tokenModel?: typeof Model,
  ) {}

  /** The bearer token of the request, read only through `request.bearerToken()` (A5 #288). */
  token(request: Request): string | undefined {
    return request.bearerToken() || undefined;
  }

  /** The user the request's bearer token belongs to, or `false`. */
  async user(request: Request): Promise<User | false> {
    const token = this.token(request);
    return token ? this.verify(token) : false;
  }

  /**
   * The user `token` belongs to, or `false` when it is unknown, expired, was issued for another guard or model, or
   * does not verify. A provider model (or the token's model) that does not have exactly one top-level primary column
   * throws `InternalException`. A stored token that verifies updates only its record's `last_used_at`.
   * The token record lookup applies the token model's query scope alongside `token` and `expires_at`. The user lookup
   * stays `findOneBy()`; when the user model overrides `createQueryBuilder()`, the found row is also checked by one more
   * query through the same helper by its full primary key, and a row outside that scope or without a complete key
   * answers `false` without writing `last_used_at`. A model without the override runs no extra query.
   */
  async verify(token: string): Promise<User | false> {
    let verificationMode: string = this.config.verification;
    let verifyRecord: any;

    if (this.tokenModel) {
      verifyRecord = await applyLookupScope(this.tokenModel.createQueryBuilder(this.tokenModel.name), {
        kind: "sql",
        sql: 'token = :token and expires_at > :expires_at',
        parameters: {
          token,
          expires_at: new Date(),
        },
      }).getOne();

      if (!verifyRecord) {
        return false;
      }

      verificationMode = verifyRecord.verification_type;
    }

    if (verificationMode !== 'jwt') {
      throw new UnsupportedVerificationModeException();
    }

    let decoded: any;
    try {
      decoded = await JWTVerification.verify(token);
    }
    catch (err) {
      return false;
    }

    // A token is signed for exactly one guard: a token issued by guard A never authenticates guard B (A6 #335)
    if (decoded.guard !== this.name) {
      return false;
    }

    const provider: typeof Model = this.config.provider;
    // A token names the model it was signed for (A6 #335): the provider itself without a token record, the record's
    // own model with one, so another model's token never authenticates this guard
    const type = decoded.payload?.type;

    if (!verifyRecord) {
      if (type !== provider.name) {
        return false;
      }
      // Without a token record nothing can revoke the token, so its user is loaded by the id it carries
      // issueToken() signs the primary key's value under `payload.id`, whatever the column is called
      const user = await findUserByKey<User>(provider as TokenLookupModel, decoded.payload?.id);
      if (!user || !(await userInModelScope(provider as TokenLookupModel, user))) return false;
      return user;
    }

    // The record names the model the token was issued for, so its own primary key loads the user, not always `id`
    const modelResource = ModelManagement.getModelByName(verifyRecord.tokenable_type);
    // A record of another model would load a different identity than the guard's provider, and the signed model must be
    // the record's (A6 #335)
    if (!modelResource || !isProviderModel(modelResource, provider) || type !== verifyRecord.tokenable_type) {
      return false;
    }
    const user = await findUserByKey<User>(modelResource as TokenLookupModel, verifyRecord.tokenable_id);

    if (!user || !(await userInModelScope(modelResource as TokenLookupModel, user))) {
      return false;
    }

    await markUsed(this.tokenModel!, verifyRecord);

    return user as User;
  }

  /**
   * The user of the guard's provider model matching `fields`, or `null`. `fields` carries the guard's
   * `passwordField` (the model's `passwordField`, `password` by default): the user is looked up by the other fields
   * only, and the password is then checked with `Hash.checkAsync()`, since a salted hash can't be matched in the
   * query and scrypt stays off the event loop. A hash from an older format (0.5's sha256) is replaced on a
   * successful login. Every lookup field whose name is a column property path, or the property path of a
   * many-to-one or owning one-to-one relation with one join column, must fit its column by the database column value
   * rule (docs/v1/database.md › Model) — a `transformer.to` that returns something other than a scalar resolves
   * `null` too. `ModelQueryBuilder.where()` checks the known fields before the lookup, while the lookup itself applies
   * the fields through TypeORM's object where after the model's scope, so a column transformer's `to` runs twice for
   * one attempt (the check and the query), as in `findOneBy()`. A value that does not fit its column, a composite
   * relation name (two or more join columns), the name of an embed (top-level or nested), a dotted path inside an
   * embed, or a relation whose foreign key is also a declared column answers `null` before any query and pays none; a
   * `transformer.to` that throws rejects, as before. A lookup transformer must return the same result for the same
   * input, because its `to` runs twice for one attempt (the check and the query). The lookup applies the query scope
   * the model sets itself: conditions, joins, `withDeleted()` and selects from `createQueryBuilder()` stay, the
   * model's conditions stay one unit and its parameters keep their values when a lookup field has the same name, and a
   * user outside that scope is answered as an unknown user. An unknown field, a relation that is not many-to-one or
   * owning one-to-one, or a leaf that exists only inside an embed goes to TypeORM's query builder unchanged after the
   * known fields are checked; a name the model does not have rejects there, as a database error does. A lookup that
   * reaches the password check costs at least one scrypt
   * derivation: an unknown user, or a user whose stored hash is a 0.5 sha256 or unparseable, also runs a dummy check
   * (see `payDummyCheck()`). That padding is best effort: a password that is not a string, fields with no lookup
   * value left, a lookup value that is not a string, a boolean or a finite number, a lookup value that does not fit
   * its column, a composite relation name, the name of an embed (top-level or nested), a dotted path inside an embed,
   * or a relation whose foreign key is also a declared column answer `null` before any query and pay none, and a
   * rejected dummy build answers `null` without a completed check.
   */
  async attempt(fields: Record<string, any>): Promise<User | null> {
    const model: typeof Model = this.config.provider;
    // The model hashes its own credential column, so the guard must check the same one
    const passwordField = passwordFieldOf(model, this.config.options?.passwordField);
    const { [passwordField]: password, ...where } = fields;
    // An object, an array, null or a non-finite number would reach the query as a value, not a credential
    const values = Object.values(where);
    if (typeof password !== "string" || values.length === 0 || values.some((value) => !isLookupValue(value))) {
      return null;
    }

    const metadata = model.getRepository().metadata;
    const names = Object.keys(where);
    const knownFields: Record<string, unknown> = {};
    const viewColumns: EntityMetadata["columns"] = [];
    for (const name of names) {
      // The name of an embed itself (top-level or nested) is refused, never used as a lookup condition
      if (isEmbedName(metadata, name)) return null;
      // A dotted path inside an embed is read as a nested path with an undefined value by TypeORM's object where
      if (isEmbeddedPath(metadata, name)) return null;
      // A composite relation key is several columns, so one scalar lookup value can never name it
      if (isCompositeRelation(metadata, name)) return null;
      // A relation whose foreign key is also a declared column is read undefined by TypeORM's object where
      if (isDeclaredForeignKeyRelation(metadata, name)) return null;
      const column = lookupColumn(metadata, name);
      if (column === undefined) continue;
      knownFields[name] = where[name];
      // The public where() rule accepts only an own top-level column: strip the relation metadata so a declared
      // foreign-key column or a relation's single join column is checked too.
      viewColumns.push(Object.create(column, {
        propertyName: { value: name },
        propertyPath: { value: name },
        relationMetadata: { value: undefined },
      }));
    }

    if (Object.keys(knownFields).length > 0) {
      // The rule only checks the known fields: the recorder discards the conditions, and the lookup below applies the
      // fields through TypeORM's object where after the model's scope, so transformer to() runs twice as findOneBy().
      const recorder = {
        alias: ALIAS,
        andWhere() {
          return recorder;
        },
      };
      try {
        new ModelQueryBuilder({
          metadata: Object.create(metadata, { columns: { value: viewColumns } }),
          createQueryBuilder: () => recorder,
        } as unknown as Repository<any>).where(knownFields);
      } catch (error) {
        if (isColumnRuleRefusal(error)) return null;
        throw error;
      }
    }

    const column = metadata.findColumnWithPropertyName(passwordField);
    if (!column) throw new Error(`[@laratype/auth] ${model.name} has no "${passwordField}" column (the guard's passwordField)`);
    // addSelect: the password column is usually { select: false }; the model's own scope stays alongside the lookup
    const user: any = await applyLookupScope(model.createQueryBuilder(ALIAS), { kind: "fields", fields: where })
      .addSelect(`${ALIAS}.${column.propertyPath}`)
      .getOne();
    if (!user) {
      // Concurrent unknown users share one derivation, and the check still costs one derivation, as a wrong password does
      await payDummyCheck(password);
      return null;
    }

    const hashed = user[passwordField];
    const needsRehash = Hash.needsRehash(hashed);
    // The returned user has the shape a plain lookup gives: no hidden password column
    if (!column.isSelect) delete user[passwordField];
    // A 0.5 sha256 or unparseable stored hash is checked without scrypt: pay one derivation, so a wrong password for
    // such a user costs as much as an unknown user's, and the timing does not show the account's hash is a legacy one
    if (needsRehash) await payDummyCheck(password);
    // Only an explicit boolean true logs in, so a custom Hasher cannot pass a truthy value off as a check
    if ((await Hash.checkAsync(password, hashed)) !== true) return null;
    if (needsRehash) {
      // A failed rehash must not fail the login: the stored hash still verifies, and this package has no logger to report it
      try {
        // Every primary column names the row: a composite key's value is an object, which one column cannot hold
        const key = primaryKeyWhere(model, user);
        // An update without the whole key could rewrite another row, or fail to match this one
        if (key) {
          const rehashed = await Hash.makeAsync(password);
          // Only replace the hash that was checked: a password reset that commits while scrypt runs keeps its newer hash
          const { affected } = await model.getRepository().update(
            { ...key, [passwordField]: hashed },
            { [passwordField]: rehashed },
          );
          // Only a reported one-row update is persisted: drivers that leave `affected` undefined may not have matched
          if (column.isSelect && affected === 1) user[passwordField] = rehashed;
        }
      } catch {
        // swallowed on purpose
      }
    }
    return user;
  }

  /**
   * Signs a token for `user`, and stores it when the app has a PersonalAccessToken model. The user's model needs one
   * top-level primary column.
   */
  async issueToken(user: User, options: JWTSignOptions): Promise<string> {
    const provider: typeof Model = this.config.provider;
    // Another model is refused where the token is signed (A6 #335). Without a token record, verify() loads the
    // provider's row by the signed id, so only the provider itself is accepted: a subclass with its own table would
    // load a different row. A token record names the user's own model, so a subclass of the provider is accepted there.
    const accepted = this.tokenModel ? user instanceof provider : (user as object | null)?.constructor === provider;
    if (!accepted) {
      const modelName = (user as { constructor?: { name?: string } } | null | undefined)?.constructor?.name ?? String(user);
      throw new InternalException(
        `[@laratype/auth] Guard "${this.name}" issues tokens for ${provider.name}, not ${modelName}.`,
      );
    }
    // The user's own model: a subclass of the provider may have another primary key
    const fieldIdName = primaryKeyOf(ModelManagement.getModelByName((user as object).constructor.name) as PrimaryKeyModel);
    const payload = {
      id: (user as any)[fieldIdName],
      // verify() compares it with the provider (no token record) or the record's tokenable_type (A6 #335)
      type: (user as object).constructor.name,
    };
    const expiresIn = options.expiresIn || 3600;
    const verificationMode = this.config.verification;
    let token: string | undefined;
    if (verificationMode === 'jwt') {
      token = await JWTVerification.sign({
        guard: this.name,
        payload: payload,
      }, {
        ...options,
        expiresIn,
      });
    }

    if (!token) {
      throw new UnsupportedVerificationModeException();
    }

    if (this.tokenModel) {
      await this.tokenModel.insert({
        tokenable_type: (user as object).constructor.name,
        tokenable_id: payload.id,
        name: options.name,
        abilities: options.abilities,
        token,
        verification_type: verificationMode,
        last_used_at: new Date(),
        expires_at: new Date(Date.now() + expiresIn * 1000),
      } as any);
    }

    return token;
  }
}
