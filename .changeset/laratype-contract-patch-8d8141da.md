---
"@laratype/contract": patch
---

Route path validation refuses a param regex that contains `#` or `@` before a digit or `.*$`; is empty or not a valid regex by itself; has a named group or a backreference (`\1` to `\9`, `\k`); starts with a `(?` group other than `(?:` whose closing `)` ends the pattern; has a brace that is not a quantifier (`{2}`, `{2,}`, `{2,4}`) or a `/` after a quantifier brace. In a path with a param or wildcard it also refuses a plain segment containing `|`, `{`, `}`, `?`, or `#` or `@` before a digit, and a path with no param or wildcard is not checked.
