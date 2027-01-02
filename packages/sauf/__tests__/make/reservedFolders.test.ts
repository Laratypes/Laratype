import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// `make:contract` refuses a reserved param folder name before it writes (docs/v1/cli.md › make:* generators). Runs the
// BUILT sauf (packages/sauf/dist), like generators.test.ts: run `bun run build` first.

const saufBin = fileURLToPath(new URL("../../dist/index.esm.js", import.meta.url));
const here = fileURLToPath(new URL(".", import.meta.url));

let project: string;

/** Runs `sauf <args>` in the project; resolves with the exit code and the output, without colors. */
const sauf = (...args: string[]) => new Promise<{ code: number | null; output: string }>((resolve) => {
  const child = spawn(process.execPath, [saufBin, ...args], {
    cwd: project,
    env: { ...process.env, NODE_ENV: "development", NO_COLOR: "1", FORCE_COLOR: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  child.on("close", (code) => resolve({ code, output: output.replace(/\x1b\[[0-9;]*m/g, "") }));
});

const message = (name: string) =>
  `Invalid contract name ${JSON.stringify(name)}: a param must not be named "__proto__", "constructor" or "prototype".`;

const contract = (path: string) => join(project, "app/api", path);

beforeAll(() => {
  if (!existsSync(saufBin)) throw new Error(`${saufBin} not found: run \`bun run build\` before this test.`);
  // Inside the repo, so the project resolves the workspace packages
  project = mkdtempSync(join(here, ".make-"));
  const write = (file: string, content: string) => {
    mkdirSync(dirname(join(project, file)), { recursive: true });
    writeFileSync(join(project, file), content);
  };
  write("package.json", JSON.stringify({ name: "make-reserved-fixture", version: "0.0.0", type: "module" }));
  write("app/config/config.ts", "export default { name: 'fixture' };\n");
  write("app/config/providers.ts", "export default [];\n");
});

afterAll(() => {
  if (project) rmSync(project, { recursive: true, force: true });
});

describe("sauf make:contract param folders", () => {
  it.each(["__proto__", "constructor", "prototype"])("refuses [%s], with either separator, and writes nothing", async (name) => {
    for (const argument of [`users/[${name}]/posts`, `users\\[${name}]\\posts`]) {
      const run = await sauf("make:contract", argument);
      expect(run.code, run.output).not.toBe(0);
      expect(run.output).toContain(message(argument));
    }
    expect(existsSync(contract("users"))).toBe(false);
  }, 120_000);

  it("writes no file of a command when a later name is refused", async () => {
    const run = await sauf("make:contract", "first", "teams/[prototype]/posts");
    expect(run.code, run.output).not.toBe(0);
    expect(run.output).toContain(message("teams/[prototype]/posts"));
    expect(existsSync(contract("first.ts"))).toBe(false);
    expect(existsSync(contract("teams"))).toBe(false);
  }, 120_000);

  it("accepts other param names, and a plain folder with a reserved name", async () => {
    const run = await sauf("make:contract", "a/[Constructor]/x", "a/[id]/x2", "constructor/x");
    expect(run.code, run.output).toBe(0);
    for (const path of ["a/[Constructor]/x.ts", "a/[id]/x2.ts", "constructor/x.ts"]) expect(existsSync(contract(path)), path).toBe(true);
  }, 120_000);
});
