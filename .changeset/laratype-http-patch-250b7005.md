---
"@laratype/http": patch
---

r.request() mounts a FormRequest on a contract endpoint (H10 #137): it is checked at boot, and its messages and async rules answer the same 422 as the body schema.
