const ERROR_TAGS: ReadonlySet<string> = new Set(["[object Error]", "[object DOMException]"]);

/**
 * Whether `value` is an Error, of this realm or another one. Not `node:util`: it must run on edge runtimes too, and
 * `Error.isError` is missing on Node 22.
 */
export const isError = (value: unknown): value is Error => {
  if (typeof value !== "object" || value === null) return false;
  try {
    if (value instanceof Error || (Error as { isError?: (value: unknown) => boolean }).isError?.(value)) return true;
    return ERROR_TAGS.has(Object.prototype.toString.call(value));
  } catch {
    // A value whose prototype or tag cannot be read (a strict Proxy) is not an Error
    return false;
  }
};
