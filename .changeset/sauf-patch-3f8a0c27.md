---
"sauf": patch
---

`sauf types:generate` and the dev scan warn about a `_scope.ts` with no contract below it: it is not part of the generated tree. A param folder named `__proto__`, `constructor` or `prototype` is refused, by the scan and by `sauf make:contract`.
