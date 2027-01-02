---
"@laratype/core": patch
---

A class without a constructor of its own needs the metadata of the constructor it inherits; without it the container answers Cannot autowire. This applies to parents written as a class. Breaking change: Yes. Bind the class with a factory, or give it its own constructor that calls super(...) with the values it wants.
