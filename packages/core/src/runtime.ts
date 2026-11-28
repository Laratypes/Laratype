/** The dev check shared by the container and the facades: `__PROD__` first, then `NODE_ENV`. */
export const isProduction = (): boolean => {
  const g = globalThis as { __PROD__?: boolean, process?: { env?: Record<string, string | undefined> } }
  return g.__PROD__ ?? g.process?.env?.NODE_ENV === 'production'
}

/**
 * The test check for the fallback dev warning: `NODE_ENV=test`, or any non-empty `VITEST` value (vitest sets it to
 * `'true'`, and `'false'` still counts: the check is "is this a test run", not a boolean parse). Read through
 * `globalThis.process` like `isProduction()`, so a browser bundle without `process` keeps working.
 */
export const isTestRun = (): boolean => {
  const g = globalThis as { process?: { env?: Record<string, string | undefined> } }
  const env = g.process?.env
  return env?.NODE_ENV === 'test' || (env?.VITEST !== undefined && env.VITEST !== '')
}
