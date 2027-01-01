---
"sauf": patch
---

sauf build records constructor DI metadata, as sauf dev does, so a class with constructor parameters resolves in production, and abstract classes are recorded as abstract. Breaking change: Yes. An app with a class with constructor parameters (an Error subclass too) or with an abstract class must have @laratype/core installed (npm install @laratype/core); without it the build fails. The built dist/cli.js runs again: the paths step no longer rewrites it. sauf dev now compiles .mts and .cts files. A cached scan is dropped when a followed symlink or a parent folder leaves the project. A module index linked from outside the project is not loaded. sauf dev also stops the app when its startup fails to close. A constructor parameter typed by a class gets the container's instance in the build, as in sauf dev, even if it has a default value. Where the default matters, bind the value or use @Inject(token).
