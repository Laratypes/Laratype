import { PASSPORT } from "@laratype/auth";
import { afterEach, describe, expect, it, vi } from "vitest";
import Serve from "../../../packages/laratype/src/serve";
import { bootExample, type BootedExample } from "./support/boot";

// E5 #343: passport-google-oidc throws when its clientID is empty, so the example's Google strategy is not registered
// without credentials outside production (the boot and the real-socket tests exercise that), and the boot still fails
// loudly in production. Skipping the strategy never skips the auth check: the protected route still answers 401 and the
// Google routes refuse.

const missingCredentials = "AUTH_GOOGLE_CLIENT_ID and AUTH_GOOGLE_CLIENT_SECRET are required in production";

const CALLBACK_URL = "https://app.example.test/api/google/callback";

const googleStrategy = () =>
  (Serve.getContainer().make(PASSPORT) as unknown as { _strategy(name: string): unknown })._strategy("google");

const stubGoogleCredentials = (clientID: string, clientSecret: string, callbackUrl = CALLBACK_URL) => {
  vi.stubEnv("AUTH_GOOGLE_CALLBACK_URL", callbackUrl);
  vi.stubEnv("AUTH_GOOGLE_CLIENT_ID", clientID);
  vi.stubEnv("AUTH_GOOGLE_CLIENT_SECRET", clientSecret);
};

describe("the Google strategy", () => {
  let example: BootedExample | undefined;

  afterEach(async () => {
    await example?.stop();
    example = undefined;
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("does not register the strategy when the credentials are missing in development", async () => {
    vi.stubGlobal("__PROD__", false);
    stubGoogleCredentials("", "");

    example = await bootExample();

    expect(googleStrategy()).toBeFalsy();
  });

  it("registers the strategy when both credentials are present", async () => {
    vi.stubGlobal("__PROD__", false);
    stubGoogleCredentials("test-client-id", "test-client-secret");

    example = await bootExample();

    expect(googleStrategy()).toBeTruthy();
  });

  it("still refuses a protected route and a Google route without the credentials", async () => {
    vi.stubGlobal("__PROD__", false);
    stubGoogleCredentials("", "");

    example = await bootExample();

    // The auth check itself is never weakened: no token, no access
    expect((await example.app.request("/api/me")).status).toBe(401);
    for (const path of ["/api/google/login", "/api/google/callback?code=x&state=y"]) {
      const response = await example.app.request(path);
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({
        code: "GOOGLE_NOT_CONFIGURED",
        message: "Google sign-in is not configured.",
      });
      expect(response.headers.get("location")).toBeNull();
    }
  });

  it("fails the boot in production when the credentials are missing", async () => {
    vi.stubGlobal("__PROD__", true);
    stubGoogleCredentials("", "");

    await expect(bootExample()).rejects.toThrow(missingCredentials);
  });

  it("fails the boot in production when only one credential is missing", async () => {
    vi.stubGlobal("__PROD__", true);
    stubGoogleCredentials("test-client-id", "");

    await expect(bootExample()).rejects.toThrow(missingCredentials);
  });

  it("fails the boot when APP_ENV names production, even with NODE_ENV=test", async () => {
    vi.stubGlobal("__PROD__", undefined);
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("APP_ENV", "production");
    stubGoogleCredentials("", "");

    await expect(bootExample()).rejects.toThrow(missingCredentials);
  });

  it("skips the strategy when NODE_ENV=test and APP_ENV is local", async () => {
    vi.stubGlobal("__PROD__", undefined);
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("APP_ENV", "local");
    stubGoogleCredentials("", "");

    example = await bootExample();

    // A value that is neither production nor development/test keeps its own rule: it does not override NODE_ENV=test
    expect(googleStrategy()).toBeFalsy();
  });

  it("builds the strategy when APP_ENV is production even with NODE_ENV=test", async () => {
    vi.stubGlobal("__PROD__", undefined);
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("APP_ENV", "production");
    stubGoogleCredentials("test-client-id", "test-client-secret");

    example = await bootExample();

    // Production in either variable wins over development/test in the other
    expect(googleStrategy()).toBeTruthy();
  });

  it("builds the strategy when NODE_ENV is production even with APP_ENV=test", async () => {
    vi.stubGlobal("__PROD__", undefined);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("APP_ENV", "test");
    stubGoogleCredentials("test-client-id", "test-client-secret");

    example = await bootExample();

    expect(googleStrategy()).toBeTruthy();
  });

  it("treats an environment with no NODE_ENV or APP_ENV as production", async () => {
    vi.stubGlobal("__PROD__", undefined);
    vi.stubEnv("NODE_ENV", "");
    vi.stubEnv("APP_ENV", "");
    stubGoogleCredentials("", "");

    await expect(bootExample()).rejects.toThrow(missingCredentials);
  });

  it.each([
    ["missing", ""],
    ["relative", "/api/google/callback"],
    ["http outside localhost", "http://app.example.test/api/google/callback"],
    ["http on a localhost look-alike", "http://localhost.example.test/api/google/callback"],
    ["not http", "ftp://localhost/api/google/callback"],
    ["carrying credentials", "https://user:secret@app.example.test/api/google/callback"],
    ["carrying a query", "https://app.example.test/api/google/callback?next=1"],
    ["carrying an empty query", "https://app.example.test/api/google/callback?"],
    ["carrying a fragment", "https://app.example.test/api/google/callback#x"],
    ["naming another route", "https://app.example.test/api/passport/google/callback"],
    ["written without //", "https:app.example.test/api/google/callback"],
    ["led by a space", " https://app.example.test/api/google/callback"],
    ["followed by a space", "https://app.example.test/api/google/callback "],
  ])("fails the boot when the callback URL is %s", async (_name, callbackUrl) => {
    vi.stubGlobal("__PROD__", false);
    stubGoogleCredentials("test-client-id", "test-client-secret", callbackUrl);

    await expect(bootExample()).rejects.toThrow("AUTH_GOOGLE_CALLBACK_URL");
  });

  it("names the normalized form when the callback URL carries the default port", async () => {
    vi.stubGlobal("__PROD__", false);
    stubGoogleCredentials("test-client-id", "test-client-secret", "https://app.example.test:443/api/google/callback");

    await expect(bootExample()).rejects.toThrow("written in normalized form (lower-case host, no default port)");
  });

  it.each(["http://localhost:3000", "http://127.0.0.1:3000", "http://[::1]:3000", "https://app.example.test"])(
    "accepts a callback URL on %s",
    async (origin) => {
      vi.stubGlobal("__PROD__", false);
      stubGoogleCredentials("test-client-id", "test-client-secret", `${origin}/api/google/callback`);

      example = await bootExample();

      // The path is the mounted callback route: without code and state it refuses rather than 404
      expect((await example.app.request("/api/google/callback")).status).toBe(401);
    },
  );
});
