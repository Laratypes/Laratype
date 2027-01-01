---
"@laratype/http": patch
---

A returned native 5xx that is put back keeps its `statusText`, a lightweight one included. A returned 5xx left in `c.res` after its body was read or locked, or another error answer put there, is sent with its status and headers and no body. An answer that a 5xx replaces has its body cancelled, unless a returned `Response` is sending that stream.
