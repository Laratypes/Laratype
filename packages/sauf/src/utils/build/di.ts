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

/** The bodies of the slot thunks (`() => Dep`) in the calls the transform added to `sourceFile`. */
const slotBodies = (ts: typeof TS, sourceFile: TS.SourceFile): TS.ConciseBody[] => {
  let helper: string | undefined;
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || (statement.moduleSpecifier as TS.StringLiteral).text !== DI_RUNTIME_ID) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    helper ??= bindings.elements.find((element) => (element.propertyName ?? element.name).text === DI_HELPER)?.name.text;
  }
  const bodies: TS.ConciseBody[] = [];
  if (!helper) return bodies;
  const visit = (node: TS.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === helper) {
      const slots = node.arguments[1];
      if (slots && ts.isArrayLiteralExpression(slots)) {
        for (const slot of slots.elements) if (ts.isArrowFunction(slot) && !slot.parameters.length) bodies.push(slot.body);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return bodies;
};

/**
 * Whether every value declaration behind an import is a `declare` of a `.ts` file: the module that has it exports no
 * such name. (What a `.d.ts` declares exists at runtime.)
 */
const isAmbientOnly = (ts: typeof TS, checker: TS.TypeChecker, alias: TS.Symbol) => {
  const values = (checker.getAliasedSymbol(alias).declarations ?? []).filter(
    (declaration) => !ts.isInterfaceDeclaration(declaration) && !ts.isTypeAliasDeclaration(declaration));
  return values.length > 0 && values.every((declaration) =>
    !!(ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Ambient) && !declaration.getSourceFile().isDeclarationFile);
};

/** Whether `alias` is declared by an `import A = B.C` inside a namespace, which the emitted file never imports. */
const isNamespaceImportAlias = (ts: typeof TS, alias: TS.Symbol) =>
  (alias.declarations ?? []).some(
    (declaration) => ts.isImportEqualsDeclaration(declaration) && ts.isModuleBlock(declaration.parent));

/** The first arguments of the `@Inject(...)` decorators on the constructor params of `sourceFile`, as written. */
const injectTokens = (ts: typeof TS, sourceFile: TS.SourceFile) => {
  const tokens: TS.Expression[] = [];
  const visit = (node: TS.Node) => {
    if (ts.isParameter(node)) {
      for (const { expression } of ts.getDecorators(node) ?? []) {
        if (!ts.isCallExpression(expression) || !expression.arguments.length) continue;
        const callee = expression.expression;
        const name = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
        if (ts.isIdentifier(name) && name.text === "Inject") tokens.push(expression.arguments[0]!);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return tokens;
};

/**
 * Whether a slot body (`Dep`, `ns.Dep`), whose first name is `alias`, refers to something that exists at runtime: a
 * class, a const, a namespace... Every alias on the way is followed, so an interface or a type alias does not count.
 * An enum counts only as a token (`isToken`): as the type of a param it builds.
 */
const refersToRuntimeValue = (ts: typeof TS, checker: TS.TypeChecker, body: TS.Node, alias: TS.Symbol, isToken: boolean) => {
  const follow = (symbol: TS.Symbol) => (symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol);
  const members: string[] = [];
  for (let node = body; ts.isPropertyAccessExpression(node); node = node.expression) members.unshift(node.name.text);
  let symbol = follow(alias);
  for (const member of members) {
    // `exports` of a module does not hold what its `export *` brings
    const found = symbol.flags & ts.SymbolFlags.Module
      ? checker.getExportsOfModule(symbol).find((exported) => exported.name === member)
      : symbol.exports?.get(ts.escapeLeadingUnderscores(member));
    // Not a declared export (a property of a const): it is there if what was reached so far is a value
    if (!found) break;
    symbol = follow(found);
  }
  if (!isToken && symbol.flags & (ts.SymbolFlags.Enum | ts.SymbolFlags.EnumMember)) return false;
  return !!(symbol.flags & ts.SymbolFlags.Value);
};

/** The first name of `node` (`Dep` of `Dep.a.b`) with the symbol it has where it is written. */
const rootSymbol = (ts: typeof TS, checker: TS.TypeChecker, node: TS.Node) => {
  let root = node;
  while (ts.isPropertyAccessExpression(root)) root = root.expression;
  if (!ts.isIdentifier(root)) return undefined;
  // The innermost declaration in scope: a local class of the same name is not an alias
  return { root, symbol: checker.resolveName(root.text, root, ts.SymbolFlags.Value | ts.SymbolFlags.Alias, false) };
};

/** The slots of `sourceFile` that start at an import of the source. */
const importedSlots = (ts: typeof TS, checker: TS.TypeChecker, sourceFile: TS.SourceFile) => {
  /** The first identifier of a slot body (`Dep`, `ns` of `ns.Dep`) that names an import. */
  const imported = new Map<TS.Node, string>();
  /** The slots naming a `declare` of a `.ts` file: they must not make TypeScript keep the import. */
  const ambient: TS.Node[] = [];
  const tokens = injectTokens(ts, sourceFile);
  for (const body of slotBodies(ts, sourceFile)) {
    const { root, symbol } = rootSymbol(ts, checker, body) ?? {};
    if (!root || !symbol || !(symbol.flags & ts.SymbolFlags.Alias)) continue;
    const isToken = () => tokens.some((token) =>
      token.getText(sourceFile) === body.getText(sourceFile) && rootSymbol(ts, checker, token)?.symbol === symbol);
    if (isNamespaceImportAlias(ts, symbol) && refersToRuntimeValue(ts, checker, body, symbol, isToken())) {
      throw new Error(
        `sauf build: ${sourceFile.fileName}: a constructor parameter refers to a class or another runtime value (a token, for example) by \`${root.text}\`, an import alias inside a namespace. Fix: name the class or value itself, not the alias, as the type or in @Inject`,
      );
    }
    imported.set(root, root.text);
    // `ns.Dep` imports the namespace, not `Dep`
    if (root === body && isAmbientOnly(ts, checker, symbol)) ambient.push(body);
  }
  return { imported, ambient };
};

/** The names `statement` of an emitted file imports: as written (ESM), or what a CommonJS emit made of the import. */
const importedNames = (ts: typeof TS, statement: TS.Statement): string[] => {
  const node = ts.isImportDeclaration(statement) ? statement : ts.getOriginalNode(statement);
  if (ts.isImportEqualsDeclaration(node)) return [node.name.text];
  if (!ts.isImportDeclaration(node) || !node.importClause) return [];
  const { name, namedBindings } = node.importClause;
  const bindings = !namedBindings ? [] : ts.isNamespaceImport(namedBindings) ? [namedBindings] : [...namedBindings.elements];
  return [...(name ? [name.text] : []), ...bindings.map((binding) => binding.name.text)];
};

/**
 * Runs after TypeScript dropped the imports it drops, by its own rules: where a slot starts at an import the output no
 * longer has, the name reads as `undefined`, as it does in `sauf dev` (so `ns.Dep` throws there too). Left in place it
 * would be a `ReferenceError`, or a global of the same name (`Request`, `Event`).
 */
const unboundSlots = (ts: typeof TS, imported: ReadonlyMap<TS.Node, string>): TS.TransformerFactory<TS.SourceFile> =>
  (context) => (sourceFile) => {
    const bound = new Set(sourceFile.statements.flatMap((statement) => importedNames(ts, statement)));
    const visit = (node: TS.Node): TS.Node => {
      const name = imported.get(ts.getOriginalNode(node));
      if (name === undefined || bound.has(name)) return ts.visitEachChild(node, visit, context);
      return ts.setSourceMapRange(context.factory.createVoidZero(), ts.getOriginalNode(node));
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
  /** The transformed texts changed for the second program, by file. */
  const patched = new Map<string, string>();
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, languageVersion, onError, shouldCreate) => {
    const source = isAppFile(realRoot, ts.sys.realpath!(fileName), ignoreCase) ? host.readFile(fileName) : undefined;
    const result = source === undefined ? null : transformDi(source, fileName, { helperId: DI_RUNTIME_ID });
    if (!result) return getSourceFile(fileName, languageVersion, onError, shouldCreate);
    assertParses(fileName, result.code);
    transformed.add(fileName);
    return ts.createSourceFile(fileName, patched.get(fileName) ?? result.code, languageVersion, true);
  };
  const createProgram = () => {
    const program = ts.createProgram({ rootNames: parsed.fileNames, options, projectReferences: parsed.projectReferences, host });
    const files = program.getSourceFiles().filter((file) =>
      transformed.has(file.fileName) && !program.isSourceFileFromExternalLibrary(file));
    const checker = program.getTypeChecker();
    return { program, files: files.map((file) => ({ file, ...importedSlots(ts, checker, file) })) };
  };
  let { program, files } = createProgram();
  if (files.length && !isInstalled(projectDir, DI_RUNTIME_ID)) {
    const names = files.map(({ file }) => normalize(file.fileName).slice(root.length + 1)).join(", ");
    throw new Error(
      `sauf build: ${names}: a class with constructor parameters, or an abstract class, needs ${DI_RUNTIME_ID}, which is not installed for this app: run \`npm install ${DI_RUNTIME_ID}\` (or \`bun add ${DI_RUNTIME_ID}\`)`,
    );
  }

  for (const { file, ambient } of files) {
    // From the last one, so the positions before stay
    const text = [...ambient].reverse().reduce(
      (code, body) => `${code.slice(0, body.getStart(file))}void 0${code.slice(body.end)}`, file.text);
    if (text !== file.text) patched.set(file.fileName, text);
  }
  // TypeScript decides which imports to keep from the program: it must not see those slots
  if (patched.size) ({ program, files } = createProgram());

  const outputs: DiOutput[] = [];
  const missing: string[] = [];
  for (const { file, imported } of files) {
    program.emit(file, (path, text, writeByteOrderMark) => {
      // tsc wrote the declarations from the same sources: they stay
      if (isDeclarationOutput(path) && existsSync(path)) return;
      if (isScriptOutput(path) && !existsSync(path)) missing.push(normalize(file.fileName).slice(root.length + 1));
      outputs.push({ path, code: writeByteOrderMark ? `\uFEFF${text}` : text });
    }, undefined, false, { after: [unboundSlots(ts, imported)] });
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
