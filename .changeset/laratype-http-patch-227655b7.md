---
"@laratype/http": patch
---

H35 #320: add the trustProxy http config setting, so request.ip() and the rate limit use the X-Forwarded-For client when the socket peer is a named trusted proxy.
