import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { rmSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * B2 #126: the production build of this example (its `build` script) serves a controller with constructor
 * dependencies, as `sauf dev` does. Needs `bun run build` at the repo root first. No MySQL: the database provider logs its
 * connection error and the boot finishes.
 */
const exampleDir = fileURLToPath(new URL("..", import.meta.url));
const saufBin = fileURLToPath(new URL("../../../packages/sauf/dist/index.esm.js", import.meta.url));
const tscBin = join(dirname(createRequire(import.meta.url).resolve("typescript/package.json")), "bin/tsc");

const run = (args: string[]) => {
  const result = spawnSync(process.execPath, args, { cwd: exampleDir, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`${args.join(" ")} failed:\n${result.stdout}${result.stderr}`);
};

const freePort = () => new Promise<number>((resolve, reject) => {
  const server = createServer();
  server.once("error", reject);
  server.listen(0, () => {
    const { port } = server.address() as { port: number };
    server.close(() => resolve(port));
  });
});

// app/config/auth.ts refuses to start in production without the Google ones; nothing here talks to Google
const productionEnv = {
  ...process.env, APP_KEY: "examples-basic-test-key",
  AUTH_GOOGLE_CLIENT_ID: "test-client-id", AUTH_GOOGLE_CLIENT_SECRET: "test-client-secret",
};

/** The built CLI (`dist/cli.js`) with its output. */
const cli = (...args: string[]) =>
  spawnSync(process.execPath, ["dist/cli.js", ...args], { cwd: exampleDir, env: productionEnv, encoding: "utf8", timeout: 60_000 });

describe("the production build", () => {
  let child: ChildProcess | undefined;
  let exited: Promise<void>;
  let output = "";
  let base = "";

  beforeAll(async () => {
    // A clean build: tsc -b would keep the outputs of an earlier one that it considers up to date
    for (const output of ["dist", "tsconfig.build.tsbuildinfo"]) rmSync(join(exampleDir, output), { recursive: true, force: true });
    run([saufBin, "types:generate"]);
    run([tscBin, "-b", "tsconfig.build.json"]);
    run([saufBin, "build"]);

    const port = await freePort();
    base = `http://localhost:${port}`;
    child = spawn(process.execPath, ["--import", new URL("./support/listenPort.mjs", import.meta.url).href, "dist/index.js"], {
      cwd: exampleDir,
      env: { ...productionEnv, LISTEN_PORT: String(port) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let done = false;
    exited = new Promise((resolve) => child!.once("exit", () => { done = true; resolve(); }));
    child.stdout!.on("data", (chunk) => (output += chunk));
    child.stderr!.on("data", (chunk) => (output += chunk));
    const deadline = Date.now() + 60_000;
    while (!done && Date.now() < deadline) {
      if (await fetch(`${base}/api/greeting`).then(() => true, () => false)) return;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error(`the built app did not start:\n${output}`);
  }, 180_000);

  afterAll(async () => {
    child?.kill();
    await exited;
  });

  it("answers 200 on /api/greeting, from a controller with constructor dependencies", async () => {
    const response = await fetch(`${base}/api/greeting`);
    expect(await response.json(), output).toEqual({ message: "Hello Laratype, from GreetingService" });
    expect(response.status).toBe(200);
  });

  it("writes a CLI that Node can parse", () => {
    const check = spawnSync(process.execPath, ["--check", "dist/cli.js"], { cwd: exampleDir, encoding: "utf8" });
    expect(check.stderr).toBe("");
    expect(check.status).toBe(0);
  });

  it("lists the routes with the built CLI", () => {
    const result = cli("route:list");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("/api/greeting");
  });

  it("runs a command with a constructor dependency with the built CLI", () => {
    const result = cli("send:mail", "alice");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Hello alice, from GreetingService");
  });
});
