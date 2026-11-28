---
"@laratype/auth": patch
---

A7 #338 round 1: Passport.authenticate() falls back per strategy name to the module-global passport (a 0.5 strategy registered with passport.use()), while every guard strategy stays on the app's own PASSPORT instance and wins over a same-named global one.
