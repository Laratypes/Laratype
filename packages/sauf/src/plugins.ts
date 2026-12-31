/**
 * The plugin chain of `sauf dev` and the example's tests (docs/v1/build.md › Plugin chain). `sauf build` runs its DI
 * step only (`utils/build/di.ts`); SWC and the alias step stay `tsc` and `tsc-alias` until B4 #128. Internal.
 */
import type { Plugin } from "vite";
import { laratypeDi } from "./di/plugin";
import { laratypeManifest } from "./manifest/plugin";
import { laratypeApi } from "./typegen/plugin";
import { RollupPluginSwc } from "./utils/plugin";

export interface LaratypePluginsOptions {
  /** Project directory. Default `process.cwd()`. */
  readonly projectDir?: string;
}

export function laratypePlugins(options: LaratypePluginsOptions = {}): Plugin[] {
  return [
    // `virtual:laratype/app`: the app's providers, configs, routes, commands, models... found at load time
    laratypeManifest(options),
    // Before SWC: the DI transform reads the TypeScript param types SWC erases.
    laratypeDi(),
    // `$api`: the generated contract tree, scanned the first time the app imports it.
    laratypeApi(options),
    RollupPluginSwc({
      sourceMaps: true,
      module: {
        type: 'es6',
      },
      jsc: {
        target: 'es2022',
        transform: {
          legacyDecorator: true,
          decoratorMetadata: true,
        },
      },
    }),
  ];
}
