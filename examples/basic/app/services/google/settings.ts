import { Env } from "@laratype/support";

/** The mounted callback route (`app/api/google/callback.ts`): `AUTH_GOOGLE_CALLBACK_URL` must name it. */
const CALLBACK_PATH = "/api/google/callback";

const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/** The environment names the process declares, ignoring an empty one (`Env.get()` returns its default for `''`). */
const environmentNames = () =>
  [process.env.NODE_ENV, Env.get('APP_ENV', '')].filter((name): name is string => Boolean(name));

/**
 * The Google skip keys off an explicit non-production signal, never a missing NODE_ENV: `sauf dev` sets `__PROD__`
 * false. Otherwise `production` in NODE_ENV or APP_ENV wins (Google sign-in needs its credentials), `development` or
 * `test` in either variable skips it, and any other value (`local`, `staging`, unset) alone keeps the previous rule,
 * which is production, so a missing credential fails the boot (E5 #343).
 */
const isExplicitNonProduction = () => {
  if (globalThis.__PROD__ === false) return true;
  // A production build wins over the test runner's NODE_ENV=test
  if (globalThis.__PROD__ === true) return false;

  const names = environmentNames();
  if (names.includes("production")) return false;
  return names.some((name) => ["development", "test"].includes(name));
};

/** Whether passport-google-oidc can build its strategy: it throws when the clientID is empty. */
export const googleConfigured = () =>
  Boolean(Env.get('AUTH_GOOGLE_CLIENT_ID', '') && Env.get('AUTH_GOOGLE_CLIENT_SECRET', ''));

/** A production boot must not silently run without Google sign-in (E5 #343). */
export const requireGoogleInProduction = () => {
  if (!isExplicitNonProduction() && !googleConfigured()) {
    throw new Error("examples/basic: AUTH_GOOGLE_CLIENT_ID and AUTH_GOOGLE_CLIENT_SECRET are required in production: Google sign-in cannot work without them.");
  }
};

/**
 * `AUTH_GOOGLE_CALLBACK_URL`: absolute, https (http on a loopback host only), naming the callback route, and written
 * exactly as a parsed URL prints it: Google gets the value as it is.
 */
export const googleCallbackUrl = (): string => {
  const value = Env.get('AUTH_GOOGLE_CALLBACK_URL', '') ?? '';
  const url = URL.canParse(value) ? new URL(value) : null;
  const secure = url?.protocol === "https:" || (url?.protocol === "http:" && LOOPBACK_HOSTS.includes(url.hostname));
  // `?` and `#` are read from the value: URL reports an empty query or fragment as none
  if (!url || url.href !== value || !secure || url.username || url.password || /[?#]/.test(value) || url.pathname !== CALLBACK_PATH) {
    throw new Error(
      `examples/basic: AUTH_GOOGLE_CALLBACK_URL must be an absolute https URL (http for localhost, 127.0.0.1 or [::1] only) `
      + `with the path ${CALLBACK_PATH} and no credentials, query or fragment, written in normalized form (lower-case host, no default port).`,
    );
  }
  return value;
};
