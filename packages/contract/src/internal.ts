// Helpers shared by the contract modules. Three are re-exported from index.ts, all marked `@internal`, so they are not
// part of the documented public API: `isEndpointPath`, the endpoint path rule `@laratype/client` validates each manifest
// path with, and `leavesOrigin`/`isAbsoluteUrl`, the origin and baseUrl rules it follows (C11 #293).

export type Digit = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9";

/** `"201"` → `201`: builds status unions from template strings. */
export type ToNumber<S> = S extends `${infer N extends number}` ? N : never;

/** An error status, 400 to 599: what `defineError`, `ContractError` and `throws` accept. */
export const isFailureStatus = (status: unknown): status is number =>
  Number.isInteger(status) && (status as number) >= 400 && (status as number) <= 599;

/** Throws the package's TypeError: `[@laratype/contract] <message>`. */
export const fail = (message: string): never => {
  throw new TypeError(`[@laratype/contract] ${message}`);
};

/** One leading "/" (not "//" or "/\") and no control character: the endpoint path rule. */
const PATH_START = /^\/(?![/\\])/;
/** The control characters a path must not contain (C0 controls and DEL). */
const PATH_CONTROLS = /[\u0000-\u001f\u007f]/;

/**
 * The endpoint path rule without a diagnostic: no leading "//" or "/\\", no control character.
 * @internal Shared with `@laratype/client`'s manifest validation; not part of the documented public API.
 */
export const isEndpointPath = (path: unknown): path is string =>
  typeof path === "string" && PATH_START.test(path) && !PATH_CONTROLS.test(path);

/**
 * Whether `value` is a plain object: a `null` prototype or any realm's `Object.prototype` (an iframe's or a vm's too),
 * so an array, a `Map`, a `Set`, a `Date` or a class instance is not one. A realm's `Object.prototype` is the root of its
 * chain and has its own `hasOwnProperty`; a bare null-prototype object used as a prototype is not it. A proxy whose
 * `getPrototypeOf` throws is not one either, so its error never replaces the caller's diagnostic.
 */
export const isPlainObject = (value: unknown): boolean => {
  if (typeof value !== "object" || value === null) return false;
  try {
    const prototype: object | null = Object.getPrototypeOf(value as object);
    return prototype === null || (Object.getPrototypeOf(prototype) === null && Object.prototype.hasOwnProperty.call(prototype, "hasOwnProperty"));
  } catch {
    return false;
  }
};

/** Splits a route path into its segments; a "/" inside a closed `{...}` stays in its segment. */
const splitRouteSegments = (path: string): string[] => {
  const closing = new Map<number, number>();
  const opens: number[] = [];
  for (let index = 0; index < path.length; index++) {
    const char = path[index];
    if (char === "{") opens.push(index);
    else if (char === "}" && opens.length > 0) closing.set(opens.pop()!, index);
  }
  const segments: string[] = [];
  let current = "";
  let index = 0;
  while (index < path.length) {
    const char = path[index]!;
    if (char === "/") {
      segments.push(current);
      current = "";
      index++;
      continue;
    }
    if (char === "{") {
      const close = closing.get(index);
      if (close !== undefined) {
        current += path.slice(index, close + 1);
        index = close + 1;
        continue;
      }
    }
    current += char;
    index++;
  }
  segments.push(current);
  if (segments[0] === "") segments.shift();
  return segments;
};

/** A param segment's name and regex text; undefined when the segment is not a complete param. */
const parseRouteParam = (segment: string): { readonly name: string; readonly regex: string | undefined } | undefined => {
  if (!segment.startsWith(":")) return undefined;
  const rest = segment.slice(1);
  if (rest === "") return undefined;
  const brace = rest.indexOf("{");
  if (brace === -1) return /^[^{}]+$/.test(rest) ? { name: rest, regex: undefined } : undefined;
  const name = rest.slice(0, brace);
  if (name === "" || /[{}]/.test(name) || !rest.endsWith("}")) return undefined;
  return { name, regex: rest.slice(brace + 1, -1) };
};

/** Counts the backslashes ending just before `at`, to tell an escaped brace from a quantifier's. */
const backslashesBefore = (text: string, at: number): number => {
  let count = 0;
  for (let index = at - 1; index >= 0 && text[index] === "\\"; index--) count++;
  return count;
};

/**
 * Refuses a brace that is not a quantifier (`{2}`, `{2,}`, `{2,4}`), escaped or not, including the braces of `\p{..}`
 * and `\u{..}`, and a `/` after a quantifier brace.
 */
const routeRegexBraceIssue = (pattern: string): string | undefined => {
  const isDigit = (char: string | undefined) => char !== undefined && char >= "0" && char <= "9";
  const lastSlash = pattern.lastIndexOf("/");
  const notQuantifier = (token: string) => {
    const hint = token.startsWith("\\p") || token.startsWith("\\P")
      ? 'list the characters in a class, such as "[a-z]"'
      : token.startsWith("\\u")
        ? 'write a code point as "\\uXXXX"'
        : `write "${token.endsWith("}") ? "\\x7d" : "\\x7b"}" for a literal brace`;
    return `has a brace ${JSON.stringify(token)} that is not a quantifier ({2}, {2,}, {2,4}); ${hint}`;
  };
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index]!;
    if (char === "{") {
      const escaped = backslashesBefore(pattern, index) % 2 === 1;
      const afterEscapeLetter =
        index >= 2 &&
        (pattern[index - 1] === "p" || pattern[index - 1] === "P" || pattern[index - 1] === "u") &&
        pattern[index - 2] === "\\" &&
        backslashesBefore(pattern, index - 2) % 2 === 0;
      if (escaped || afterEscapeLetter) {
        return notQuantifier(pattern.slice(escaped ? index - 1 : index - 2, index + 1));
      }
      let at = index + 1;
      const digits = at;
      while (isDigit(pattern[at])) at++;
      if (at === digits) return notQuantifier("{");
      if (pattern[at] === ",") {
        at++;
        while (isDigit(pattern[at])) at++;
      }
      if (pattern[at] !== "}") return notQuantifier("{");
      if (lastSlash > at) {
        return `has a "/" after the quantifier ${JSON.stringify(pattern.slice(index, at + 1))}; write "\\x2f" for that "/"`;
      }
      index = at;
      continue;
    }
    if (char === "}") {
      const escaped = backslashesBefore(pattern, index) % 2 === 1;
      return notQuantifier(escaped ? pattern.slice(index - 1, index + 1) : "}");
    }
  }
  return undefined;
};

/** A token of a param regex that is refused, as `scanParamRegex` finds it. */
interface RegexToken {
  readonly kind: "caret" | "group" | "backreference";
  readonly text: string;
}

/**
 * The first unescaped "^", named group or backreference outside a character class, in one pass over a regex that
 * compiles.
 */
const scanParamRegex = (pattern: string): RegexToken | undefined => {
  let inClass = false;
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index]!;
    if (char === "\\") {
      const next = pattern[index + 1] ?? "";
      if (!inClass && next >= "1" && next <= "9") return { kind: "backreference", text: `\\${next}` };
      if (!inClass && next === "k") {
        const close = pattern[index + 2] === "<" ? pattern.indexOf(">", index + 3) : -1;
        return { kind: "backreference", text: close === -1 ? "\\k" : pattern.slice(index, close + 1) };
      }
      index++;
    } else if (inClass) {
      if (char === "]") inClass = false;
    } else if (char === "[") {
      inClass = true;
    } else if (char === "^") {
      return { kind: "caret", text: "^" };
    } else if (char === "(" && pattern.startsWith("?<", index + 1)) {
      const after = pattern[index + 3];
      if (after !== "=" && after !== "!") {
        return { kind: "group", text: pattern.slice(index, pattern.indexOf(">", index + 3) + 1) };
      }
    }
  }
  return undefined;
};

/**
 * Whether the group a regex that compiles starts with closes at its last character, in one pass: a ")" that is escaped
 * or inside a character class closes nothing.
 */
const leadingGroupEndsPattern = (pattern: string): boolean => {
  let depth = 0;
  let inClass = false;
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index]!;
    if (char === "\\") index++;
    else if (inClass) {
      if (char === "]") inClass = false;
    } else if (char === "[") inClass = true;
    else if (char === "(") depth++;
    else if (char === ")" && --depth === 0) return index === pattern.length - 1;
  }
  return false;
};

/** Text a param regex must not contain: "#" or "@" followed by a digit, or by a backslash and a digit. */
const PARAM_MARKER = /[#@]\\?[0-9]/;

/** A whole param name, and the run of name characters at the start of a longer text. */
const PARAM_NAME = /^[A-Za-z0-9_-]+$/;
const PARAM_NAME_START = /^[A-Za-z0-9_-]*/;
/** A param written with its regex in parentheses: the name, the regex text and an optional "?". */
const PARAM_IN_PARENTHESES = /^:([A-Za-z0-9_-]+)\(([\s\S]*)\)(\??)$/;

/** Names a param must not have: every object reads them as members of its prototype chain. */
const RESERVED_PARAM_NAMES: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);
const reservedRefusal = (name: string): string =>
  `param ${JSON.stringify(name)}: a param must not be named "__proto__", "constructor" or "prototype"`;

/** The refusal of a param name, without naming the route. */
const nameRefusal = (name: string): string =>
  `param ${JSON.stringify(name)}: a param name is one or more ASCII letters, digits, "_" or "-"`;
const OPTIONAL_HINT = 'a param is optional only when its segment ends with "?" and the path ends with "?"';

/** Why the name of a param is refused, with what to write instead. */
const paramNameIssue = (name: string): string => {
  const start = PARAM_NAME_START.exec(name)![0];
  const suffix = name.slice(start.length);
  if (suffix.startsWith("?")) return `${nameRefusal(name)}; ${OPTIONAL_HINT}`;
  if (suffix.startsWith("(")) return `${nameRefusal(name)}; write ":name{regex}"`;
  if (start === "") return nameRefusal(name);
  return `${nameRefusal(name)}; put the text after the name in its own segment, or write a regex for the whole segment (":name{regex}")`;
};

/** Why a param written as `:name(regex)` is refused; undefined for any other segment. */
const parenthesesIssue = (segment: string, optionalPath: boolean): string | undefined => {
  const match = PARAM_IN_PARENTHESES.exec(segment);
  if (match === null) return undefined;
  const [, name, regex, optional] = match as unknown as [string, string, string, string];
  if (RESERVED_PARAM_NAMES.has(name)) return reservedRefusal(name);
  if (optional !== "" && !optionalPath) return `${nameRefusal(name)}; ${OPTIONAL_HINT}`;
  const accepted = !PATH_CONTROLS.test(regex) && !(optionalPath && regex.includes("/")) && paramRegexIssue(regex) === undefined;
  return `${nameRefusal(name)}; write "${accepted ? `:${name}{${regex}}${optional}` : ":name{regex}"}"`;
};

/** Why a param's regex text is refused, without naming the route or the param. */
const paramRegexIssue = (pattern: string): string | undefined => {
  if (pattern.includes("$")) {
    return `the regex ${JSON.stringify(pattern)} contains "$"; a param regex always matches the whole segment, so "$" is not needed, and neither is "^"; write "\\x24" for a literal dollar`;
  }
  const marker = PARAM_MARKER.exec(pattern);
  if (marker !== null) {
    const char = marker[0][0]!;
    return `the regex ${JSON.stringify(pattern)} contains ${JSON.stringify(marker[0])}; a param regex must not contain "#" or "@" followed by a digit, or by a backslash and a digit; write "[${char}]" for a literal "${char}", or write it last in a character class, "[a-z0-9${char}]"`;
  }
  if (pattern === "") return "the regex is empty; write a regex between the braces";
  try {
    new RegExp(pattern);
  } catch {
    return `the regex ${JSON.stringify(pattern)} is not a valid regular expression by itself`;
  }
  const token = scanParamRegex(pattern);
  if (token?.kind === "caret") {
    return `the regex ${JSON.stringify(pattern)} contains "^"; a param regex always matches the whole segment, so "^" is not needed; write "\\^" for a literal "^"`;
  }
  if (token?.kind === "group") {
    return `the regex ${JSON.stringify(pattern)} has a named group ${JSON.stringify(token.text)}; use a non-capturing group "(?:...)" instead`;
  }
  if (token !== undefined) {
    const hint = token.text.startsWith("\\k") ? 'write "k" for a literal "k"' : "write the repeated part out again";
    return `the regex ${JSON.stringify(pattern)} has a backreference ${JSON.stringify(token.text)}; a param regex must not use backreferences ("\\1" to "\\9", "\\k"); ${hint}`;
  }
  if (pattern.startsWith("(?") && !pattern.startsWith("(?:") && leadingGroupEndsPattern(pattern)) {
    return `the regex ${JSON.stringify(pattern)} starts with a "(?" group other than "(?:" whose closing ")" ends the pattern; write it as "(?:...)" or put the rest of the pattern after the group`;
  }
  const brace = routeRegexBraceIssue(pattern);
  if (brace !== undefined) return `the regex ${JSON.stringify(pattern)} ${brace}`;
  return undefined;
};

/** Characters a literal segment of a checked route path must not contain, plus "#" or "@" before a digit. */
const LITERAL_SEGMENT_REFUSED = /[\\^$+()\[\]{}|?*:]|[#@][0-9]/;

/**
 * Why a literal segment of a checked route path is refused, without naming the route. ":" is refused only when the path
 * has a param or a wildcard.
 */
const literalSegmentIssue = (segment: string, dynamic: boolean): string | undefined => {
  const match = LITERAL_SEGMENT_REFUSED.exec(dynamic ? segment : segment.replaceAll(":", ""));
  if (match === null) return undefined;
  const slashed = segment.replaceAll(":", "/");
  const hint = match[0] === ":" && !LITERAL_SEGMENT_REFUSED.test(slashed) ? `; write ${JSON.stringify(slashed)} instead` : "";
  return `the segment ${JSON.stringify(segment)} contains ${JSON.stringify(match[0])}; a literal segment of a checked route path must not contain "\\", "^", "$", "+", "(", ")", "[", "]", "{", "}", "|", "?", "*", or "#" or "@" followed by a digit, or ":" when the path has a param or a wildcard${hint}`;
};

/**
 * Why a route path is refused, or `undefined`: a path whose raw text contains `/:` or `*`, or contains `:` and ends
 * with `?`, is checked for an unbalanced brace, a colon segment that is not a complete param, a refused param name or
 * regex, and refused literal segment text. Shared by `checkPath` and `@laratype/http` for ad-hoc and 0.5 routes.
 * @internal
 */
export const routePathIssue = (path: string): string | undefined => {
  const dynamic = path.includes("/:") || path.includes("*");
  if (!dynamic && !(path.includes(":") && path.endsWith("?"))) return undefined;
  const opens: number[] = [];
  for (let index = 0; index < path.length; index++) {
    const char = path[index];
    if (char === "{") opens.push(index);
    else if (char === "}") {
      if (opens.length === 0) return 'the path has an unbalanced "}"';
      opens.pop();
    }
  }
  if (opens.length > 0) return 'the path has an unbalanced "{"';
  const segments = splitRouteSegments(path);
  const optionalPath = path.endsWith("?");
  const parsed = segments.map((segment) => {
    const text = optionalPath && segment.includes(":") && segment.endsWith("?") ? segment.slice(0, -1) : segment;
    return { segment, param: parseRouteParam(text) };
  });
  for (const { segment, param } of parsed) {
    const parentheses = parenthesesIssue(segment, optionalPath);
    if (parentheses !== undefined) return parentheses;
    if (param !== undefined) {
      if (!PARAM_NAME.test(param.name)) return paramNameIssue(param.name);
      if (RESERVED_PARAM_NAMES.has(param.name)) return reservedRefusal(param.name);
      if (param.regex === undefined) continue;
      if (optionalPath && param.regex.includes("/")) {
        return `param ${JSON.stringify(param.name)}: the regex ${JSON.stringify(param.regex)} contains "/", which a param regex must not contain when the path ends with "?"; drop the "?" at the end of the path, or write a regex without "/"`;
      }
      const issue = paramRegexIssue(param.regex);
      if (issue !== undefined) return `param ${JSON.stringify(param.name)}: ${issue}`;
      continue;
    }
    if (segment.startsWith(":")) {
      return `the segment ${JSON.stringify(segment)} is not a complete param; write ":name" or ":name{regex}" (a trailing "?" is optional only when the path ends with "?")`;
    }
    if (segment === "*") continue;
    const issue = literalSegmentIssue(segment, dynamic);
    if (issue !== undefined) return issue;
  }
  return undefined;
};

/**
 * An endpoint path starts with one "/": the client appends it to `baseUrl`, so `":tenant/x"` could extend the host, and
 * under a same-origin `baseUrl` a `"//evil.com"` (or `"/\evil.com"`, `"/\t/evil.com"`, as URL parsing reads them) is another host.
 */
export const checkPath = (path: unknown, label: string): string => {
  if (typeof path !== "string" || !PATH_START.test(path)) {
    fail(`${label}: the path must start with one "/", got ${typeof path === "string" ? JSON.stringify(path) : typeof path}`);
  }
  // URL parsing drops tab, LF and CR: "/\t/evil.com" is "//evil.com"; the other control characters are refused with them
  if (PATH_CONTROLS.test(path as string)) fail(`${label}: the path must not contain control characters, got ${JSON.stringify(path)}`);
  const issue = routePathIssue(path as string);
  if (issue !== undefined) fail(`${label}: route ${JSON.stringify(path)}: ${issue}`);
  return path as string;
};

/** `fetch` refuses a body on GET, so such an endpoint could never be called. */
export const NO_GET_BODY = "a GET endpoint cannot have a body";

/**
 * The control-character set of the origin rule: C0 controls and space, which URL parsing drops from the start of a
 * relative URL (`" http://x"` is `http://x`).
 */
const C0_AND_SPACE = "\\u0000-\\u0020";
/** Tab, LF and CR, the controls of that set URL parsing drops anywhere (`"/\t/evil.com"` is `"//evil.com"`). */
const DROPPED_CONTROLS = "\\t\\n\\r";
const LEADING_CONTROLS = new RegExp(`^[${C0_AND_SPACE}]+`);
const ANY_CONTROLS = new RegExp(`[${DROPPED_CONTROLS}]`, "g");

/** A scheme at the start of a URL, the one scheme regex of the origin rule and the client's absolute-baseUrl test. */
const URL_SCHEME = /^[a-z][a-z\d+.-]*:/i;

/**
 * Whether URL parsing reads `path` as another host or as another URL, without `URL` (string work only): it drops a
 * leading run of C0 controls and spaces and every tab, LF and CR, and reads `\` as `/`. Then `//x` is a host, and a
 * leading `scheme:` is another URL (`http:/x` is another host from an https page; `javascript:` is not a path at all).
 *
 * This is the one origin rule: `buildUrl` runs it on the pathname it builds, and `@laratype/client` on the joined
 * pathname and on a path `baseUrl` (C11 [#293](https://github.com/Laratypes/Laratype/issues/293)). It covers every
 * input the former URL-based client check refused: a relative path either stays below a leading `/` after that
 * normalization, or starts with `//` (an invalid host included) or a scheme.
 *
 * @internal
 */
export const leavesOrigin = (path: string): boolean => {
  const parsed = path.replace(LEADING_CONTROLS, "").replace(ANY_CONTROLS, "").replace(/\\/g, "/");
  return parsed.startsWith("//") || URL_SCHEME.test(parsed);
};

/**
 * Whether `value` is written as an absolute URL: a scheme and `//` (`https://…`), decided on the raw string. So
 * `localhost:3000/api` and `http:/evil.com` are not absolute, and `HTTPS://…` is. Shares the one scheme regex with
 * `leavesOrigin`.
 *
 * @internal
 */
export const isAbsoluteUrl = (value: string): boolean => {
  const scheme = URL_SCHEME.exec(value);
  return scheme !== null && value.startsWith("//", scheme[0].length);
};
