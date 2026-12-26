---
"@laratype/auth": patch
---

Breaking change: TokenGuard.attempt() checks every lookup field whose name is a column path against the database column value rule before the lookup: a number or boolean on a string-like column (an enum column too: pass String(value)) or a string that is not a plain decimal on a numeric column resolves null before any query and before any password check. A declared foreign-key column and a relation with one join column are checked against the join column, the name of an embed resolves null, an unknown name or a leaf that exists only inside an embed still rejects through TypeORM after the known fields are checked, a transformer.to that throws rejects, and a column transformer's to runs twice for one attempt (the check and the TypeORM query).
