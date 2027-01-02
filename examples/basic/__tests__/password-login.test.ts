import { AuthManager } from "@laratype/auth";
import type { DataSource } from "@laratype/database";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Admin from "../app/models/Admin";
import User from "../app/models/User";
import { bootExample, type BootedExample } from "./support/boot";
import { useSqlite } from "./support/googleDb";

// The password logins with the guards of app/config/auth.ts as they are, over a real SQL store (node:sqlite).

let example: BootedExample;
let db: DataSource;

const INVALID = { code: "INVALID_CREDENTIALS", message: "Invalid credentials" };

beforeAll(async () => {
  example = await bootExample();
  db = await useSqlite(example.container);
  const names = { firstName: "Ada", lastName: "Lovelace", age: 36 };
  await User.save({ email: "user@example.com", password: "user-secret", isActive: true, ...names });
  await Admin.save({ email: "admin@example.com", password: "admin-secret", ...names });
});

afterAll(async () => {
  await example.stop();
  await db.destroy();
});

const login = (path: string, body: unknown) => example.app.request(path, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

const token = async (path: string, email: string, password: string) =>
  ((await (await login(path, { email, password })).json()) as { token: string }).token;

const status = async (path: string, bearer: string) =>
  (await example.app.request(path, { headers: { authorization: `Bearer ${bearer}` } })).status;

const WEB = { guard: "web", path: "/api/login", ok: 200, email: "user@example.com", password: "user-secret" };
const MANUAL = { ...WEB, path: "/api/login/manual", ok: 201 };
const ADMIN = { guard: "admin", path: "/api/admin/login", ok: 200, email: "admin@example.com", password: "admin-secret" };

describe.each([WEB, MANUAL, ADMIN])("POST $path", ({ guard, path, ok, email, password }) => {
  it("signs in with the password", async () => {
    expect((await login(path, { email, password })).status).toBe(ok);
  });

  it.each([
    ["a wrong password", { email, password: "wrong-secret" }],
    ["an unknown user", { email: "nobody@example.com", password }],
  ])("refuses %s", async (_name, body) => {
    const response = await login(path, body);

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(INVALID);
  });

  it.each([
    ["no password", { email }],
    ["an empty password", { email, password: "" }],
    ["a null password", { email, password: null }],
    ["a list of passwords", { email, password: [password] }],
  ])("refuses %s before the guard", async (_name, body) => {
    expect((await login(path, body)).status).toBe(422);
  });

  it("is refused by the guard itself without a password", async () => {
    const tokenGuard = example.container.make(AuthManager).guard(guard);

    for (const fields of [{ email }, { email, password: undefined }, { email, password: null }, { email, password: "" }]) {
      expect(await tokenGuard.attempt(fields)).toBeNull();
    }
  });
});

describe("the two guards stay apart", () => {
  it("refuses each account on the other login", async () => {
    expect((await login("/api/login", { email: ADMIN.email, password: ADMIN.password })).status).toBe(401);
    expect((await login("/api/admin/login", { email: WEB.email, password: WEB.password })).status).toBe(401);
  });

  it("accepts each token on its own routes only", async () => {
    const user = await token("/api/login", WEB.email, WEB.password);
    const admin = await token("/api/admin/login", ADMIN.email, ADMIN.password);

    expect(await status("/api/me", user)).toBe(200);
    expect(await status("/api/admin/me", admin)).toBe(200);
    expect(await status("/api/admin/me", user)).toBe(401);
    expect(await status("/api/me", admin)).toBe(401);
  });
});
