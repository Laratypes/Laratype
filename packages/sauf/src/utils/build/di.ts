/**
 * The DI step of `sauf build` (B2 #126): the sources the DI transform changes are compiled again by TypeScript, with the
 * options of the build tsconfig, over what `tsc` wrote for them. It is the transform and the file rule of `laratype:di`,
 * so `sauf dev` and the build record the same metadata, and the full type information keeps `design:type` as `tsc`
 * emits it. Replaced by the bundle step of B4 (#128).
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type * as TS from "typescript";
import { isAppFile, normalize } from "../../di/files";
import { DI_RUNTIME_ID } from "../../di/plugin";
import { transformDi } from "../../di/transform";

/** One output file of the DI step. Nothing is written until every file compiled. */
export interface DiOutput {
  readonly path: string;
  readonly code: string;
}

export interface DiCompileInput {
  readonly projectDir: string;
  /** The parsed build tsconfig. */
  readonly parsed: TS.ParsedCommandLine;
  /** The folder tsc mirrors under `outDir`. */
  readonly rootDir: string;
}

const isDeclarationOutput = (file: string) => /\.d\.[cm]?ts(\.map)?$/.test(file);
const isScriptOutput = (file: string) => /\.[cm]?jsx?$/.test(file);

/** Whether `id` is installed where Node looks for it from the files of `projectDir`. */
const isInstalled = (projectDir: string, id: string) => {
  for (let dir = resolve(projectDir); ; dir = dirname(dir)) {
    if (existsSync(join(dir, "node_modules", id, "package.json"))) return true;
    if (dirname(dir) === dir) return false;
  }
};

export function compileDiOutputs(ts: typeof TS, { projectDir, parsed, rootDir }: DiCompileInput): DiOutput[] {
  const root = normalize(resolve(projectDir));
  const ignoreCase = !ts.sys.useCaseSensitiveFileNames;
  // tsc type-checked the sources already: an error in this second program must not skip the emit
  const options: TS.CompilerOptions = { ...parsed.options, rootDir, noEmit: false, noEmitOnError: false };
  const host = ts.createCompilerHost(options);
  const transformed = new Set<string>();
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, languageVersion, onError, shouldCreate) => {
    const source = isAppFile(root, fileName, ignoreCase) ? host.readFile(fileName) : undefined;
    const result = source === undefined ? null : transformDi(source, fileName, { helperId: DI_RUNTIME_ID });
    if (!result) return getSourceFile(fileName, languageVersion, onError, shouldCreate);
    transformed.add(fileName);
    return ts.createSourceFile(fileName, result.code, languageVersion, true);
  };
  const program = ts.createProgram({ rootNames: parsed.fileNames, options, projectReferences: parsed.projectReferences, host });
  const files = program.getSourceFiles().filter((file) =>
    transformed.has(file.fileName) && !program.isSourceFileFromExternalLibrary(file));
  if (files.length && !isInstalled(projectDir, DI_RUNTIME_ID)) {
    const names = files.map((file) => normalize(file.fileName).slice(root.length + 1)).join(", ");
    throw new Error(
      `sauf build: ${names}: constructor dependencies are recorded with ${DI_RUNTIME_ID}, which is not installed for this app: run \`npm install ${DI_RUNTIME_ID}\` (or \`bun add ${DI_RUNTIME_ID}\`)`,
    );
  }

  const outputs: DiOutput[] = [];
  const missing: string[] = [];
  for (const file of files) {
    program.emit(file, (path, text, writeByteOrderMark) => {
      // tsc wrote the declarations from the same sources: they stay
      if (isDeclarationOutput(path) && existsSync(path)) return;
      if (isScriptOutput(path) && !existsSync(path)) missing.push(normalize(file.fileName).slice(root.length + 1));
      outputs.push({ path, code: writeByteOrderMark ? `\uFEFF${text}` : text });
    });
  }
  if (missing.length) {
    throw new Error(`sauf build: tsc emitted no file for ${missing.join(", ")}: run tsc -b tsconfig.build.json first`);
  }
  return outputs;
}

export function writeDiOutputs(outputs: readonly DiOutput[]): void {
  for (const { path, code } of outputs) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, code);
  }
}
