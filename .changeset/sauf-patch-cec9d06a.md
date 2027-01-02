---
"sauf": patch
---

A failed boot of the built app (dist/index.js, dist/cli.js) prints its error to stderr and exits with code 1, after waiting at most 2 seconds for stdout and stderr to flush
