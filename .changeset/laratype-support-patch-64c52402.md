---
"@laratype/support": patch
---

`ContextApi.run()` has the type of what its callback returns, so a call returned from a `void` function needs a callback that returns void
