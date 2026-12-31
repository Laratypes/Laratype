---
"@laratype/http": patch
---

A returned native 5xx keeps its header and status rules after every middleware, without a copy of its body; a 204 or 205 takes no Content-Length from the context, a lightweight one has none, and a decoded fetch() result takes neither Content-Encoding nor Content-Length; the stream is cancelled for a lightweight 204, 205 or 304, a refused Response, and a returned 5xx that a thrown error replaces, unless it was locked or read; a contract middleware's Response returned before the handler step completed is sent.
