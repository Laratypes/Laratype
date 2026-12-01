---
"@laratype/auth": patch
---

A7 #338: register each app's guard strategies on its own passport instance, bound in the app container as PASSPORT, so two apps in one process keep them apart and a guard removed from the config leaves none.
