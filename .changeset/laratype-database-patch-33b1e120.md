---
"@laratype/database": patch
---

findOneBy() checks a nested Model entity's own credential field: a relation lookup by a loaded row or an unset credential still passes, while a plaintext value built from input is refused.
