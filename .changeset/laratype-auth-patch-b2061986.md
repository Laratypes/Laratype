---
"@laratype/auth": patch
---

TokenGuard.verify() loads the user through the public Model.find(id): a numeric id on a string primary key is looked up as String(id), a plain decimal string is accepted for a numeric key, and an id that cannot fit the key denies the token with no query or throw; a lookup error still rejects. tokenable_id follows the same rule.
