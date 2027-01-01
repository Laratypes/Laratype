---
"@laratype/http": patch
---

A returned native 5xx that is put back keeps its `statusText`, a lightweight one included. A returned 5xx left in `c.res` after its body was read or locked, or an error answer that a middleware puts over a returned 5xx and reads, is sent with its status and headers and no body, and keeps its own `statusText`. A put-back cancels the stream of the answer it replaces, unless that stream was already handed on to a returned `Response`. On Bun, a returned 5xx that is put back after its stream was read has its status and headers and no body.
