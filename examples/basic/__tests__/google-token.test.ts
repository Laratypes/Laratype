import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { PASSPORT } from "@laratype/auth";
import type { DataSource } from "@laratype/database";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import GoogleAccount from "../app/models/GoogleAccount";
import User from "../app/models/User";
import { bootExample, type BootedExample } from "./support/boot";
import { useSqlite } from "./support/googleDb";

// The token exchange over a real socket: a local HTTP server on port 0 stands in for Google's token endpoint, and the
// strategy's own OAuth client talks to it.

let example: BootedExample;
let db: DataSource;
let server: Server;
/** How the next token request is answered. */
let answer: (response: ServerResponse) => void;
let received: () => void;
/** Token requests that reached the endpoint in this test. */
let requests = 0;
const uncaught: unknown[] = [];
const record = (error: unknown) => void uncaught.push(error);

beforeAll(async () => {
  process.on("uncaughtException", record);
  process.on("unhandledRejection", record);
  vi.stubGlobal("__PROD__", false);
  vi.stubEnv("AUTH_GOOGLE_CLIENT_ID", "stub-client-id");
  vi.stubEnv("AUTH_GOOGLE_CLIENT_SECRET", "stub-client-secret");
  vi.stubEnv("AUTH_GOOGLE_CALLBACK_URL", "https://app.example.test/api/google/callback");
  example = await bootExample();
  db = await useSqlite(example.container);
  server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      requests++;
      received();
      // One connection per request: a kept-alive socket closed between two tests would fail the next one unsent
      response.shouldKeepAlive = false;
      answer(response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const passport = example.container.make(PASSPORT) as unknown as {
    _strategy(name: string): { _oauth2: { _accessTokenUrl: string } };
  };
  passport._strategy("google")._oauth2._accessTokenUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/token`;
});

beforeEach(async () => {
  await db.synchronize(true);
  uncaught.length = 0;
  requests = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await example.stop();
  await db.destroy();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  process.off("uncaughtException", record);
  process.off("unhandledRejection", record);
});

/** Starts a login and calls the callback with its state and cookie. */
const signIn = async () => {
  const login = await example.app.request("/api/google/login");
  const location = new URL(login.headers.get("location")!);
  const cookie = login.headers.getSetCookie()[0]!.split(";")[0]!;
  return {
    nonce: location.searchParams.get("nonce")!,
    callback: () => example.app.request(
      `/api/google/callback?code=code-1&state=${location.searchParams.get("state")}`,
      { headers: { cookie } },
    ),
  };
};

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

const reply = (body: string, status = 200) => (response: ServerResponse) => {
  response.writeHead(status, { "content-type": "application/json" }).end(body);
};

const idToken = (nonce: string) => {
  const now = Math.floor(Date.now() / 1000);
  return `${encode({ alg: "RS256" })}.${encode({
    iss: "https://accounts.google.com",
    aud: "stub-client-id",
    sub: "subject-1",
    exp: now + 300,
    iat: now,
    email: "person@example.com",
    email_verified: true,
    nonce,
  })}.signature`;
};

const expectServerError = async (response: Response) => {
  expect(response.status).toBe(500);
  expect(await response.text()).toBe('{"message":"Server Error"}');
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await db.getRepository(User).count()).toBe(0);
  expect(await db.getRepository(GoogleAccount).count()).toBe(0);
  expect(requests).toBe(1);
  expect(uncaught).toEqual([]);
};

describe("the token exchange", () => {
  beforeEach(() => {
    received = () => {};
  });

  it("signs in with an answer of the local endpoint", async () => {
    const login = await signIn();
    answer = reply(JSON.stringify({ access_token: "access", id_token: idToken(login.nonce) }));

    expect((await login.callback()).status).toBe(200);
    expect(uncaught).toEqual([]);
  });

  it.each([
    ["a body of null", "null"],
    ["an empty body", ""],
    ["a body that is an array", "[]"],
    ["a numeric id_token", '{"id_token":5,"access_token":"provider-secret-text"}'],
    ["an object id_token", '{"id_token":{"split":"provider-secret-text"}}'],
    ["an array id_token", '{"id_token":["provider-secret-text"]}'],
    ["an ID token without a payload", '{"id_token":"provider-secret-text"}'],
    ["an ID token whose payload is null", `{"id_token":"header.${encode(null)}.signature"}`],
    ["an ID token whose payload is a number", `{"id_token":"header.${encode(5)}.signature"}`],
    ["an ID token whose payload is not JSON", '{"id_token":"header.provider-secret-text.signature"}'],
  ])("answers the generic 500 for %s", async (_name, body) => {
    const login = await signIn();
    answer = reply(body);

    await expectServerError(await login.callback());
  });

  it("answers the generic 500 for a refused code", async () => {
    const login = await signIn();
    answer = reply('{"error":"invalid_grant","error_description":"provider-secret-text"}', 400);

    await expectServerError(await login.callback());
  });

  it.each([
    ["no answer at all", () => {}],
    ["a body that never ends", (response: ServerResponse) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.write('{"access_token":"provider-secret-text",');
    }],
  ])("gives up after 10 seconds on %s", async (_name, stall) => {
    const login = await signIn();
    const arrived = new Promise<void>((resolve) => { received = resolve; });
    answer = stall;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let settled = false;
    const pending = Promise.resolve(login.callback()).finally(() => { settled = true; });
    await arrived;

    await vi.advanceTimersByTimeAsync(9_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    await expectServerError(await pending);
  });
});
