import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeRoot, remove, runSaufBuild, runTsc, write, writeProject } from './support/buildProject';

/**
 * #516 (D15): a failed boot of the built app prints the first boot error, also when a second failure follows, and
 * exits non-zero. Runs the real `dist/index.js` and `dist/cli.js`, so it needs `bun run build` first.
 * `SCENARIO` picks what the two providers do; the database failure is faked: `Log.error()`, which is what
 * `DatabaseServiceProvider` does on a refused connection, and which installs the log channel's exception handler.
 */
const providers = {
  'app/providers/FakeDatabaseServiceProvider.ts': `
import { appendFileSync } from "node:fs";
import { Log } from "@laratype/log";
import { ServiceProvider } from "@laratype/support";

export default class FakeDatabaseServiceProvider extends ServiceProvider {
  public boot(): void {
    const scenario = process.env.SCENARIO!;
    if (scenario.startsWith("log-first")) Log.error(new Error("connect ECONNREFUSED 127.0.0.1:3306"));
    if (scenario === "log-first-stray") setTimeout(() => { Promise.reject(new Error("STRAY connection lost")); }, 10);
  }

  public async down(): Promise<void> {
    appendFileSync("down.log", process.env.SCENARIO + "\\n");
    if (process.env.SCENARIO !== "failure-after") return;
    Log.error(new Error("connect ECONNREFUSED 127.0.0.1:3306"));
    Promise.reject(new Error("SECOND connection lost"));
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}
`,
  'app/providers/FailingServiceProvider.ts': `
import { bootProviders, ServiceProvider } from "@laratype/support";

class NestedFailingProvider extends ServiceProvider {
  public boot(): void {
    throw new Error("NESTED optional part");
  }
}

export default class FailingServiceProvider extends ServiceProvider {
  public boot(): void | Promise<void> {
    const scenario = process.env.SCENARIO!;
    if (scenario === "none") return;
    if (scenario.startsWith("silent-write")) {
      // Replaced writes that drop the callback: a flush that only waits for it never resolves
      for (const stream of [process.stdout, process.stderr]) {
        const write = stream.write.bind(stream);
        stream.write = ((chunk: string) => write(chunk)) as typeof stream.write;
      }
      if (scenario === "silent-write-open-handle") setInterval(() => {}, 1_000);
      throw new Error("BOOT missing setting FOO");
    }
    if (scenario === "caught-nested") {
      return bootProviders((this as any).app, [NestedFailingProvider]).catch(() => {}).then(() => {
        throw new Error("BOOT missing setting FOO");
      });
    }
    if (scenario === "closed-stderr") {
      // A listener that does not end the process; the wait lets the parent close the pipe first
      process.on("uncaughtException", () => {});
      // A write to the closed pipe, as any library's startup line is, then a boot that fails a little later
      setTimeout(() => process.stderr.write("starting\\n"), 500);
      return new Promise((_, reject) => setTimeout(() => reject(new Error("BOOT missing setting FOO")), 1_500));
    }
    if (scenario.startsWith("unprintable")) {
      const error = new Error("BOOT unprintable");
      Object.assign(error, { [Symbol.for("nodejs.util.inspect.custom")]: () => { throw new Error("inspect"); } });
      if (scenario === "unprintable-message") {
        Object.defineProperty(error, "message", { get: () => { throw new Error("message"); } });
      }
      throw error;
    }
    if (scenario === "log-first-rejected") return Promise.reject(new Error("BOOT missing setting FOO"));
    if (scenario === "log-first-stray") return new Promise((resolve) => setTimeout(resolve, 500));
    throw new Error("BOOT missing setting FOO");
  }
}
`,
};

const files = {
  ...providers,
  'app/config/providers.ts': `
import FakeDatabaseServiceProvider from "../providers/FakeDatabaseServiceProvider.js";
import FailingServiceProvider from "../providers/FailingServiceProvider.js";

export default [FakeDatabaseServiceProvider, FailingServiceProvider];
`,
  'app/config/config.ts': `
export default { env: "test", logging: { default: "single", channels: {} } };
`,
  'app/config/auth.ts': `
export default { default: { guard: "web" }, guards: {} };
`,
  'app/console/commands/Late.ts': `
import { Log } from "@laratype/log";
import { Command } from "@laratype/console";

export default class Late extends Command {
  static readonly signature = "late";

  public async handle() {
    Log.error("before the late error");
    setTimeout(() => { throw new Error("LATE after the boot"); }, 10);
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}
`,
};

const occurrences = (text: string, part: string) => text.split(part).length - 1;

describe('the boot error of a built app (#516)', () => {
  let dir: string;

  beforeAll(async () => {
    dir = makeRoot('boot-error');
    writeProject(dir, files, { types: ['node'] });
    write(dir, '.env', '');
    runTsc(dir);
    await runSaufBuild(dir);
  }, 60_000);

  afterAll(() => {
    if (dir) remove(dir);
  });

  const run = (scenario: string, entry: string, ...args: string[]) => {
    const result = spawnSync(process.execPath, [join('dist', entry), ...args], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, SCENARIO: scenario, NODE_ENV: 'production' },
    });
    return { status: result.status, output: result.stdout + result.stderr, stderr: result.stderr };
  };

  /** Runs an entry with the read end of its stderr closed at once: every later write to it fails. */
  const runWithoutStderr = (scenario: string, entry: string, ...args: string[]) =>
    new Promise<number | null>((resolve) => {
      const child = spawn(process.execPath, [join('dist', entry), ...args], {
        cwd: dir,
        stdio: ['ignore', 'ignore', 'pipe'],
        env: { ...process.env, SCENARIO: scenario, NODE_ENV: 'production' },
      });
      child.stderr!.destroy();
      const timer = setTimeout(() => child.kill(), 10_000);
      child.on('exit', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });

  describe.each([
    ['the server', 'index.js', []],
    ['the CLI', 'cli.js', ['late']],
  ])('%s', (_, entry, args) => {
    it('exits 1 when stderr is closed and an uncaughtException listener keeps the process', async () => {
      expect(await runWithoutStderr('closed-stderr', entry, ...args)).toBe(1);
    }, 20_000);

    it.each([
      ['with nothing else open', 'silent-write'],
      ['with an open handle', 'silent-write-open-handle'],
    ])('exits 1 when a write never calls back, %s', (_, scenario) => {
      const { status, stderr } = run(scenario, entry, ...args);
      expect(occurrences(stderr, 'Error: BOOT missing setting FOO')).toBe(1);
      expect(status).toBe(1);
    }, 40_000);

    it.each([
      ['its name and message when inspecting it throws', 'unprintable', 'Error: BOOT unprintable'],
      ['a fixed line when reading it throws too', 'unprintable-message', 'the boot failed with an error that cannot be printed'],
    ])('still rolls the providers back and exits 1, printing %s', (_, scenario, line) => {
      rmSync(join(dir, 'down.log'), { force: true });
      const { status, stderr } = run(scenario, entry, ...args);
      expect(occurrences(stderr, line)).toBe(1);
      expect(readFileSync(join(dir, 'down.log'), 'utf8')).toContain(scenario);
      expect(status).toBe(1);
    });

    it.each([
      ['a provider that throws after the other connection failed', 'log-first'],
      ['a provider whose boot() promise rejects', 'log-first-rejected'],
      ['a provider that throws before the other connection fails', 'failure-after'],
      ['a provider that throws after it caught a nested boot failure', 'caught-nested'],
    ])('prints the error once, with its stack, and exits 1: %s', (_, scenario) => {
      const { status, output, stderr } = run(scenario, entry, ...args);
      expect(occurrences(output, 'Error: BOOT missing setting FOO')).toBe(1);
      expect(stderr).toMatch(/BOOT missing setting FOO[^\n]*\n\s+at .*FailingServiceProvider/);
      expect(status).toBe(1);
    });

    it('prints a failure nothing caught during the boot: it is the first one', () => {
      const { status, output } = run('log-first-stray', entry, ...args);
      expect(occurrences(output, 'Error: STRAY connection lost')).toBe(1);
      expect(status).toBe(1);
    });
  });

  it('leaves an error after the boot to the log channel', () => {
    const { status, output } = run('none', 'cli.js', 'late');
    // The handler ran (its log line is in the file), and the later error went to the channel only
    expect(readFileSync(join(dir, 'storage/logs/laratype.log'), 'utf8')).toContain('before the late error');
    expect(output).not.toContain('LATE after the boot');
    expect(status).toBe(1);
  });
});
