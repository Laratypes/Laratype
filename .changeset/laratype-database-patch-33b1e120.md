---
"@laratype/database": patch
---

findOneBy() rewrites a nested entity to its primary-key map before the query, so TypeORM matches a loaded row by its key only and never compares its other columns. This is a behaviour change: non-key fields on a nested entity no longer narrow the match, and an entity without a full primitive primary key (including `User.create(body)`) is refused with a new diagnostic instead of matching arbitrary rows. Plain where objects still check the target model's credential field, and a `FindOperator` is left untouched. A class-instance where container is traversed again, and an embedded relation is matched by its key like a top-level relation. On a column key, a class-instance value is checked read-only and passed through unchanged, an entity instance there is refused, and a non-primitive value on a plain scalar column is refused with a diagnostic naming the key.
