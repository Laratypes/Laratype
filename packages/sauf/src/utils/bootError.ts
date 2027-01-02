/** How long a failed boot waits for stdout and stderr, both together. */
const FLUSH_LIMIT_MS = 2_000;

/** Resolves when what the stream holds is written, or at once when it can take nothing more. */
const flush = (stream: NodeJS.WriteStream): Promise<void> =>
  new Promise((resolve) => {
    if (stream.destroyed || stream.errored) return resolve();
    stream.once("error", () => resolve());
    stream.write("", () => resolve());
  });

/** Never throws: an error whose own inspect, `stack` or `message` throws must not stop the caller. */
const print = (error: unknown): void => {
  try {
    console.error(error);
    return;
  } catch {}
  try {
    const { name, message } = error as Error;
    console.error(`${name}: ${message}`);
    return;
  } catch {}
  try {
    console.error("[sauf] the boot failed with an error that cannot be printed");
  } catch {}
};

/**
 * Runs the boot of a built app (`dist/index.js`, `dist/cli.js`): a failed boot prints its error and exits 1
 * (docs/v1/di.md › ServiceProvider v2 and kernel boot). Without `__APP_PROD__` (`sauf dev`) it only calls `boot`.
 */
export const runBoot = async <T>(boot: () => Promise<T>): Promise<T> => {
  if (!globalThis.__APP_PROD__) return boot();

  const printed = new Set<unknown>();
  let uncaughtPrinted = false;
  let failed = false;

  // An error nothing caught goes to the `uncaughtException` listeners, and the log channel's one exits without
  // printing it. With no listener Node prints it itself. Only the first: a print to a closed stderr raises the next
  // uncaught error.
  const uncaught = (error: unknown) => {
    if (uncaughtPrinted || failed || process.listenerCount("uncaughtException") === 0) return;
    uncaughtPrinted = true;
    printOnce(error);
  };
  // By error, not by call: a nested `bootProviders()` failure a provider catches is not the boot error
  const printOnce = (error: unknown) => {
    if (printed.has(error)) return;
    printed.add(error);
    print(error);
  };

  // `bootProviders()` calls it before the `down()` rollback: a failure there must not come first
  globalThis.__laratype_report_boot_error = printOnce;
  process.on("uncaughtExceptionMonitor", uncaught);
  try {
    return await boot();
  } catch (error) {
    printOnce(error);
    failed = true;
    // Set first: code that replaced a `write` may never call back, and then nothing keeps the process alive
    process.exitCode = 1;
    // The timer stays ref'd, so the wait ends at `process.exit()` and not with the process
    await Promise.race([
      Promise.all([flush(process.stdout), flush(process.stderr)]),
      new Promise((resolve) => setTimeout(resolve, FLUSH_LIMIT_MS)),
    ]);
    process.exit(1);
  } finally {
    globalThis.__laratype_report_boot_error = undefined;
    process.off("uncaughtExceptionMonitor", uncaught);
  }
};
