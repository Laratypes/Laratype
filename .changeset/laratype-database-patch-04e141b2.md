---
"@laratype/database": patch
---

Build and test against mysql2 ^3.26.6. mysql2 is installed by the app, not by this package: an app on mysql2 older than 3.26.6 must upgrade it to 3.26.6 or later itself (GHSA-f763-mv98-7rv9, CVE-2026-139877 and later advisory fixes in 3.26.2 to 3.26.5).
