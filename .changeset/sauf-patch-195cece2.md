---
"sauf": patch
---

Breaking change: Yes. sauf build refuses a module format it cannot record metadata for (AMD, UMD or System): set "module" in tsconfig.build.json to CommonJS, an ES format such as ES2022, or a Node format such as NodeNext. It also fails on a constructor parameter that refers to a class or another runtime value (a token, for example) through an import alias inside a namespace: name the class or value itself, not the alias, as the type or in @Inject. dist/app.manifest.js is now written last.
