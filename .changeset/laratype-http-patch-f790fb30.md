---
"@laratype/http": patch
---

H37 #322: refuse an ad-hoc route that can match a contract route's requests at boot, and two contract routes with the same method and shape, so a shadowed route never answers without its scope middleware, policies or auth.
