---
area: database
packages: ["@laratype/database"]
issues: [88, 118, 145, 146, 147, 148, 149, 150, 163, 464]
verified-against: Laratype@dff30cf6
last-verified: 2026-11-21
---

# Database

> **TypeORM chosen (S5 [#88](https://github.com/Laratypes/Laratype/issues/88)).** Step 1 is the `BindableModel` interface in [BindableModel](#bindablemodel) below ([#347](https://github.com/Laratypes/Laratype/pull/347)); it names no ORM. Step 2, the ADR, keeps TypeORM: the 0.5 `Model`, factories and seeders are TypeORM, DB4's migrations run on its `DataSource`, and the alternative typed query builder is not adopted. [Model](#model) is proposed by DB1 [#145](https://github.com/Laratypes/Laratype/issues/145); the other sections stay planned, and their Design notes are non-binding.

**State on master (0.5):** `@laratype/database` is built on TypeORM (`typeorm` `^0.3.20` in its `package.json`). It has an Eloquent-style `Model` in `packages/database/src/eloquent/Model.ts`, plus factories and seeders under `packages/database/src/factories` and `seeders`.

| Section | Status |
|---|---|
| [BindableModel](#bindablemodel) | proposed: PR [#379](https://github.com/Laratypes/Laratype/pull/379) @ 1578b639 (H7 #118); spec merged @ 1f35b7b (PR [#347](https://github.com/Laratypes/Laratype/pull/347), S5 #88 step 1); the TypeORM statics land in [Model](#model); H14 #163 reuses it |
| [Model](#model) | proposed: PR [#395](https://github.com/Laratypes/Laratype/pull/395) @ dff30cf6 → #145 |
| [Fillable and hidden](#fillable-and-hidden) | planned → #146 |
| [Relations and with()](#relations-and-with) | planned → #147 |
| [Migrations and introspection](#migrations-and-introspection) | planned → #148 |
| [Factories and seeders](#factories-and-seeders) | planned → #149 |
| [TypeORM adapter](#typeorm-adapter) | planned → #150 |

---

## BindableModel

### Status
merged: H7 [#118](https://github.com/Laratypes/Laratype/issues/118) in PR [#379](https://github.com/Laratypes/Laratype/pull/379) @ 1821cd59; the scope parameter and the route lookup are H14 [#163](https://github.com/Laratypes/Laratype/issues/163) (proposed: PR [#420](https://github.com/Laratypes/Laratype/pull/420) @ 076be51a). The spec was merged @ 1f35b7b (PR [#347](https://github.com/Laratypes/Laratype/pull/347)); the type-only export landed with H7, and H14 reuses it for implicit binding and `.scopeBindings()`. The TypeORM statics it describes are on the base `Model` from DB1 [#145](https://github.com/Laratypes/Laratype/issues/145) ([Model](#model)). The interface is agreed in S5 [#88](https://github.com/Laratypes/Laratype/issues/88) step 1 (the user's 2026-10-10 two-step decision on the ORM). S5 step 2 keeps TypeORM ([S5 decision](./overview.md#decision-log)).

### Public API
Type-only, exported by `@laratype/database` ([`packages/database/src/eloquent/BindableModel.ts`](../../packages/database/src/eloquent/BindableModel.ts)); DB1 does not add the type, because the base `Model` satisfies it structurally. It describes the **static side** of a model class, because `.bind({ user: User })` passes the class.

```ts
interface BindableModel<M extends object = object> {
  new (...args: any[]): M;
  readonly primaryKey: string;                                   // the property `routeKeyName` defaults to
  readonly routeKeyName?: string;                                // the property a route param looks the model up by
  /** `scope`: the models already bound for the route's earlier path params, on a `.scopeBindings()` route (H14). */
  findByRouteKey(key: string, scope?: Readonly<Record<string, object>>): Promise<M | null | undefined>;   // null / undefined: 404
}
```

`@laratype/http` types `.bind()` against the same structural shape and does not import it, so it gains no dependency on `@laratype/database`.

### Invariants
- **Static side, not instance side.** Every member is a static of the model class: `.bind({ user: User })` passes the class, and the lookup is `User.findByRouteKey(...)`. The interface constrains no instance member, so the bound value keeps the class's own instance type (`InstanceType<C>` in the binder types), with its columns and methods unchanged. `class User implements BindableModel` does not apply, since `implements` checks the instance side; the class is checked where `.bind()` takes it.
- **The lookup.** `findByRouteKey(key)` returns the instance whose route key property equals `key`, or `null` / `undefined` on a miss. H7 turns both into a 404. It builds an instance of the receiver (`new this(...)`, or the receiver's own repository, as `this.findOne(...)` below does), because the handler's bound type is the class's own `InstanceType` (Bound value types): a lookup that returned a base-class instance would type the handler for members it does not have. A subclass that inherits a lookup returning the base class therefore overrides it: the contract is an instance of the class `r.bind()` takes, not the type the inherited `findByRouteKey` happens to return.
- **The scope (H14).** `scope` is the optional second parameter ([http.md › Model binding](./http.md#model-binding) › Scoped bindings): `r.scopeBindings()` passes the models already resolved for the route's earlier path params, keyed by param (`{ user }`), and the first bound model gets an empty record (or no second argument, for a plain lookup). It must be declared as a plain second parameter: the router checks `findByRouteKey.length >= 2`, and `Function.length` does not count a default or a rest parameter, so `(key, scope = {})` and `(...args)` are refused at mount. The base `Model` scopes from TypeORM's relation metadata: the relation to a parent, its owning join column, and the parent's value in the referenced column, added to the `where` as a named parameter (never a where-value object, so a transformer's object cannot become SQL). The child must relate to its immediate parent (the last entry of the record, path order); an earlier parent adds a condition only when it has exactly one usable relation that is not already used, and is skipped otherwise (each level was already scoped by its own parent). For the immediate parent, more than one usable relation to its class is refused (the scope cannot choose), and so is a relation that is not many-to-one or an owning one-to-one, because its join columns are not columns of the child's table; a relation with a composite join column is refused (filtering one component is not a scope: two parents that share it would read the same child), and so is a relation declared inside an embedded class (the lookup builds flat joins only, so the embedded path would be lost); two scoped parents that resolve to the same relation are refused too (the later value would overwrite the earlier). A relation named `__proto__` is refused for every parent, immediate or transitive: the where dictionary would read it as its prototype and drop the filter. A referenced column with a transformer converts the hydrated parent value back through `transformer.to` before binding (as the route key does), and a `to` that throws is a configuration error. A model with no relation to a parent, a relation without an owning join column and a parent property that is not loaded throw a configuration `ModelError`; a `null` parent key (which references no row) and a child of another parent are `null` (the 404). A lookup that ignores the second parameter is unscoped; the router cannot tell.
- **Route key.** `routeKeyName` defaults to `primaryKey`. Both are model property names (the names the lookup filters on), not database column names. H14 reads the same static for the implicit lookup property ([http.md › Model binding](./http.md#model-binding)).
- **Key conversion.** The router passes the raw path param string, and the model converts it to the type of its route key property (a numeric id, a UUID) inside `findByRouteKey`: the router never parses a route key, since it does not know the property's type. A column transformer's `to` runs once on the path string, its result is checked against the column's type, and a `transformer.to` that throws is a miss, never an error surfaced to the request. A time-only key must match the time representation and range of the DataSource driver (MySQL's 838 hours, PostgreSQL's 24:00 end of day, SQL Server's 23:59:59), a `date`-only key stays its `YYYY-MM-DD` string, and a malformed value is a miss too. A key the model cannot convert is its own miss: return `null` / `undefined` and the route answers 404. A throw outside that conversion, from a model's own `findByRouteKey`, is not a conversion miss but an answer from the exception filter ([http.md › Exceptions](./http.md#exceptions)): a `ContractError` answers its own status and body (`errors.validation({})` is 422), a responsible `Exception` or a recognized HTTP error keeps its status, and anything else is the generic 500.
- **Bound value types.** A class binder constrains the class with `BindableModel` (its default `M = object`) and gives `InstanceType<C>` of the class it is passed, not the return type of `findByRouteKey`: a `findByRouteKey` inherited from a base class is *typed* to return the base class, so a `BindableModel<InstanceType<C>>` constraint would refuse every subclass (TS2345); the lookup requires the subclass to override it, so the value is an instance of the receiver. A callable that carries the statics but has no construct signature is a model at runtime (`isModelClass`), so it gives its lookup result. A resolver (a callable constructor such as `Date` included) gives `NonNullable<Awaited<ReturnType>>`, because a miss is a 404; an optional path param (`:post?`) gives `Post | undefined` when absent, while a present one with no match is a 404 ([http.md › Route proof at r.contract()](./http.md#route-proof-at-rcontract)).
- **No ORM.** The interface has no query builder, repository, entity manager or connection member, so it is satisfied without picking the ORM. On TypeORM, the statics are on the base `Model` (DB1 [#145](https://github.com/Laratypes/Laratype/issues/145)): `primaryKey` reads `getRepository().metadata.primaryColumns[0].propertyName` (what `ModelManagement.getPrimaryKeyFromModel` does today), and `findByRouteKey` converts `key` to the route key property's type (or through the column's transformer once; the Key conversion rule above and [Model › Invariants](#invariants-1)), checks a transformed value against the column's type, then runs the lookup through `findOne` with the converted value as a bound parameter — the plain path as `this.findOne({ where: { [this.routeKeyName ?? this.primaryKey]: converted } })`, a transformed key through a raw named parameter so the column's transformer does not run again — so eager relations and the single row match a plain key. A key that cannot convert, a transformed value that fails the type check and a `transformer.to` that throws are misses (`null`), never throws; a `routeKeyName` that is not a column, or an untransformed float / decimal column, is a configuration error and throws.
- **Structural.** Any class with those three statics fits, with no `implements` clause and no import of `BindableModel`.

### Diagnostics
The type has no runtime check of its own: `.bind()` checks the static side when a class is passed, and the miss becomes the route's 404 ([http.md › Model binding](./http.md#model-binding) › Diagnostics). A class that does not fit is reported at `r.bind()`: `Type 'typeof Plain' is missing the following properties from type 'BindableModelClass<object>': primaryKey, findByRouteKey` (the `@laratype/http` structural copy of this interface). The model statics' runtime errors are in [Model › Diagnostics](#diagnostics-1).
The scoped lookup's configuration errors are `ModelError`s, prefixed `[@laratype/database] `: `` <Model> has no relation to <Parent>: .scopeBindings() scopes a child lookup through a relation whose target is the parent model `` (the immediate parent), `` <Model> has <n> relations to <Parent> (<a>, <b>): .scopeBindings() cannot choose one; keep a single relation to <Parent> ``, `` <Model> relation "<relation>" is not a many-to-one or an owning one-to-one relation: .scopeBindings() needs the side that holds the join column ``, `` <Model> relation "<relation>" has no join column: .scopeBindings() needs the owning side of a relation to the parent ``, `` <Model> relation "<relation>" has a composite join column: .scopeBindings() needs a single-column relation ``, `` <Model> relation "<relation>" is declared inside the embedded "<embedded>": .scopeBindings() needs a relation on the model itself ``, `` <Model> relation `__proto__` cannot scope a lookup: every object reads it as its prototype, so the condition would be dropped ``, `` <Model> is scoped by <Parent>."<property>", which the parent instance has not loaded: select it before .scopeBindings() ``, `` <Model> is scoped by <Parent>."<property>", which the parent instance could not read: .scopeBindings() cannot bind the parent key `` (a throwing getter), `` <Parent>."<property>" is not a string, number, bigint, boolean or Date, so it cannot scope a lookup: got <type> ``, `` <Model> relation "<relation>" references a column whose transformer.to() throws on the parent value: .scopeBindings() cannot bind the parent key ``, `` <Model> route key "<property>" is also the relation's join column: .scopeBindings() cannot scope the lookup by it `` and `` <Model>: two scoped parents resolve to the relation "<relation>": .scopeBindings() cannot scope the lookup by both ``. A `scope` value that is not a model instance is `` <Model>.findByRouteKey(): the scope `<key>` is not a model instance, got <type> ``.
The database provider's per-file errors (`DatabaseServiceProvider`, `[@laratype/database] `) refuse a model folder the implicit binding cannot key: `` app/models/User.ts has no default export: a model file exports its model class as the default export for implicit binding ``, `` app/models/User.ts: the default export is not a BindableModel (static primaryKey, optional routeKeyName, findByRouteKey(key)) ``, `` app/models/User.ts and app/models/user.ts are both the implicit model `user`: rename one (a model file's name is its path param) `` and `` app/models/__proto__.ts: a model file cannot be named `__proto__`: every object reads it as its prototype, so the binding would be dropped `` ([http.md › Model binding](./http.md#model-binding) › Diagnostics).

### Example
Illustrative (not compiled): the statics on the TypeORM base `Model` make every model bindable, as [Model](#model) implements them.

```ts
class Model {
  static readonly primaryKey: string                 // getRepository().metadata.primaryColumns[0].propertyName
  static readonly routeKeyName?: string              // `primaryKey` when unset
  static findByRouteKey(key: string) {
    // converts `key` to the route key property's type first (Invariants › Key conversion), then
    // runs the lookup with the converted value as a bound parameter
  }
}

class User extends Model { declare readonly id: number; declare readonly email: string }

class Post extends Model {
  declare readonly slug: string
  static override readonly routeKeyName = 'slug'     // `/posts/:post` looks posts up by slug
  // `/users/:user/posts/:post` with .scopeBindings(): the base walk filters by the user relation
  static findByRouteKey(key: string, scope?: Readonly<Record<string, object>>) { return super.findByRouteKey(key, scope) }
}

r.bind({ user: User, post: Post })   // ctx.params.user: User, ctx.params.post: Post; a miss is a 404
```

### Non-goals
- No query builder, relations, create/save/update or serialization: DB1–DB6, and model serialization in the queue (Q1 [#169](https://github.com/Laratypes/Laratype/issues/169)).
- No ORM choice, migrations or transactions: the S5 ADR, and DB4 [#148](https://github.com/Laratypes/Laratype/issues/148).
- No registry in this package: H14 generates `Register['models']` in `sauf` and the database provider keys the classes by the manifest's file names, then calls the same lookup.
- No scoped writes, policy or ownership check: `.scopeBindings()` narrows a lookup to the parent relation; authorization stays a route middleware or a policy ([http.md › Model binding](./http.md#model-binding) › Binding is not authorization).
- No composite primary key: [Model](#model) refuses one (`primaryKey`, `find` and `findOrFail`), so a model with a composite key sets `routeKeyName` to the one property to look up by and queries with `query().where(...)`.

### Open questions
- Resolved: a route key that cannot convert to the route key property's type (a non-numeric value for a numeric id) is a miss (404), not a 422: the router passes the raw string, and `findByRouteKey()` returns `null` / `undefined` ([#145](https://github.com/Laratypes/Laratype/issues/145), [#118](https://github.com/Laratypes/Laratype/issues/118)).
- Resolved: how a non-TypeORM model reaches its database handle from the static `findByRouteKey` is moot, since S5 step 2 keeps TypeORM ([#88](https://github.com/Laratypes/Laratype/issues/88)).

### Acceptance
[#88 Done when](https://github.com/Laratypes/Laratype/issues/88) (the interface) · [#118 Done when](https://github.com/Laratypes/Laratype/issues/118) (the code)

---

## Model

### Status
proposed: PR [#395](https://github.com/Laratypes/Laratype/pull/395) @ dff30cf6 → [#145](https://github.com/Laratypes/Laratype/issues/145) (DB1, M3). TypeORM stays (S5 [#88](https://github.com/Laratypes/Laratype/issues/88), PR [#354](https://github.com/Laratypes/Laratype/pull/354)); the 0.5 `Model` and its password rules (PR [#346](https://github.com/Laratypes/Laratype/pull/346)) are kept, and this section adds the typed query surface and [BindableModel](#bindablemodel)'s statics. A8 [#350](https://github.com/Laratypes/Laratype/issues/350) adds the async credential cast, `Hash.trusted()` and the array/nested `findOneBy()` refusal in PR [#424](https://github.com/Laratypes/Laratype/pull/424) @ 5265573b; the nested entity is matched by its primary key only in the follow-up PR [#445](https://github.com/Laratypes/Laratype/pull/445) @ 48a38703; A9 [#444](https://github.com/Laratypes/Laratype/issues/444) closes the where shapes listed in this section in this branch @ a30ff013; A10 [#464](https://github.com/Laratypes/Laratype/issues/464) adds the column value type rule, the inherited finder guard, relation operator scalar checks, the operator budget for json/transformer columns and the 8-level relation cap, proposed: PR [#471](https://github.com/Laratypes/Laratype/pull/471) @ 126165da.

### Public API
[`Model.ts`](https://github.com/Laratypes/Laratype/blob/dff30cf6/packages/database/src/eloquent/Model.ts) · [`ModelQueryBuilder.ts`](https://github.com/Laratypes/Laratype/blob/dff30cf6/packages/database/src/eloquent/ModelQueryBuilder.ts) · [`ModelError.ts`](https://github.com/Laratypes/Laratype/blob/dff30cf6/packages/database/src/exceptions/ModelError.ts) · [`ModelNotFoundException.ts`](https://github.com/Laratypes/Laratype/blob/dff30cf6/packages/database/src/exceptions/ModelNotFoundException.ts). The 0.5 `Model` keeps every member it has (`extends BaseEntity`, `fillable`, `passwordField`, `save`, `update`, `updateFor`, `findOneBy`); the list below is what this section adds.

```ts
class Model extends BaseEntity {
  static get primaryKey(): string;
  static readonly routeKeyName: string | undefined;                           // primaryKey when unset
  static query<T extends BaseEntity>(this: ModelClass<T>): ModelQueryBuilder<T>;
  /** @deprecated raw 0.5 form; it keeps TypeORM's `any` return */
  static query<T extends BaseEntity>(this: ModelClass<T>, sql: string, parameters?: readonly unknown[]): Promise<any>;
  static find<T extends BaseEntity>(this: ModelClass<T>, id: PrimaryKeyValue): Promise<T | null>;
  static find<T extends BaseEntity>(this: ModelClass<T>, options?: FindManyOptions<T>): Promise<T[]>;   // 0.5 list form
  static findOrFail<T extends BaseEntity>(this: ModelClass<T>, id: PrimaryKeyValue): Promise<T>;
  static findByRouteKey<T extends BaseEntity>(this: ModelClass<T>, key: string, scope?: Readonly<Record<string, object>>): Promise<T | null>;
  getRouteKey(): string | number | bigint | boolean | Date;
}

/** A model class: its instance type plus the `BaseEntity` statics the Model API calls. */
type ModelClass<T extends BaseEntity = BaseEntity> = { new (): T } & typeof BaseEntity;
type PrimaryKeyValue = string | number | bigint;

type ColumnKey<T = any> = {
  [K in Extract<keyof T, string>]: T[K] extends (...args: any[]) => any ? never : K;
}[Extract<keyof T, string>];
type ModelWhere<T = any> = { [K in ColumnKey<T>]?: Exclude<T[K], undefined | null> };
type WhereComparison = "=" | "!=" | "<" | "<=" | ">" | ">=" | "like" | "not like";
type WhereOperator = WhereComparison | "in" | "not in";
type OrderDirection = "asc" | "desc";

interface Page<T = any> {
  readonly data: readonly T[];
  readonly total: number;
  readonly perPage: number;
  readonly currentPage: number;
  readonly lastPage: number;
}

class ModelQueryBuilder<T extends object = object> {
  constructor(repository: Repository<T>);                                    // Model.query() builds it
  where<K extends ColumnKey<T>>(column: K, value: Exclude<T[K], undefined | null>): this;
  where<K extends ColumnKey<T>>(column: K, operator: "in" | "not in", value: readonly Exclude<T[K], undefined | null>[]): this;
  where<K extends ColumnKey<T>>(column: K, operator: WhereComparison, value: Exclude<T[K], undefined | null>): this;
  where(where: ModelWhere<T>): this;
  orderBy<K extends ColumnKey<T>>(column: K, direction?: OrderDirection): this;
  limit(count: number): this;
  first(): Promise<T | null>;
  get(): Promise<T[]>;
  paginate(page?: number, perPage?: number): Promise<Page<T>>;
}

class ModelError extends Error { name: "ModelError" }                          // key metadata, column, argument errors
class ModelNotFoundException extends NotFoundException { name: "ModelNotFoundException" }   // findOrFail
```

The inherited `BaseEntity` finders (`findBy`, `findOneByOrFail`, `existsBy`, `countBy`, `findAndCountBy`, `sum`, `average`, `minimum`, `maximum`) and the options form (`{ where }`) of `find`, `findOne`, `findOneOrFail`, `findAndCount`, `exists`, `count` keep their TypeORM signatures and return types; A10 #464 only runs their `where` through the same guard as `findOneBy()`.

### Invariants
- **The 0.5 base is kept, with no breaking change.** `Model` stays the published class (`extends TypeORM`'s `BaseEntity`), so `ModelManagement`, `Route.model`, `UseModel`, factories and seeders keep working on it. `find` and `query` gain overloads around their 0.5 meanings: `User.find()` / `User.find(options)` still list (TypeORM's form), and `User.query("SELECT ...")` still runs raw SQL with TypeORM's `any` return; `find(id)` and `query()` are new. The example's factories and seeders still use the 0.5 base through `sauf db:seed`. The raw `query(sql, parameters)` overload is deprecated in favour of `getRepository().query(...)`.
- **The #346 password rules, with A8's async cast and pre-hashed bypass fix.** They live in `packages/database/src/eloquent/Model.ts`:
  - The credential column comes from `static passwordField` (`password` by default): `save()`, `update()` and `updateFor()` hash every value in it with `Hash.makeAsync()` (scrypt on the libuv pool, so the event loop stays free), including a string that is already in a hash format; `findOneBy()` refuses a where object (a class instance included), an array of where objects, or a nested relation object that carries it (an asynchronous rejection, before any query). A plain where object is checked against the model that owns the key: a relation's target `Model`'s `passwordField`, otherwise `password`. A `FindOperator` on a relation is rewritten by the relation rule below, and on a plain scalar column its value is checked like any other column value.
  - A trusted caller (a seeder, a fixture, an import of 0.5 hashes) stores an already-hashed value with `Hash.trusted(hash)` ([di.md › Hasher](./di.md#container-backed-registries-and-facades)): `User.save({ password: Hash.trusted(hashed) })`. `Hash.trusted()` accepts only a hash the Hasher's `check()` can verify: its `isHashed()` format, or a 0.5 sha256 hash when `isHashed()` is the base one. A plain string, a JSON object, or a `TrustedHash` at another key never reaches the trusted path: the cast hashes a string and rejects a non-string credential before any repository call. A 0.5 app that saved pre-hashed values must wrap them in `Hash.trusted()`; otherwise they are hashed as passwords.
- **A nested entity in `findOneBy()` is matched by its primary key only (A8 #350 follow-up).** `findOneBy()` builds a new where before any query and never mutates the caller's object: for a relation-valued key, the value is replaced with `relation.inverseEntityMetadata.getEntityIdMap(value)` (`{ author: user }` becomes `{ author: { id: 7 } }`), so TypeORM compares the key and never every set column of the row. **This is a behaviour change:** a non-key field on a loaded entity is not compared, and `User.create(body)` is refused unless it carries a full primary key. Every key leaf must be a string, a finite number or a bigint; a missing or partial key, and a `null`, `undefined`, `NaN`, `Infinity`, object or array leaf, is refused with the diagnostic below before any query. The rewrite keys off the outer model's metadata and `getEntityIdMap()`, so composite and relation primary keys work, and a plain TypeORM `BaseEntity` or a class from another package copy is handled the same way (no `instanceof Model` or static-`passwordField` sniffing). It recurses through plain where objects and arrays of where objects using the relation's target metadata, so `{ post: { author: entity } }` is rewritten or refused too, checks a plain object's credential key against the target model, and keeps a `seen` set so a cycle terminates. A relation-valued array is TypeORM's OR: an empty array, or one whose element has no set condition after the rewrite, is refused with the same diagnostic, while an array whose elements all have a set condition is kept. An embedded property carries its path through the walk, so a relation inside an embedded (`{ audit: { author: user } }`) is matched by its key and the same plain-object, array and credential rules apply.
- **A where value must set a real condition (A9 [#444](https://github.com/Laratypes/Laratype/issues/444)).** On a column key, a class-instance value is checked read-only for a credential key and passed through as it is when the column is json (`json`, `jsonb`, `simple-json`) or its transformer result fits the column type (A10); an entity instance there is refused, and so is a non-primitive value on a plain scalar column, with a diagnostic naming the key. `Date` and `Buffer` stay allowed on string-like columns and binary/unknown types (A10 narrows every other column type); a `Uint8Array` is a leaf on a binary column (`binary`, `varbinary`, `blob`, `tinyblob`, `mediumblob`, `longblob`, `bytea`, `image`); `Uint16Array`, the other typed arrays and a `DataView` bind as text, so they are refused on every plain scalar column, and a `Uint8Array` is refused on a non-binary one. An array value on a json column passes through untouched after the credential scan, so every element keeps its identity; an array or object on a transformer column also keeps its identity, while `transformer.to` must turn it into a scalar that fits the database type (A10); an object value on a json column is one condition too, even when its own leaves are null, undefined or empty, because the null rule applies to where containers, not inside a column value; an array on a plain scalar column takes only scalar leaves that fit its type, so a `[{}]` on an `INT` column is refused. A relation value must be an entity, a plain object, a `FindOperator`, or a dense array of entities or plain objects: a primitive (`{ author: 5 }`, `{ author: true }`, `{ author: [1] }`, a OneToMany `{ posts: [1] }`), a `Date`, a `Buffer`, a view or a nested-array element is refused with the relation diagnostic, because a relation key needs an entity, a plain object or a FindOperator. The relation array is walked by index, never with `map` / `some`, so a hole is an unset value and is refused with the null diagnostic, and an empty array is refused with the nested-entity diagnostic. A relation array holds entities or plain objects; an operator goes on the relation key itself (`{ author: In([...]) }`), not inside the array (A10 refuses an operator there with its own diagnostic pointing to the relation key). A parameterised `FindOperator` on a relation is rewritten to the related row's single-column primary key only when the relation's join column references that single primary key, the value TypeORM binds to the join column (`In([user])` binds the user's id when `authorId` references `User.id`); an entity without a full key is refused; an entity or key object in an operator is refused with the operator diagnostic when the join column references another column (`referencedColumnName`), or when the related row has a composite key, and a plain where object with anything but the key is refused with it too because one operator binds one column. A multi-value operator whose value is not an array is refused on a relation key. Inside a relation operator a scalar is checked against the referenced join column's type (A10): that column's transformer is applied once and the transformed value is bound (for a scalar, an entity and a key object alike), and a `Buffer` is such a scalar; any view is refused with the relation diagnostic unless it is a `Uint8Array` and the join column references a binary column. On a to-many relation, `MoreThan`, `LessThan`, `MoreThanOrEqual` and `LessThanOrEqual` compare a row count, so they take a safe integer only (A10): an entity or key object in them is refused with the operator diagnostic, and any other value with the row-count diagnostic. An embedded key takes a where object or an array of where objects: a `Date`, `Buffer` or `FindOperator` there is refused with the where-object diagnostic. On a plain scalar column an operator's value must be a scalar leaf that fits the column's type (A10): `Equal({ id: 1 })` and `In([{}])` are refused like any other non-primitive column value. The array-valued operators `Any`, `ArrayContains`, `ArrayContainedBy` and `ArrayOverlap` check every element by the same leaf and null rules even though TypeORM does not mark them multi-parameter; a multi-value or array-valued operator whose value is not an array is refused on a plain scalar column. `null` and `undefined` are refused at every level: at the root, on column and relation keys, inside nested and embedded objects and arrays, and inside a relation operator's value, with `findOneBy() cannot filter "<path>" with <null|undefined>` and the dotted where path (`author.id`, `audit.author`). TypeORM's `IsNull()` `FindOperator`, written by a developer, still passes and is the way to write SQL NULL; `where()` takes no `FindOperator` and has no SQL NULL filter; an empty root (`{}` or `[]`), like a missing root, is refused with the empty-where diagnostic. **This is a behaviour change:** a 0.5 call with `{ x: undefined }` as "no filter" throws; write `IsNull()` for SQL NULL or omit the key. A shared sub-where, or an operator graph on a relation key or plain scalar column, is bounded: the depth is capped at 32 containers (A10 adds a separate cap of 8 nested relation levels) and one rewrite visits at most 10,000 containers and column operators (json and transformer operators count too, A10), so a shared sub-object is rewritten once per use but a DAG that would expand exponentially is refused with its diagnostic instead of costing unbounded work.
- **A where scalar must fit its column's type, and every finder runs the same guard (A10 [#464](https://github.com/Laratypes/Laratype/issues/464)).** One internal rule (`fitColumnValue()` in `packages/database/src/eloquent/internal.ts`, not exported from the package entry) decides whether a scalar fits a column for `findOneBy()`, its operators and arrays, every inherited finder and `query().where()`. A **string-like column** (`String` and the `varchar` / `char` / `text` families, `uuid` / `uniqueidentifier`, `enum` / `simple-enum`, `set`) takes a string; a number, boolean or bigint is refused, and the diagnostic suggests `String(value)`; `Date` and `Buffer` stay as A9 allowed them. A **numeric column** (`Number`, the integer types including `tinyint`, and the decimal / float families, `bigint` included) takes a finite number, a bigint, a boolean, or a string that is entirely one plain decimal literal (optional sign, digits, optional fraction, so `"42"`, `"-7"`, `"+1.5"`, `"01"` and `"1.50"` pass, matching TypeORM's string hydration of `bigint` and `decimal`); any other string is refused, including empty, padded, exponent (`1e3`), hex or trailing text. A **boolean column** takes `true`, `false`, `0`, `1`, `"0"` or `"1"` only. A **date/time column** takes a `Date` or a string only; it refuses a number, boolean, bigint and `Buffer`. A **binary column** keeps A9's leaf rule unchanged (`Uint8Array` included). A **json column** (`json`, `jsonb`, `simple-json`) owns its value unchanged; with a transformer it keeps the transformer operator rules below while its values are still not type-checked or walked. A driver type outside those families keeps A9's scalar-leaf behaviour. A **transformer column** runs `transformer.to` (declaration order) and checks its result with the same rule for the database type: a result that is not a scalar on a non-json column is refused with the transformer diagnostic. `transformer.to` must be pure: the guard calls it to check a `findOneBy()` value or operator and passes TypeORM a copy that keeps the caller's value/operator unchanged, while `where()` applies `to` once itself and binds the transformed value. For a transformer column, `findOneBy()` refuses `And()` and `Or()` with their own diagnostic (combine separate conditions or use `Not()` with one operator); `Not()` handles its child first: `Not(IsNull())` binds as `NOT(col IS NULL)`, `Not(Raw(sql))` is refused, `Not(Raw((alias) => ...))`, `Not(Raw((alias) => ..., parameters))` and `Not(Not(x))` work, and TypeORM receives a copy at every level so the caller's operator is unchanged. `IsNull()` is sent as a raw `IS NULL` condition, `Raw(sql)` is refused with its own diagnostic, and `Raw((alias) => ...)` / `Raw((alias) => ..., parameters)` bind as written. A multi-value operator applies `to` per element; the array-valued operators `Any`, `ArrayContains`, `ArrayContainedBy` and `ArrayOverlap` apply `to` once to the whole array and check each element of the resulting array (a non-array result is refused). A **json column with a transformer** follows the same operator rules (`And()` / `Or()` and `Raw(sql)` refused, `IsNull()` / `Not()` handled with a copy passed) while json still owns its values: operator values are not type-checked or walked and `to()` runs once per query from TypeORM's own transform on the copy; a json column without a transformer stays as it is. A **scalar inside a relation operator** is compared with the join column: its referenced column's transformer, when present, is applied once and that transformed value is put in the rewritten operator and checked against the database type (for a scalar, an entity and a key object alike); the row-count operators (`MoreThan`, `LessThan`, `MoreThanOrEqual`, `LessThanOrEqual`) on a to-many relation take a safe integer only and are not transformed. A relation property with the same name as the column it references is read by TypeORM as a column, so its scalar is bound to that column and an object or entity there is refused as a column value. **Every inherited static that takes a where runs the same rewrite:** `findOneByOrFail`, `findBy`, `existsBy`, `countBy`, `findAndCountBy`, `sum`, `average`, `minimum`, `maximum`, and the options form (`{ where }`) of `find`, `findOne`, `findOneOrFail`, `findAndCount`, `exists` and `count`; signatures and return types are unchanged, and `find(id)`'s `findOne` lookup is guarded too. Every guarded finder and aggregate returns a Promise rejection rather than throwing synchronously. A key that does not fit the column on `find(id)` or `findByRouteKey()` is a miss (`null`; `findOrFail(id)` rejects with `ModelNotFoundException`), checked before any query; `find(id)` checks the column `this.primaryKey` names, a `transformer.to` that throws on the key is a miss as in `findByRouteKey()`, and a repository error still rejects. An explicit where keeps the type refusal. A missing `where` in the options form keeps its TypeORM meaning (all rows for `find`, `findAndCount`, `count`, `exists`; `findOne` / `findOneOrFail` keep their own requirement), and an omitted `where` argument to a `...By` finder or an aggregate keeps its TypeORM meaning; a `where` key that is present, and any given `where` argument (even `undefined`, `null`, `{}` or `[]`), follows A9 and is refused when empty. **This is a behaviour change:** an empty object, array, `null` or `undefined` filter and a wrong scalar type are refused in every finder and in the options form; all rows remain available by leaving the filter out of `find()`, `findAndCount()`, `count()` or `exists()`, and `query().where()` is the guarded filter surface. An operator inside a relation array is refused with its own diagnostic pointing to the relation key itself. Operators on a json or transformer column count toward the 10,000-node budget while their values are still not walked. Nested relation levels have a separate cap of 8 (`findOneBy() cannot rewrite a where nested deeper than 8 relation levels`); the 32-container cap stays.
- **One typed facade, not a second query builder.** `query()` wraps one TypeORM `SelectQueryBuilder` created from the model's repository; `where()` calls combine with AND in call order, `first()` is `getOne()`, `get()` is `getMany()`, and `paginate()` runs on a clone of the builder. The clone is taken before the first `await`, so a `where()` / `limit()` / `orderBy()` added after the call, or a concurrent `paginate()` on the same facade, cannot change its page or its count, and the builder keeps no page window for a later `get()`. `limit()` sets a LIMIT for `first()` / `get()`; `paginate()` applies its own window to the clone and leaves an earlier `limit()` on the builder unchanged. TypeORM's count ignores the page window; its lazy count returns offset + rows for a short page, so an empty non-first page is counted again without the window (a page of 21 matches at `paginate(4, 10)` reports `total: 21`, not 30).
- **Columns are typed and checked twice.** `ColumnKey<T>` keeps the entity's own string data keys and drops function-valued members, so `where("save", ...)` does not compile, and a symbol-keyed brand (A3 [#121](https://github.com/Laratypes/Laratype/issues/121)) is never a column. At runtime every column name in `where()`, `orderBy()` and `routeKeyName` is resolved against the entity's `metadata.columns`: only a top-level column property name (its `propertyPath` equals its `propertyName`, and it is not a relation's join column) is accepted, and an unknown name, a relation (or its join column, which carries TypeORM's `relationMetadata`) or an embedded column's leaf name throws. Relation filters are DB3 [#147](https://github.com/Laratypes/Laratype/issues/147); embedded columns are not part of the surface. The caller's string is never interpolated: the metadata's `propertyName` is what TypeORM receives, `orderBy()` interpolates the metadata property into `${qb.alias}.${property}` with the query's own alias, and values are handed to TypeORM as parameters (as a named bind parameter in every form), never as SQL text.
- **Operators, direction and limits are allowlisted.** The three-argument `where()` builds its condition from a closed operator table (`=`, `!=`, `<`, `<=`, `>`, `>=`, `like`, `not like`, `in`, `not in`): the comparison text is the table's, the column is the metadata's property name and the value is a named bind parameter, so no caller text reaches the SQL. An operator outside the list throws, and `in` / `not in` require an array (an empty one matches none for `in`, all for `not in`); each element is read once into a fresh list before it is transformed or bound. `orderBy()` accepts `asc` / `desc` in any case at runtime. `limit()` takes a positive safe integer; `paginate()` takes `page >= 1` and `perPage` from 1 to 100 (the cap is 100, so a request cannot ask for an unbounded page), both safe integers, and their offset must stay a safe integer.
- **A `where()` value is a scalar that fits its column's type (A10).** The raw scalar kinds are a string, a finite number, a bigint, a boolean, a valid `Date` or a `Buffer`; every other value (an object, an array, `NaN`, `Infinity`, an invalid `Date`, a function, a symbol) throws before TypeORM sees it. The same A10 column-type rule as `findOneBy()` then decides whether the scalar fits: a string-like column takes a string (and keeps `Date`/`Buffer`, refusing number/boolean/bigint with `String(value)` suggested), a numeric column takes a finite number, bigint, boolean or plain decimal string, a boolean column takes boolean, `0`, `1`, `"0"` or `"1"`, a date/time column takes a `Date` or string (refusing `Buffer`), and binary, json and unknown driver types keep their scalar rule. The rule applies to the two-argument form, the object form, every comparison and every `in` / `not in` element. A plain `Uint8Array` is refused because mysql2 expands it into `` `0` = 1, `1` = 2 ``; wrap it with `Buffer.from()`. A `Date` is told by its internal slot (`util.types.isDate`) plus a valid time value, not `instanceof`: an object that only inherits `Date.prototype` is refused as an object, and a `Date` subclass whose `getTime()` throws is still a valid `Date` (the slot is read through `Date.prototype.getTime`). This matters for security: mysql2 escapes an object as `key = value` pairs, so `where("email", { email: 1 })` would send `email = email = 1` and match every row, and an array value would be a syntax error. `in` / `not in` take an array of at most 1,000 of those scalars, with no nested arrays, objects, `null` or `undefined`: Postgres allows 65,535 parameters and sqlite 32,766.
- **A column's value transformer applies once to every `where()` value, and its result must fit the database type.** The facade builds every condition itself: the three-argument form with its operator from the closed table, and the two-argument and object forms as `column = :parameter`. It applies the column's `transformer.to` to the value, and to every `in` / `not in` element, once, before binding it: a transformer array runs in declaration order, as TypeORM's `find` does. `transformer.to` must be pure (A10: `findOneBy()` calls it to check a value or operator and TypeORM calls it again to build the query, while `where()` calls it once); its result must be a scalar on a non-json column and must fit the column's database type by the same A10 rule. A result that is not a scalar is refused with the transformer diagnostic below in every form, and a scalar result of the wrong type gets the column-type diagnostic, so mysql2 never escapes it. TypeORM 0.3.26's object-form `andWhere()` applies `transformer.to` to the `FindOperator` wrapper instead of its value (a lower-casing transformer throws there), which is why the facade builds the condition itself rather than handing a caller value to TypeORM's object form.
- **`get()` and `first()` are unbounded.** `get()` reads every match, and `first()` without `orderBy()` returns an engine-defined row: never call `get()` on a request-driven query without `limit()` or `paginate()`.
- **LIKE escaping is the app's job.** A `like` / `not like` value is parameterized, but `%` and `_` in user input stay wildcards; the app escapes them before the call.
- **`paginate()` gives a plain page.** It resolves `{ data, total, perPage, currentPage, lastPage }` as one object literal: no class, no getters, `page` defaults to 1, `perPage` to 15, and `lastPage` is `max(1, ceil(total / perPage))`. It adds no order of its own: page order is engine-defined unless the caller sets `orderBy()` on a unique column, as `get()` is. http.md › Resources `paginate(page)` takes it as is (an object with an array `data` plus plain meta fields). #339 adds a refused-key check for page-level keys in the resource; `Page` has no own `toJSON` or `constructor` key, so it is unrelated to those names.
- **`find` / `findOrFail`.** A string, number or bigint argument is the primary key (`findOne({ where: { [primaryKey]: id } })`); no argument, `undefined` or an object keeps the 0.5 list form. `find` keeps the 0.5 `typeof` check; a key that does not fit the primary key column is a miss (`null`), checked before any query. `findOrFail` is strict: a non-primitive id (`null`, `undefined`, a boolean, an object, an array) and a non-finite number (`NaN`, `Infinity`, `-Infinity`) throw `ModelError` and never reach the list form; a key that does not fit the column resolves as a miss and throws `ModelNotFoundException`. Never pass request input to `find()` without a type check: the 0.5 list overload makes `find()` non-strict for every non-id argument, so a strict `find()` for arbitrary input is impossible without dropping that overload; use `findOrFail()` or `query().where()`.
- **The inherited finders are guarded (A10).** `findBy`, `findOneByOrFail`, `existsBy`, `countBy`, `findAndCountBy`, `sum`, `average`, `minimum`, `maximum` and the options form (`{ where }`) of `find`, `findOne`, `findOneOrFail`, `findAndCount`, `exists`, `count` keep TypeORM's signatures and return types and run the same where rewrite as `findOneBy()`; each returns a Promise rejection instead of throwing synchronously. A present `where` key (including `undefined`, `null`, `{}` or `[]`) and a given `where` argument (including a given `undefined`) are refused when empty with the empty-where diagnostic; an omitted `where` argument to a `...By` finder or an aggregate and a missing `where` key in the options form keep TypeORM's meaning (all rows for `find`, `findAndCount`, `count`, `exists`; `findOne` / `findOneOrFail` keep their own selection requirement). All rows are written by leaving the filter out of `find()`, `findAndCount()`, `count()` or `exists()`.
- **A missing model is a 404 with a generic body.** `ModelNotFoundException extends @laratype/support`'s `NotFoundException` (a responsible `Exception`), so the existing exception filter answers 404 `{ code: "NOT_FOUND", message: "Resource not found!" }` with no change to `@laratype/http`. Its own `message` is `No query results for model [User] 42`, for logs and tests; `toJson()` keeps the model name and the key off the wire.
- **Primary key metadata.** `primaryKey` reads `getRepository().metadata.primaryColumns[0].propertyName` (the `ModelManagement.getPrimaryKeyFromModel` read). No primary column and a composite primary key both throw `ModelError`: `find` and `findOrFail` need one key. A composite-key model sets `static routeKeyName` to the one column a lookup uses and queries with `query().where(...)`.
- **The BindableModel statics.** `primaryKey`, `routeKeyName` (a model property name, `primaryKey` when unset) and `findByRouteKey(key, scope?)` satisfy [BindableModel](#bindablemodel) structurally; DB1 adds no `BindableModel` interface type (H7 [#118](https://github.com/Laratypes/Laratype/issues/118) owns it). The model declares `scope` as a plain second parameter even when it ignores it, because `r.scopeBindings()` checks `findByRouteKey.length` ([BindableModel › The scope](#bindablemodel)). `findByRouteKey` converts the raw path string by the route key column's metadata type:
  - an integer column (the `Number` constructor and the integer column types) takes only a canonical integer string: optional `-`, no leading zero, no space, no exponent, no decimal point, and `String(Number(key)) === key` with a safe integer, so `01`, `1.0`, `1e3`, `+1`, `" 1"` and values above 2^53 are refused;
  - a fractional column (`float`, `double`, `real`, `decimal`, `numeric`, and the other float / decimal types) is not a route key: `findByRouteKey()` and `getRouteKey()` throw the configuration error below, unless the column has a transformer and owns its own conversion;
  - a `date` column keeps the path string: TypeORM hydrates it as `YYYY-MM-DD`, so the key must be a real calendar day and the string is bound, not a `new Date(key)` that a negative-UTC process would shift to the previous day. A `datetime` / `timestamp` column type takes what `new Date(key)` parses; an invalid date is refused, and a transformed string whose leading `YYYY-MM-DD` day does not exist (`2024-02-30T…`, which V8 normalizes to March 1) is a miss before the database rejects the bind;
  - a time-only column (`time`, `timetz`, `time with time zone`, `time without time zone`) keeps the path string: TypeORM hydrates a MySQL `TIME` as `"12:34:56"`, which `new Date()` rejects. The key must match `-?H[H[H]]:MM[:SS[.fffffff]]` (`-` is MySQL's negative TIME, a positive value has no sign, and the fraction belongs to the seconds), and the range comes from the DataSource driver: MySQL / MariaDB `-838:59:59.000000`..`838:59:59.000000` (a nonzero fraction after `59:59` at hour 838 is outside it, for either sign), PostgreSQL `00:00:00`..`24:00:00` (`24:00:00` only with zero minutes and seconds), SQL Server `00:00:00`..`23:59:59.fffffff`, and an unknown driver the strict common `00:00:00`..`23:59:59`. An offset `+HH[:MM[:SS]]` / `-HH[:MM[:SS]]` of at most 15 hours is only for a PostgreSQL `timetz` / `time with time zone` column. Any other spelling, or a value outside the driver's range, is a miss before the driver parses the bind (PostgreSQL rejects a malformed time with an error, not a miss);
  - a `uuid` (and SQL Server `uniqueidentifier`) column takes a canonical 8-4-4-4-12 hexadecimal UUID in any case; any other spelling is a miss before the database parses it (PostgreSQL rejects a malformed bind with an error, not a miss);
  - a boolean column takes `true` / `1` and `false` / `0`;
  - every other column type (string, and `bigint`, which keeps its precision) keeps the string as it is; a `bigint` route key must fit the numeric column rule (a plain decimal string) or it is a miss; an enum column must have a label in `column.enum`, or the key is a miss before PostgreSQL rejects it.
  A transformed route key runs the path string through the column's `transformer.to` (declaration order) exactly once and applies the plain path's validation to the result before binding it. A string is validated by the column rule (a uuid canonical, an integer canonical / safe, a `date` a calendar day, a `datetime` / `timestamp` parseable, a time in the driver's range, a boolean `true` / `1` / `false` / `0`, an enum in `column.enum`) but binds as the transformer returned it: a transformed `date` / `datetime` / integer string keeps its representation, and the code never replaces it with a `Date` it built, so a negative-UTC process cannot shift a date-only value; a transformed boolean string keeps its representation on PostgreSQL and the other drivers, while MySQL / MariaDB bind the parsed boolean because their `TINYINT` compares `'true'` numerically as 0. A value `to` already typed takes the column's class (a number for an integer column must be a safe integer, a `Date` for a date column valid, a boolean for a boolean column a boolean, an enum value a label, and a non-string is never a uuid or a time). A value that fails the check or is not a scalar is a miss, and so is a `to` that throws on the path string (an attacker-controlled input answers 404, never 500); nothing is queried. The lookup runs through `findOne`, so a transformed key hydrates the same shape as a plain key, eager relations included, and keeps its single row (`take: 1`, `LIMIT 1`); that parity is covered for mysql. On mssql a `Raw` parameter is bound without `MssqlParameter`'s type metadata, so a transformed value — and a plain `time` key, which a typed `Time` parameter would reject because its validator runs `Date.parse` on the text — is sent untyped there. A key that is not a string at runtime is a miss too. `getRouteKey()`'s hydrated value resolves when the transformer's `to` accepts what its `from` emits (a round-trippable transformer such as `"item-42"` ↔ `42`). A key that cannot convert is a miss (`null`), never a throw; a `routeKeyName` that is not a column, or an untransformed fractional column, is a configuration bug and throws. A `scope` (H14) adds one `Raw` condition per parent the model has an owning relation to — the join column and the parent's referenced-column value as a named parameter — to the same `where`, so a scoped lookup hydrates like a plain one ([BindableModel › The scope](#bindablemodel)).
- **`getRouteKey()`** (instance) returns `this[routeKeyName ?? primaryKey]`, the route key in the type its column declares: `string | number | bigint | boolean | Date`. It agrees with `findByRouteKey()`, which converts the raw path string to that same type. The column must be loaded: a partial `select` that omits it, or a `null` value, throws the missing-key diagnostic below instead of emitting an unusable `undefined`; `0`, `false`, `""` and `0n` are valid keys. A value that is not a string, finite number, bigint, boolean or valid `Date` (for example an object a `transformer.from` hydrated) throws the non-route-key diagnostic below instead of emitting something a route cannot serialize. It reads the entity metadata to check the route key column, so the model's DataSource must be initialized (as it is after boot, when `route()` runs); without one it throws. A route consumer (H13 [#162](https://github.com/Laratypes/Laratype/issues/162)'s `route()`) serializes a boolean as `"true"` / `"false"` and a Date as its ISO 8601 string with milliseconds (`toISOString()`, which `findByRouteKey()`'s `new Date(key)` parses back); a `date` column is already a `YYYY-MM-DD` string, and a time or a transformed string is already a string. H14 [#163](https://github.com/Laratypes/Laratype/issues/163) uses the value too. DB1 lands it on the model base.

### Diagnostics
The 0.5 `Model` that PR [#346](https://github.com/Laratypes/Laratype/pull/346) @ 74b7e8245a6f86832f6d048bb6a62ed79a33011e changes (`packages/database/src/eloquent/Model.ts`) refuses a password in the query (`findOneBy()`'s check is asynchronous; its callers await it):
- `[@laratype/database] findOneBy() cannot look a user up by password: look the user up without it, then check the password with Hash.check()` (a where object, a class instance included, an array of where objects or a nested relation object that carries the credential column; a nested entity is rewritten to its primary key instead, and a plain where object is checked against the target model's credential field)
- `[@laratype/database] findOneBy() takes a nested entity only by its primary key: save or load it first` (a relation-valued entity without a full primitive primary key — missing, partial, null, undefined, NaN, Infinity, object or array — an empty relation array, an element with no set condition, or an entity without a full key inside a relation operator, before any query)
- `[@laratype/database] findOneBy() cannot rewrite a where nested deeper than 32 levels` (a where nested deeper than 32 containers, before any query)
- `[@laratype/database] findOneBy() cannot rewrite a where nested deeper than 8 relation levels` (a where nested through more than 8 relation keys, separate from the 32-container cap, before any query)
- `[@laratype/database] findOneBy() cannot rewrite a where with more than 10000 objects: a shared where must not expand exponentially` (a where, shared or not, that would visit more than 10,000 containers and operators, before any query; operators on a json or transformer column count toward the budget, while their values are not walked)
- ``[@laratype/database] findOneBy(): `<key>` is a column, not a relation: pass the key value, not an entity`` (an entity instance used as a column value, before any query)
- ``[@laratype/database] findOneBy(): `<key>` is a column, not a relation: pass the column value, not an object`` (a non-primitive value on a plain scalar column — no transformer, not `json`, `jsonb` or `simple-json` — including a non-scalar element of an array, a non-array value of a multi-value or array-valued operator, and a non-scalar operator value such as `Equal({ id: 1 })` or `In([{}])`, before any query)
- `[@laratype/database] findOneBy() takes at least one condition: an empty where matches any row; leave the filter out of find(), findAndCount(), count() or exists() to read all rows` (a root `null`, `undefined`, `{}` or `[]`, the same diagnostic for `findOneBy()` and every guarded `...By` finder, options `where` and aggregate `where`, before any query)
- `[@laratype/database] findOneBy() cannot filter "<path>" with <null|undefined>: write IsNull() for SQL NULL` (a null or undefined at the root of a column, relation or embedded key, in a nested or embedded object or array, or in a relation operator's value; TypeORM's `IsNull()` passes)
- `[@laratype/database] findOneBy() takes a where object[ at "<path>"], got <type>` (a root that is not an object or an array of where objects, an OR branch that is a primitive, a `Date`, a `Buffer` or a nested array, or a `Date`, `Buffer` or `FindOperator` on an embedded key)
- ``[@laratype/database] findOneBy(): "<path>" is a relation: pass an entity, a plain object or a FindOperator, for example `{ author: { id: 1 } }` `` (a primitive, `Date`, `Buffer`, view, nested-array element or other non-entity object on a relation key or in a relation array, a non-array value of a multi-value relation operator, or a view inside a relation operator that is neither a `Buffer` nor a `Uint8Array` on a binary join column)
- ``[@laratype/database] findOneBy(): a FindOperator on "<path>" takes the related row's primary key, not a where object`` (a composite key, a plain where object with anything but the key, or an entity or key object when the relation's join column references another column or in a `MoreThan` / `LessThan` / `MoreThanOrEqual` / `LessThanOrEqual` operator on a to-many relation, inside a relation operator)
- `[@laratype/database] findOneBy(): "<path>" is a string column: pass String(value), got <type>` (a number, boolean or bigint on a string-like column, or a transformer result of another type; also used for a scalar inside a relation operator checked against a string-like referenced column)
- `[@laratype/database] findOneBy(): "<path>" is a numeric column: pass a finite number, a bigint, a boolean or a plain decimal string, got <type>` (a string that is not one plain decimal literal, or a Date/Buffer, on a numeric column; also for a scalar in a relation operator checked against a numeric referenced column)
- `[@laratype/database] findOneBy(): "<path>" is a boolean column: pass a boolean, 0, 1, "0" or "1", got <type>` (any other value on a boolean column)
- `[@laratype/database] findOneBy(): "<path>" is a date/time column: pass a Date or a string, got <type>` (a number, boolean, bigint or Buffer on a date/time column)
- `[@laratype/database] findOneBy(): transformer for "<path>" returned <type>: a transformer must return a scalar value on a non-json column` (a transformer result that is not a scalar for a direct value, array or operator on a non-json column)
- `[@laratype/database] findOneBy(): transformer for "<path>" returned <type>: an array operator needs an array result` (a whole-array transformer result that is not an array for `Any`, `ArrayContains`, `ArrayContainedBy` or `ArrayOverlap`)
- `[@laratype/database] findOneBy(): And() and Or() are not supported on transformer column "<path>": combine separate conditions or use Not() with one operator` (an `And()` or `Or()` operator on a transformer column, including inside `Not()`, or on a json column with a transformer)
- `[@laratype/database] findOneBy(): Raw(sql) is not supported on transformer column "<path>": use Raw((alias) => ...) or Raw((alias) => ..., parameters)` (a non-function `Raw(sql)` on a transformer column, including inside `Not()`, or on a json column with a transformer)
- ``[@laratype/database] findOneBy(): a FindOperator inside the relation array "<path>" is not allowed: put the operator on "<path>" itself, for example `{ <key>: In([...]) }` `` (an operator element inside a relation array, before any query)
- `[@laratype/database] findOneBy(): a row-count operator on "<path>" takes a safe integer, got <type>` (a non-safe-integer value in `MoreThan`, `LessThan`, `MoreThanOrEqual` or `LessThanOrEqual` on a to-many relation)

The async credential cast (`save()` / `update()` / `updateFor()`) rejects, before any repository call:
- `[@laratype/database] <Model> credential cast: "<field>" takes a string or Hash.trusted(hash), got <type>`
- `[@laratype/database] <Model> credential cast: Hash.trusted() is only for the "<field>" column, not "<key>"`

`ModelError` (`name = "ModelError"`):
- `[@laratype/database] <Model> has no primary key: mark one column with @PrimaryColumn or @PrimaryGeneratedColumn`
- `[@laratype/database] <Model> has a composite primary key (<property>, ...): the v1 Model needs one primary key, so set static routeKeyName to the property a lookup uses`
- `[@laratype/database] <Model>.routeKeyName "<name>" is not a column of the model`
- `[@laratype/database] <Model> route key "<name>" is a float or decimal column: a route key must be an integer or string column, or a column with a transformer`
- `[@laratype/database] <Model> has no route key "<name>" loaded: select the column before getRouteKey()`
- `[@laratype/database] <Model> route key "<name>" is not a string, number, bigint, boolean or Date, got <type>`
- `[@laratype/database] <Model> has no column "<name>": where() takes a column property of the model`
- `[@laratype/database] <Model> has no column "<name>": orderBy() takes a column property of the model`
- `[@laratype/database] where() takes one of =, !=, <, <=, >, >=, like, not like, in, not in, got <type>`
- `[@laratype/database] where() takes an array for "<in|not in>", got <type>`
- `[@laratype/database] where() takes a column name or a where object, got <value>`
- `[@laratype/database] where() cannot filter "<column>" with <null|undefined>: IS NULL filters are not part of the v1 surface`
- `[@laratype/database] where() takes a scalar value for "<column>" (a string, a finite number, a bigint, a boolean, a valid Date or a Buffer), got <type>`
- `[@laratype/database] where() takes scalar elements for "<column>" in "<in|not in>" (a string, a finite number, a bigint, a boolean, a valid Date or a Buffer), got <type> at index <n>`
- `[@laratype/database] where() takes a string for "<column>": pass String(value), got <type>`
- `[@laratype/database] where() takes a string for "<column>" in "<in|not in>": pass String(value), got <type> at index <n>`
- `[@laratype/database] where() takes a numeric value for "<column>" (a finite number, a bigint, a boolean or a plain decimal string), got <type>`
- `[@laratype/database] where() takes a numeric value for "<column>" in "<in|not in>" (a finite number, a bigint, a boolean or a plain decimal string), got <type> at index <n>`
- `[@laratype/database] where() takes a boolean value for "<column>" (a boolean, 0, 1, "0" or "1"), got <type>`
- `[@laratype/database] where() takes a boolean value for "<column>" in "<in|not in>" (a boolean, 0, 1, "0" or "1"), got <type> at index <n>`
- `[@laratype/database] where() takes a Date or a string for "<column>", got <type>`
- `[@laratype/database] where() takes a Date or a string for "<column>" in "<in|not in>", got <type> at index <n>`
- `[@laratype/database] where() transformer for "<column>" returned <type>: a transformer must return a scalar value (a string, a finite number, a bigint, a boolean, a valid Date or a Buffer)`
- `[@laratype/database] where() transformer for "<column>" returned <type> at index <n> in "<in|not in>": a transformer must return a scalar value (a string, a finite number, a bigint, a boolean, a valid Date or a Buffer)`
- `[@laratype/database] where() takes at most 1000 elements for "<column>" in "<in|not in>", got <n>`
- `[@laratype/database] <Model>.findOrFail() takes a string, number or bigint primary key, got <type>`
- `[@laratype/database] orderBy() takes "asc" or "desc", got <value>`
- `[@laratype/database] limit() takes a positive safe integer, got <value>`
- `[@laratype/database] paginate() takes a page of 1 or more (a safe integer), got <value>`
- `[@laratype/database] paginate() takes a perPage of 1 to 100, got <value>`
- `[@laratype/database] paginate() takes a page and perPage whose offset is a safe integer, got page <page> and perPage <perPage>`

A column value type refusal — the string, numeric, boolean and date/time column messages for `findOneBy()`, the guarded finders and `where()`, also for a scalar in a relation operator, and the transformer result messages for a non-scalar or non-array result — sets the stable `code: "COLUMN_VALUE_TYPE"` on the thrown error; the message is unchanged. No other refusal carries that code: an empty where, an unknown operator, a too deep where, transformer `And()`/`Or()`/`Raw(sql)`, a row-count operator, and the where-shape, relation-shape and credential rules have no code.

`ModelNotFoundException` (an `Exception`, so the HTTP filter answers 404):
- message (logs, tests): `No query results for model [<Model>] <key>`
- response body: `{ "code": "NOT_FOUND", "message": "Resource not found!" }`

TypeScript (representative; every refusal is at the `ColumnKey` / value type):
- `Argument of type '"nope"' is not assignable to parameter of type 'ColumnKey<User>'` (the two-argument `where()`, and a wrong value type).
- `No overload matches this call` for the three-argument `where()` / a bad operator or `in` operand; the listed signatures name the column and its value type.
- A `null` value (two-argument, object, comparison, or an `in` / `not in` element) does not compile, even for a `T | null` property.
- Object keys, `orderBy` directions and `find` / `findOrFail` keys are checked by their parameter types; a symbol key is not a `ColumnKey`.
- `ColumnKey`, `ModelWhere` and `Page` have a wide default, so the bare name is usable (`ColumnKey` is `string`, `Page` is `Page<any>`).

### Example
```ts
class User extends Model {
  declare readonly id: number;
  declare readonly email: string;
  declare readonly isActive: boolean;
  declare readonly createdAt: Date;
}

const page = await User.query()
  .where("isActive", true)
  .where("createdAt", ">=", new Date("2026-01-01"))
  .orderBy("createdAt", "desc")
  .paginate(1, 15);
// { data: readonly User[], total, perPage: 15, currentPage: 1, lastPage } — UserResource.paginate(page) takes it as is

const user = await User.find(1);                 // User | null
const required = await User.findOrFail(1);       // User, or a 404
const bound = await User.findByRouteKey("1");    // User | null: H7 answers a miss with 404

class Post extends Model {
  declare readonly slug: string;
  static override readonly routeKeyName = "slug";   // /posts/:post looks posts up by slug
}
const post = await Post.findByRouteKey("hello");    // Post | null
```
Tests: [`packages/database/__tests__/Model.statics.test.ts`](../../packages/database/__tests__/Model.statics.test.ts), [`ModelQueryBuilder.test.ts`](../../packages/database/__tests__/ModelQueryBuilder.test.ts), [`Model.findOneBy.sql.test.ts`](../../packages/database/__tests__/Model.findOneBy.sql.test.ts), [`Model.findOneBy.test.ts`](../../packages/database/__tests__/Model.findOneBy.test.ts), [`Model.columnTypes.sql.test.ts`](../../packages/database/__tests__/Model.columnTypes.sql.test.ts), [`Model.finders.sql.test.ts`](../../packages/database/__tests__/Model.finders.sql.test.ts) and the type tests [`ModelQueryBuilder.test-d.ts`](../../packages/database/__tests__/ModelQueryBuilder.test-d.ts). `Model.statics.test.ts` stubs the repository over arrays in memory, as the 0.5 `Model.test.ts` does; most of `ModelQueryBuilder.test.ts` stubs the query builder the same way, and its last group builds a real MySQL `DataSource` and `SelectQueryBuilder` with the `mysql2` driver (a `@laratype/database` devDependency) to read the SQL and parameters, without opening a connection. `Model.findOneBy.sql.test.ts`, `Model.columnTypes.sql.test.ts` and `Model.finders.sql.test.ts` build real TypeORM metadata and SQL the same way. The suite therefore needs the driver but no running database server.

### Non-goals
- No fillable / hidden masking (DB2 [#146](https://github.com/Laratypes/Laratype/issues/146)), relations or `with()` (DB3 [#147](https://github.com/Laratypes/Laratype/issues/147)), migrations (DB4 [#148](https://github.com/Laratypes/Laratype/issues/148)), factories and seeders (DB5 [#149](https://github.com/Laratypes/Laratype/issues/149)) or the container `DataSource` (DB6 [#150](https://github.com/Laratypes/Laratype/issues/150)).
- No relation filters, embedded paths, composite keys, cursor pagination, custom aggregate / paginator API (the inherited TypeORM `sum`, `average`, `minimum`, `maximum` and `count` only run the A10 where guard), soft-delete helpers, a paginator class, page URLs / links, or float / decimal route keys (a transformer owns a fractional key's conversion).
- No `IS NULL` filters: `where()` refuses a `null` or `undefined` value in every form (two-argument, object and comparison operator), and the types exclude both (inside an `in` / `not in` list too), because TypeORM would bind `= NULL`, which never matches, and some drivers reject an undefined bind.
- No HTTP code: the binding, its 404 / 422 choice and the implicit lookup are H7 [#118](https://github.com/Laratypes/Laratype/issues/118) and H14 [#163](https://github.com/Laratypes/Laratype/issues/163).
- No second query builder: TypeORM's `SelectQueryBuilder` stays the only one, and the facade exposes no raw SQL / where string.

### Open questions
- None recorded.

### Acceptance
[#145 Done when](https://github.com/Laratypes/Laratype/issues/145)

---

## Fillable and hidden

### Status
planned → [#146](https://github.com/Laratypes/Laratype/issues/146) (DB2, M3).

### Design (non-binding)
From #146: mass-assignment safety at the type level on the TypeORM entity: `Model.create()` accepts only fillable keys, and `hidden` keys are removed from the serialized type. `fillable` and `hidden` are model statics layered over the entity, not TypeORM column options; `hidden` is a type-level removal for the wire and resource types.

### Acceptance
[#146 Done when](https://github.com/Laratypes/Laratype/issues/146)

---

## Relations and with()

### Status
planned → [#147](https://github.com/Laratypes/Laratype/issues/147) (DB3, M3).

### Design (non-binding)
From #147: `hasOne`, `hasMany`, `belongsTo`, `belongsToMany`, and typed eager loading through `with()`, on TypeORM's relation metadata and `relations` find options. The relation names and their target model types come from the entity's relation properties, so `with()` types the loaded relations.

### Acceptance
[#147 Done when](https://github.com/Laratypes/Laratype/issues/147)

---

## Migrations and introspection

### Status
planned → [#148](https://github.com/Laratypes/Laratype/issues/148) (DB4, M3).

### Design (non-binding)
From #148: a migration runner over TypeORM migrations (`MigrationInterface` and `DataSource.runMigrations`), transactions through the same `DataSource`, and `sauf db:introspect`, which reads the DataSource metadata and generates the `Database` interface that types the schema ([cli.md › Command list](./cli.md#command-list)). Other work waits for it: the queue's database driver ([services.md › Queue](./services.md#queue)), the `job_batches` table ([services.md › Job chains and batches](./services.md#job-chains-and-batches)), and the `oauth_*` tables of the OAuth2 server ([#179](https://github.com/Laratypes/Laratype/issues/179)).

### Acceptance
[#148 Done when](https://github.com/Laratypes/Laratype/issues/148)

---

## Factories and seeders

### Status
planned → [#149](https://github.com/Laratypes/Laratype/issues/149) (DB5, M3).

### Design (non-binding)
From #149: port the current factory and seeder API (`packages/database/src/factories`, `seeders`) onto the v1 Model. The 0.5 `Factory` already builds `DeepPartial` definitions over TypeORM entities and saves them through the model, so the port keeps the `definition()` / `state()` / relation wiring. `sauf db:seed` runs on `examples/basic` ([cli.md › Command list](./cli.md#command-list)).

### Acceptance
[#149 Done when](https://github.com/Laratypes/Laratype/issues/149)

---

## TypeORM adapter

### Status
planned → [#150](https://github.com/Laratypes/Laratype/issues/150) (DB6, M3). Depends on DB1 [#145](https://github.com/Laratypes/Laratype/issues/145) and D7 [#114](https://github.com/Laratypes/Laratype/issues/114).

### Design (non-binding)
From #150 (rescoped after S5): with TypeORM kept, the Model API over TypeORM entities is DB1's `Model` itself, so DB6 covers what lets 0.5 apps upgrade gradually:
- **`DataSource` in the container:** a singleton built from typed config (K1) and the manifest's entities, used by DB1, DB4, DB5, the queue driver and auth. A failed connection fails boot with the driver's message (secrets redacted), instead of only being logged until the `DS` proxy throws `DataSourceNotInitYet`.
- **0.5 compatibility:** `ModelManagement`, `Route.model` and the 0.5 `Model` statics keep working on DB1's `Model` and that binding.
- Out of scope of DB6: `globalThis.__laratype_db` and `__laratype_param_model_map` were D7 [#114](https://github.com/Laratypes/Laratype/issues/114). D7 moved the param map to `ModelBindingRegistry.paramModelMap` (the 0.5 map, kept by H14's "0.5 routes unchanged"), so nothing named `__laratype_param_model_map` is left in `packages/*/src`; H14 adds `ModelBindingRegistry.routeModels` next to it for the v1 implicit binding ([http.md › Model binding](./http.md#model-binding)).

### Acceptance
[#150 Done when](https://github.com/Laratypes/Laratype/issues/150)
