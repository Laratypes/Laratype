---
"@laratype/auth": patch
---

TokenGuard.verify() loads the user through the public Model.find(id): the id is looked up as given first, and when that resolves null and the id is a finite number it is looked up again as String(id), so a numeric id finds a string primary key and a plain decimal string is accepted for a numeric key; an id that cannot be the key denies the token with no query or throw, and a lookup error still rejects. tokenable_id follows the same rule.
