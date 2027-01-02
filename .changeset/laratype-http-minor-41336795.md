---
"@laratype/http": minor
---

H18 #261: two Route.api groups mounted on one app behave as one group, or mount() of the later one fails with both routes named. Breaking: contractAuth(), contractPolicies(), UNENFORCED_NOTICE and createNestedRoute are not exported (use defineRouteGroup for createNestedRoute; registerContractAuth() and registerContractPolicies() stay).
