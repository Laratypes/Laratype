---
"@laratype/support": patch
---

A7 #338: load the env file once in EnvLoadServiceProvider.register(), before every other provider's register(), instead of in boot().
