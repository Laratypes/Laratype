const flush = (stream: NodeJS.WriteStream): Promise<void> =>
  new Promise((resolve) => {
    stream.write("", () => resolve());
  });

/**
 * Runs the boot of a built app (`dist/index.js`, `dist/cli.js`): a failed boot prints its first error and exits 1
 * (docs/v1/di.md › ServiceProvider v2 and kernel boot). Without `__APP_PROD__` (`sauf dev`) it only calls `boot`.
 */
export const runBoot = async <T>(boot: () => Promise<T>): Promise<T> => {
  if (!globalThis.__APP_PROD__) return boot();

  const printed = new Set<unknown>();
  const print = (error: unknown) => {
    if (printed.has(error)) return;
    printed.add(error);
    console.error(error);
  };
  // An error nothing caught goes to the `uncaughtException` listeners, and the log channel's one exits without
  // printing it. With no listener Node prints it itself.
  const uncaught = (error: unknown) => {
    if (process.listenerCount("uncaughtException") > 0) print(error);
  };

  // `bootProviders()` calls it before the `down()` rollback: a failure there must not come first
  globalThis.__laratype_report_boot_error = print;
  process.on("uncaughtExceptionMonitor", uncaught);
  try {
    return await boot();
  } catch (error) {
    print(error);
    await Promise.all([flush(process.stdout), flush(process.stderr)]);
    process.exit(1);
  } finally {
    globalThis.__laratype_report_boot_error = undefined;
    process.off("uncaughtExceptionMonitor", uncaught);
  }
};
