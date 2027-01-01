---
"@laratype/contract": patch
---

Route path check, breaking: a param name is one or more ASCII letters, digits, "_" or "-"; anything else is refused. Write `:id{\d+}`, not `:id(\d+)`. Text after a name (`.json`, `:publish`, `@`) goes in its own segment (`:file/.json`) or in the regex (`:file{[^/]+\.json}`). A param is optional when its segment ends with `?` and the whole path ends with `?`; in a path that does not end with `?`, a `?` after a param name or after its regex is refused. An unescaped `^` outside a character class is refused in a param regex, which always matches the whole segment; write `\^` for a literal `^`. `a\\1` and `[(?<>]+` are accepted. Where a short rewrite exists, the error says what to write instead.
