/**
 * The DI step of `sauf build` (B2 #126): the sources the DI transform changes are compiled again by TypeScript, with the
 * options of the build tsconfig, over what `tsc` wrote for them. It is the transform and the file rule of `laratype:di`,
 * so `sauf dev` and the build record the same metadata, and the full type information keeps `design:type` as `tsc`
 * emits it. Replaced by the bundle step of B4 (#128).
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseSync } from "oxc-parser";
import type * as TS from "typescript";
import { isAppFile, normalize } from "../../di/files";
import { DI_RUNTIME_ID } from "../../di/plugin";
import { DI_HELPER, transformDi } from "../../di/transform";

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

/** Throws on a syntax error in the text the transform wrote: TypeScript would emit something else without a word. */
const assertParses = (file: string, code: string) => {
  const [error] = parseSync(file, code, { sourceType: "module" }).errors;
  if (error) throw new Error(`sauf build: ${file}: syntax error after the DI transform: ${error.message}`);
};

/**
 * Whether a name is something at runtime. A type imported without `type` is not (`verbatimModuleSyntax` off): TypeScript
 * drops its import from the output, and so is a `const enum` without an object of its own.
 */
const hasValue = (ts: typeof TS, checker: TS.TypeChecker, options: TS.CompilerOptions, symbol: TS.Symbol) => {
  const seen = new Set<TS.Symbol>();
  let target: TS.Symbol | undefined = symbol;
  while (target && target.flags & ts.SymbolFlags.Alias && !seen.has(target)) {
    // `import type`, `export type { X }`
    if (target.declarations?.some((declaration) => ts.isTypeOnlyImportOrExportDeclaration(declaration))) return false;
    seen.add(target);
    target = checker.getImmediateAliasedSymbol(target);
  }
  if (!target) return true;
  if (target.flags & ts.SymbolFlags.ConstEnum) return !!(options.preserveConstEnums || options.isolatedModules);
  return !!(target.flags & ts.SymbolFlags.Value);
};

/**
 * A slot thunk naming something with no value returns `undefined`, as it does in `sauf dev`: the emitted name would be
 * a `ReferenceError`, or a global of the same name (`Request`, `Event`).
 */
const valuelessThunks = (ts: typeof TS, checker: TS.TypeChecker, options: TS.CompilerOptions): TS.TransformerFactory<TS.SourceFile> =>
  (context) => (sourceFile) => {
    let helper: string | undefined;
    for (const statement of sourceFile.statements) {
      if (!ts.isImportDeclaration(statement) || (statement.moduleSpecifier as TS.StringLiteral).text !== DI_RUNTIME_ID) continue;
      const bindings = statement.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      helper ??= bindings.elements.find((element) => (element.propertyName ?? element.name).text === DI_HELPER)?.name.text;
    }
    if (!helper) return sourceFile;

    const slot = (node: TS.Expression) => {
      if (!ts.isArrowFunction(node) || node.parameters.length) return node;
      // `() => ns.Type` needs nothing: the namespace object stays, and the member reads as `undefined`
      if (!ts.isIdentifier(node.body)) return node;
      // As an alias: looked up as a value, a type has no symbol at all
      const symbol = checker.resolveName(node.body.text, node.body, ts.SymbolFlags.Alias, false);
      if (!symbol || hasValue(ts, checker, options, symbol)) return node;
      return context.factory.updateArrowFunction(node, node.modifiers, node.typeParameters, node.parameters, node.type,
        node.equalsGreaterThanToken, context.factory.createVoidZero());
    };

    const visit = (node: TS.Node): TS.Node => {
      const visited = ts.visitEachChild(node, visit, context);
      if (!ts.isCallExpression(visited) || !ts.isIdentifier(visited.expression) || visited.expression.text !== helper) return visited;
      const [target, slots, ...rest] = visited.arguments;
      if (!slots || !ts.isArrayLiteralExpression(slots)) return visited;
      return context.factory.updateCallExpression(visited, visited.expression, visited.typeArguments,
        [target!, context.factory.updateArrayLiteralExpression(slots, slots.elements.map(slot)), ...rest]);
    };
    return ts.visitNode(sourceFile, visit) as TS.SourceFile;
  };

export function compileDiOutputs(ts: typeof TS, { projectDir, parsed, rootDir }: DiCompileInput): DiOutput[] {
  const root = normalize(resolve(projectDir));
  // `sauf dev` goes by the real path (Vite's module id): a folder linked from outside the project is not app code
  const realRoot = normalize(ts.sys.realpath!(root));
  const ignoreCase = !ts.sys.useCaseSensitiveFileNames;
  // tsc type-checked the sources already: an error in this second program must not skip the emit
  const options: TS.CompilerOptions = { ...parsed.options, rootDir, noEmit: false, noEmitOnError: false };
  const host = ts.createCompilerHost(options);
  const transformed = new Set<string>();
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, languageVersion, onError, shouldCreate) => {
    const source = isAppFile(realRoot, ts.sys.realpath!(fileName), ignoreCase) ? host.readFile(fileName) : undefined;
    const result = source === undefined ? null : transformDi(source, fileName, { helperId: DI_RUNTIME_ID });
    if (!result) return getSourceFile(fileName, languageVersion, onError, shouldCreate);
    assertParses(fileName, result.code);
    transformed.add(fileName);
    return ts.createSourceFile(fileName, result.code, languageVersion, true);
  };
  const program = ts.createProgram({ rootNames: parsed.fileNames, options, projectReferences: parsed.projectReferences, host });
  const files = program.getSourceFiles().filter((file) =>
    transformed.has(file.fileName) && !program.isSourceFileFromExternalLibrary(file));
  if (files.length && !isInstalled(projectDir, DI_RUNTIME_ID)) {
    const names = files.map((file) => normalize(file.fileName).slice(root.length + 1)).join(", ");
    throw new Error(
      `sauf build: ${names}: a class with constructor parameters, or an abstract class, needs ${DI_RUNTIME_ID}, which is not installed for this app: run \`npm install ${DI_RUNTIME_ID}\` (or \`bun add ${DI_RUNTIME_ID}\`)`,
    );
  }

  const before = [valuelessThunks(ts, program.getTypeChecker(), options)];
  const outputs: DiOutput[] = [];
  const missing: string[] = [];
  for (const file of files) {
    program.emit(file, (path, text, writeByteOrderMark) => {
      // tsc wrote the declarations from the same sources: they stay
      if (isDeclarationOutput(path) && existsSync(path)) return;
      if (isScriptOutput(path) && !existsSync(path)) missing.push(normalize(file.fileName).slice(root.length + 1));
      outputs.push({ path, code: writeByteOrderMark ? `\uFEFF${text}` : text });
    }, undefined, false, { before });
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
