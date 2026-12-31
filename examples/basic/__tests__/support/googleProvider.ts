import { PASSPORT } from "@laratype/auth";
import type { Container } from "@laratype/core";

/** The claims of one ID token; a test overrides any of them, or drops one with `undefined`. */
export type IdClaims = Record<string, unknown>;

interface TokenClient {
  _request(
    method: string,
    url: string,
    headers: Record<string, string>,
    body: string,
    accessToken: string | null,
    done: (error: unknown, data?: string) => void,
  ): void;
}

export const TOKEN_URL = "https://www.googleapis.com/oauth2/v4/token";

/**
 * Google's token endpoint, in process: it replaces only the HTTP request of the registered strategy's OAuth client, so
 * the library's own parsing and ID token checks run.
 */
export const fakeTokenEndpoint = (app: Container) => {
  const passport = app.make(PASSPORT) as unknown as { _strategy(name: string): { _oauth2: TokenClient } };
  const calls: string[] = [];
  const claimsByCode = new Map<string, IdClaims>();
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

  passport._strategy("google")._oauth2._request = (_method, url, _headers, body, _accessToken, done) => {
    calls.push(url);
    const claims = claimsByCode.get(new URLSearchParams(body).get("code") ?? "");
    if (!claims) {
      done({ statusCode: 400, data: JSON.stringify({ error: "invalid_grant", error_description: "provider-secret-text" }) });
      return;
    }
    const idToken = `${encode({ alg: "RS256" })}.${encode(claims)}.signature`;
    setImmediate(() => done(null, JSON.stringify({ access_token: "access", id_token: idToken })));
  };

  return { calls, claimsByCode };
};
