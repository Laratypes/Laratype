---
"@laratype/http": patch
---

A returned native 5xx keeps its header and status rules after every middleware; the bodyless and decoded fetch() header rules hold over context headers; an unsent stream is cancelled; a contract middleware's Response returned before the handler step completed is sent.
