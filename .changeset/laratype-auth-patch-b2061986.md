---
"@laratype/auth": patch
---

TokenGuard.verify() looks the user up with findOneBy on the model's primary key, keeping a findOneBy override working: an id that is not a string, a finite number or a bigint denies before any query; a column value type refusal (code COLUMN_VALUE_TYPE) denies, except that a finite numeric id is looked up once more as String(id) after that refusal, never after an empty result, and a second refusal denies; every other error rejects. tokenable_id follows the same rule.
