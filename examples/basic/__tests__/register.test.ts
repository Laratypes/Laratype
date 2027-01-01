import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import User from "../app/models/User";
import { bootExample, type BootedExample } from "./support/boot";

// H10 #137: POST /api/register mounts RegisterRequest. The lookup and the insert are the DB seam (no MySQL here); the
// route, the contract's schema, the async rule and the 422 are real.

let example: BootedExample;

beforeAll(async () => {
  example = await bootExample();
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await example.stop();
});

const body = { email: "ada@example.com", password: "secret123", name: "Ada", firstName: "Ada", lastName: "Byron", age: 36 };

const register = (payload: unknown = body) =>
  example.requestJson("/api/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });

const taken = {
  code: "VALIDATION_ERROR",
  message: "The given data was invalid.",
  errors: { email: ["This email address cannot be used."] },
};

const row = { ...body, id: 1, isActive: true };

describe("POST /api/register", () => {
  it("signs up a free address", async () => {
    const find = vi.spyOn(User, "findOne").mockResolvedValue(null);
    vi.spyOn(User, "save").mockResolvedValue(row as never);
    const { response } = await register();
    expect(response.status).toBe(200);
    expect(find).toHaveBeenCalledWith({ where: { email: body.email } });
  });

  it("answers 422 for a taken address and inserts nothing", async () => {
    vi.spyOn(User, "findOne").mockResolvedValue(row as never);
    const save = vi.spyOn(User, "save");
    const { response, body: answer } = await register();
    expect(response.status).toBe(422);
    expect(answer).toEqual(taken);
    expect(save).not.toHaveBeenCalled();
  });

  it("answers the same 422 when the unique index refuses the insert", async () => {
    // Two signups passed the rule together: the index is the guarantee
    vi.spyOn(User, "findOne").mockResolvedValue(null);
    vi.spyOn(User, "save").mockRejectedValue(Object.assign(new Error("Duplicate entry"), { code: "ER_DUP_ENTRY" }));
    const { response, body: answer } = await register();
    expect(response.status).toBe(422);
    expect(answer).toEqual(taken);
  });

  it("keeps any other insert failure a 500", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(User, "findOne").mockResolvedValue(null);
    vi.spyOn(User, "save").mockRejectedValue(new Error("connection lost"));
    expect((await register()).response.status).toBe(500);
  });

  it("asks the database nothing for input the schema refuses", async () => {
    const find = vi.spyOn(User, "findOne");
    expect((await register({ ...body, email: "no" })).response.status).toBe(422);
    expect(find).not.toHaveBeenCalled();
  });
});
