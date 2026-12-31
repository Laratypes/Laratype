---
"@laratype/http": patch
---

A returned native 5xx keeps its header and status rules after every middleware, without a copy of its body; a 204 or 205 takes no Content-Length from the context, a lightweight one has none, and a decoded fetch() result takes neither Content-Encoding nor Content-Length; an unsent stream is cancelled; a contract middleware's Response returned before the handler step completed is sent.
