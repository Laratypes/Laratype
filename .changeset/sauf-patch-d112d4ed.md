---
"sauf": patch
---

sauf build records constructor DI metadata, as sauf dev does, so classes with constructor dependencies resolve in production. Breaking change: Yes. An app with such classes must have @laratype/core installed (npm install @laratype/core); without it the build fails. sauf dev now compiles .mts and .cts files, and no longer reuses a scan after a followed symlink leaves the project or leaves the app running when its startup fails to close
