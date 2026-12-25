---
"@laratype/database": patch
---

Build and test against mysql2 ^3.26.1. mysql2 is installed by the app, not by this package: an app on mysql2 3.24.6 or older must upgrade it to 3.25.0 or later itself (GHSA-f763-mv98-7rv9, CVE-2026-139877).
