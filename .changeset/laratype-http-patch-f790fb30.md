---
"@laratype/http": patch
---

H37 #322: refuse an ad-hoc route that can match a contract route's requests at boot, and fail boot when two contract routes have the same method and shape (an app with such a pair booted before even though its second route never ran), so a shadowed route never answers without its scope middleware, policies or auth.
