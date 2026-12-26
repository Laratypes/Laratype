import type { ConsoleCommand } from "@laratype/console";
import { program } from "commander"
import { resolveModule, type AppManifest, type ManifestEntry, type ManifestKind } from "@laratype/support";
import { resolve } from "node:path";
import { importRootCommands, importRouteConsoleCommands, type EntryLoader } from "../utils";
import { slash } from "../typegen/sync";
import Transpile from "../utils/transplie";
import { RollupPluginSwc } from "../utils/plugin";
import { laratypeDi } from "../di/plugin";
import { laratypeApi } from "../typegen/plugin";
import { MANIFEST_DIRS, ManifestScanError, scanManifest, type ScannedEntry } from "../manifest";
import { MANIFEST_PLUGIN_NAME, laratypeManifest, primeManifest } from "../manifest/plugin";
import { applyAppManifest } from "../manifest/load";
import Command, { assertCommandNameFree } from "../utils/command";
import "../utils/banner"

if(globalThis.__PROD__ === undefined) {
  globalThis.__PROD__ = process.env.NODE_ENV === "production"
}


export class CommandManager {
  protected commands: Array<Command> = [];

  /** The source per command name: the duplicate check names both sources in its error. */
  protected registered = new Map<string, string>();

  public registerCommand(command: ConsoleCommand, transpiler: Transpile, source: string) {
    const commandWrapper = new Command(command, transpiler);
    const name = commandWrapper.getCommander().name();
    assertCommandNameFree(name, this.registered, source);
    this.registered.set(name, source);
    this.commands.push(commandWrapper);
  }

  public async register(transpiler: Transpile, manifest: AppManifest, load?: EntryLoader) {
    const { default: frameworkCommands } = await import("../commands");
    const projectCommands = await importRootCommands(manifest, load);
    const routeCommands = await importRouteConsoleCommands(manifest, load);
    frameworkCommands.forEach(command => this.registerCommand(command, transpiler, "a framework command"));
    projectCommands.forEach(command => this.registerCommand(command, transpiler, "a command file"));
    routeCommands.forEach(command => this.registerCommand(command, transpiler, "app/routes/console.ts"));
  }

  public async boot() {
    globalThis.__sauf_start_time = performance.now();
    const { createLogger } = await import(resolveModule("vite", {
      url: import.meta.url,
    })) as typeof import("vite");
    const logger = createLogger()
    const loggerWarn = logger.warn

    logger.warn = (msg, options) => {
      if (msg.includes('vite:import-analysis') && msg.includes(' /* @vite-ignore */')) return
      loggerWarn(msg, options)
    }

    const manifestPlugin = laratypeManifest();

    const transpiler = new Transpile({
      // appType: 'custom',
      customLogger: logger,
      optimizeDeps: {
        noDiscovery: true,
        // Vite does not work well with optional dependencies,
        // mark them as ignored for now
        exclude: [
          '@swc/core',
        ],
      },
      esbuild: false,
      plugins: [
        // `virtual:laratype/app`: the app's providers, configs, routes, commands, models... found at load time
        manifestPlugin,
        // Before SWC: the DI transform reads the TypeScript param types SWC erases.
        laratypeDi(),
        // `$api`: the generated contract tree, scanned the first time the app imports it.
        laratypeApi(),
        RollupPluginSwc({
          sourceMaps: true,
          module: {
            type: 'es6',
          },
          jsc: {
            target: 'es2022',
            parser: {
              syntax: 'typescript',
              decorators: true,
              tsx: false,
            },
            transform: {
              legacyDecorator: true,
              decoratorMetadata: true,
            },
          },
        })
      ]
    });

    const runner = await transpiler.init();

    await runner.ready();

    globalThis.__sauf_transpiler_instance = runner.ssrLoadModule.bind(runner);

    // One plain scan registers the commands and is handed to the dev server's manifest plugin (no second scan)
    const projectDir = process.cwd();
    const loadEntry = (entry: ScannedEntry) => runner.ssrLoadModule(slash(resolve(projectDir, entry.path)));
    const entries = (list: readonly ScannedEntry[]): ManifestEntry[] =>
      list.map((entry) => ({ ...entry, load: () => loadEntry(entry) }));
    let manifest: AppManifest;
    try {
      const scan = scanManifest(projectDir);
      primeManifest(manifestPlugin, scan);
      const providers = scan.providers;
      const kinds = Object.fromEntries(
        (Object.keys(scan.kinds) as ManifestKind[]).map((kind) => [kind, entries(scan.kinds[kind])]),
      );
      manifest = {
        providers: providers && { ...providers, load: () => loadEntry(providers) },
        ...kinds,
      } as AppManifest;
    } catch (error) {
      if (!(error instanceof ManifestScanError)) throw error;
      primeManifest(manifestPlugin, error);
      manifest = {
        providers: undefined,
        ...Object.fromEntries((Object.keys(MANIFEST_DIRS) as ManifestKind[]).map((kind) => [kind, []])),
        error: `[${MANIFEST_PLUGIN_NAME}] ${error.message}`,
      } as AppManifest;
    }
    // A scan error is printed here and thrown only where the app is needed (appManifest())
    applyAppManifest(manifest);

    // The manifest's own module ids, with Vite's source-mapped stack traces for errors in the app's commands
    await this.register(transpiler, manifest, (entry) =>
      runner.ssrLoadModule(slash(resolve(projectDir, entry.path)), { fixStacktrace: true }),
    );

    for (const instance of this.commands) {
      program.name("sauf")
      program.addCommand(instance.getCommander())
    }
    program.parse()
    
  }
}
