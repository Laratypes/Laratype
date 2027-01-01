import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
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
import { Log } from "@laratype/log";
import { ServiceProvider } from "@laratype/support";

export default class FakeDatabaseServiceProvider extends ServiceProvider {
  public boot(): void {
    const scenario = process.env.SCENARIO!;
    if (scenario.startsWith("log-first")) Log.error(new Error("connect ECONNREFUSED 127.0.0.1:3306"));
    if (scenario === "log-first-stray") setTimeout(() => { Promise.reject(new Error("STRAY connection lost")); }, 10);
  }

  public async down(): Promise<void> {
    if (process.env.SCENARIO !== "failure-after") return;
    Log.error(new Error("connect ECONNREFUSED 127.0.0.1:3306"));
    Promise.reject(new Error("SECOND connection lost"));
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}
`,
  'app/providers/FailingServiceProvider.ts': `
import { ServiceProvider } from "@laratype/support";

export default class FailingServiceProvider extends ServiceProvider {
  public boot(): void | Promise<void> {
    const scenario = process.env.SCENARIO!;
    if (scenario === "none") return;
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

  describe.each([
    ['the server', 'index.js', []],
    ['the CLI', 'cli.js', ['late']],
  ])('%s', (_, entry, args) => {
    it.each([
      ['a provider that throws after the other connection failed', 'log-first'],
      ['a provider whose boot() promise rejects', 'log-first-rejected'],
      ['a provider that throws before the other connection fails', 'failure-after'],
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
