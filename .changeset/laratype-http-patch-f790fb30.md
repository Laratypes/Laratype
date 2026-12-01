---
"@laratype/http": patch
---

H37 #322: refuse an ad-hoc route that can match a contract route's requests at boot, and fail boot when two contract routes have the same method and shape (an app with such a pair booted before even though its second route never ran). The check compares the routes of one `Route.api` group, and only routes with the same HTTP method: a route in another group, or one registered on the app directly, is not checked. For the routes it compares, a shadowed route never answers without its scope middleware, policies or auth.
