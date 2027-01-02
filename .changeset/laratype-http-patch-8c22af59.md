---
"@laratype/http": patch
---

Breaking change: Yes. Share one body read per request on a route that raises its body cap, and reword the two Content-Type 400 messages.
