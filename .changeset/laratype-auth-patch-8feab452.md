---
"@laratype/auth": patch
---

A7 #338 round 1: Passport.authenticate() falls back per strategy name to the module-global passport (a 0.5 strategy registered with passport.use()), while every guard strategy stays on the app's own PASSPORT instance and wins over a same-named global one. Each request runs its own strategy object (A7 #338 round 2), so overlapping requests never share passport's success/fail callbacks, and a name list is tried in order (passport's rule). An async strategy that rejects now reaches the request's next(err) (or the callback) instead of leaving the request unsettled (A7 #338). A non-Error strategy failure is normalized to an Error before next() (A7 #338). A synchronous throw from a strategy after a layer decided no longer replaces a later layer's result in a name list (A7 #338).
