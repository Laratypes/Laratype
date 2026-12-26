---
"@laratype/http": patch
---

r.bind() mounts a model with a composite primary key when it sets a string routeKeyName; without one it is still refused at mount.
