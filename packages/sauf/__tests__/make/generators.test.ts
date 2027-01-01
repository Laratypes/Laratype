import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// E2 #134: the v1 generators write the v1 app layout, and the generated files type-check in examples/basic. The kept
// 0.5 generators (gate, middleware, model, policy) are covered by their name checks here too. Runs the BUILT sauf
// (packages/sauf/dist), like devSsr.test.ts: run `bun run build` first.

const saufBin = fileURLToPath(new URL("../../dist/index.esm.js", import.meta.url));
const repo = fileURLToPath(new URL("../../../../", import.meta.url)).replace(/\\/g, "/");
const example = join(repo, "examples/basic");

/** Every name the request stub declares or imports, read from the template, so a change to it cannot leave one out. */
const stubDeclarations = (() => {
  const template = readFileSync(join(repo, "packages/sauf/resources/templates/Request.template"), "utf8");
  const source = ts.createSourceFile("stub.ts", template.replaceAll("{{RequestName}}", "Stub"), ts.ScriptTarget.Latest);
  return source.statements.flatMap((statement): string[] => {
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      const named = clause?.namedBindings;
      return [
        ...(clause?.name ? [clause.name.text] : []),
        ...(named && ts.isNamedImports(named) ? named.elements.map((element) => element.name.text) : []),
      ];
    }
    return ts.isTypeAliasDeclaration(statement) ? [statement.name.text] : [];
  });
})();

interface Run {
  readonly code: number | null;
  readonly output: string;
}

type RunName =
  | "contract"
  | "contractHyphen"
  | "nestedIndex"
  | "escape"
  | "contractIndex"
  | "contractIndexUpper"
  | "paramIndex"
  | "types"
  | "command"
  | "controller"
  | "model"
  | "hyphenFolder"
  | "request"
  | "resource"
  | "nestedResource"
  | "gate"
  | "gateNamedGate"
  | "underscoreGate"
  | "nestedGate"
  | "escapeController"
  | "escapeRequest"
  | "escapeResource"
  | "escapeGate"
  | "escapeMiddleware"
  | "escapeModel"
  | "escapePolicy"
  | "identifierController"
  | "identifierRequest"
  | "identifierResource"
  | "identifierMiddleware"
  | "identifierModel"
  | "identifierPolicy"
  | "identifierGate"
  | "reservedController"
  | "policy"
  | "policyModel"
  | "policyModelOk"
  | "policyModelUser";

/** The runs that are expected to fail, so the type-check test does not demand their files. */
const failingRuns = new Set<RunName>([
  "escape",
  "contractIndex",
  "contractIndexUpper",
  "paramIndex",
  "escapeController",
  "escapeRequest",
  "escapeResource",
  "escapeGate",
  "escapeMiddleware",
  "escapeModel",
  "escapePolicy",
  "identifierController",
  "identifierRequest",
  "identifierResource",
  "identifierMiddleware",
  "identifierModel",
  "identifierPolicy",
  "identifierGate",
  "reservedController",
  "policyModel",
]);

let project: string;
let runs: Record<RunName, Run>;
const declaredRuns = new Map<string, Run>();

/** Runs `sauf <args>` in the project; resolves with the exit code and the output, without colors. */
const sauf = (...args: string[]) => new Promise<Run>((resolve) => {
  const child = spawn(process.execPath, [saufBin, ...args], {
    cwd: project,
    env: { ...process.env, NODE_ENV: "development", NO_COLOR: "1", FORCE_COLOR: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  child.on("close", (code) => resolve({ code, output: output.replace(/\x1b\[[0-9;]*m/g, "") }));
});

const expectOk = (result: Run) => {
  expect(result.code, result.output).toBe(0);
};

beforeAll(async () => {
  if (!existsSync(saufBin)) throw new Error(`${saufBin} not found: run \`bun run build\` before this test.`);
  // Next to examples/basic, so the copied tsconfig's `extends: ../../tsconfig.json` and `rootDir` still resolve
  project = mkdtempSync(join(repo, "examples", ".make-"));
  for (const entry of ["app", "package.json", "tsconfig.json"]) {
    cpSync(join(example, entry), join(project, entry), { recursive: true });
  }
  // `$api` must point at the copy, not at examples/basic: the tsconfig's `paths` are relative to the repo root
  const tsconfig = join(project, "tsconfig.json");
  const source = readFileSync(tsconfig, "utf8");
  const api = join(project, ".laratype/api/index.gen.ts").replace(/\\/g, "/").slice(repo.length);
  const patched = source.replace(/"\$api": \[[^\]]*\]/, `"$api": ["${api}"]`);
  expect(patched).not.toBe(source);
  writeFileSync(tsconfig, patched);

  // Every generator once, so each test sees a complete run and a single `-t` filter still works
  runs = {
    contract: await sauf("make:contract", "reports/monthly"),
    contractHyphen: await sauf("make:contract", "my-note"),
    nestedIndex: await sauf("make:contract", "reports/index"),
    escape: await sauf("make:contract", "../escape"),
    contractIndex: await sauf("make:contract", "index"),
    contractIndexUpper: await sauf("make:contract", "INDEX.TS"),
    paramIndex: await sauf("make:contract", "[id]/index"),
    types: await sauf("types:generate", "--root", "app/api", "--base", "/api"),
    command: await sauf("make:command", "DraftCommand"),
    controller: await sauf("make:controller", "DraftController"),
    model: await sauf("make:model", "Draft"),
    hyphenFolder: await sauf("make:controller", "my-team/PostController"),
    request: await sauf("make:request", "DraftRequest"),
    resource: await sauf("make:resource", "Draft", "--collection"),
    nestedResource: await sauf("make:resource", "admin/Note", "--collection"),
    gate: await sauf("make:gate", "UpdateUserGate"),
    // A file named `Gate` must not shadow the framework class in the usage comment
    gateNamedGate: await sauf("make:gate", "Gate"),
    // Underscores are kebab-case in the diagnostic name, while the file and its default import keep the underscore
    underscoreGate: await sauf("make:gate", "Update_UserGate"),
    // A sub-path and a trailing `.ts`: the import in the usage comment drops the extension and keeps the folders
    nestedGate: await sauf("make:gate", "admin/AdminGate.ts"),
    escapeController: await sauf("make:controller", "../x"),
    escapeRequest: await sauf("make:request", "../x"),
    escapeResource: await sauf("make:resource", "../x", "--collection"),
    escapeGate: await sauf("make:gate", "../x"),
    escapeMiddleware: await sauf("make:middleware", "../x"),
    escapeModel: await sauf("make:model", "../x"),
    escapePolicy: await sauf("make:policy", "../x"),
    identifierController: await sauf("make:controller", "my-note"),
    identifierRequest: await sauf("make:request", "my-note"),
    identifierResource: await sauf("make:resource", "my-note", "--collection"),
    identifierMiddleware: await sauf("make:middleware", "my-note"),
    identifierModel: await sauf("make:model", "my-note"),
    identifierPolicy: await sauf("make:policy", "my-note"),
    identifierGate: await sauf("make:gate", "my-note"),
    // A reserved word is not an identifier: `class` would write `export default class class`
    reservedController: await sauf("make:controller", "class"),
    // The no-model branch of the policy stub, and then `-m` with the model generator's rules
    policy: await sauf("make:policy", "DraftPolicy"),
    policyModel: await sauf("make:policy", "RejectedPolicy", "-m", "my-note"),
    policyModelOk: await sauf("make:policy", "PostPolicy", "-m", "Post"),
    // `-m User` reuses the actor's import and must not emit a duplicate parameter
    policyModelUser: await sauf("make:policy", "UserPolicy", "-m", "User"),
  };
  for (const name of stubDeclarations) declaredRuns.set(name, await sauf("make:request", name));
  declaredRuns.set("admin/Endpoint", await sauf("make:request", "admin/Endpoint"));
  declaredRuns.set("mixed", await sauf("make:request", "KeptRequest", "FormRequest"));
}, 360_000);

afterAll(() => {
  if (project) rmSync(project, { recursive: true, force: true });
});

describe("make generators", () => {
  it("make:model writes the v1 Model stub in its 0.5 folder", () => {
    expectOk(runs.model);
    const file = join(project, "src/models/Draft.ts");
    expect(existsSync(file), runs.model.output).toBe(true);
    const stub = readFileSync(file, "utf8");
    expect(stub).toContain(
      'import { CreateDateColumn, Entity, Model, PrimaryGeneratedColumn, UpdateDateColumn } from "@laratype/database";',
    );
    expect(stub).toContain("@Entity()");
    expect(stub).toContain("export class Draft extends Model {");
    expect(stub).toContain("id!: number;");
    expect(stub).toContain("created_at!: Date;");
    expect(stub).toContain("updated_at!: Date;");
    // DB2 #146 owns fillable / hidden: the v1 stub does not pre-empt it
    expect(stub).not.toContain("fillable");
  });

  it("make:contract writes into the contract folder tree", () => {
    expectOk(runs.contract);
    const file = join(project, "app/api/reports/monthly.ts");
    expect(existsSync(file), runs.contract.output).toBe(true);
    const stub = readFileSync(file, "utf8");
    expect(stub).toContain('import { defineContract, endpoint } from "@laratype/contract";');
    expect(stub).toContain('import type { Prefix } from "./$types";');
    expect(stub).toContain("export default defineContract<Prefix>()({");
    expect(stub).toContain('index: endpoint.get("/").query(IndexQuery)');
    expect(stub).toContain("z.coerce.number<number>()");
  });

  it("make:contract keeps its folder rules for a dashed file name", () => {
    expectOk(runs.contractHyphen);
    expect(existsSync(join(project, "app/api/my-note.ts")), runs.contractHyphen.output).toBe(true);
  });

  it("make:contract keeps a nested index, which names its folder (docs/v1/contract.md › Contract folder tree)", () => {
    expectOk(runs.nestedIndex);
    expect(existsSync(join(project, "app/api/reports/index.ts")), runs.nestedIndex.output).toBe(true);
  });

  it("make:contract rejects a path that leaves the contract tree", () => {
    expect(runs.escape.code, runs.escape.output).not.toBe(0);
    expect(runs.escape.output).toContain('Invalid contract name "../escape"');
    expect(existsSync(join(project, "app/escape.ts"))).toBe(false);
  });

  it("make:contract rejects an index with no named folder, which the next scan would fail", () => {
    const message = (name: string) => [
      `Invalid contract name "${name}": an index needs a named folder under app/api.`,
      "Fix: name the file after its contract (users.ts), or use a named folder (users/index.ts).",
    ].join(" ");
    for (const [run, name] of [
      [runs.contractIndex, "index"],
      [runs.contractIndexUpper, "INDEX"],
      [runs.paramIndex, "[id]/index"],
    ] as const) {
      expect(run.code, run.output).not.toBe(0);
      expect(run.output).toContain(message(name));
    }
    expect(existsSync(join(project, "app/api/index.ts"))).toBe(false);
    expect(existsSync(join(project, "app/api/INDEX.ts"))).toBe(false);
    expect(existsSync(join(project, "app/api/[id]/index.ts"))).toBe(false);
  });

  it("make:controller, make:request and make:resource reject a path that leaves their folder", () => {
    const escapes = [
      {
        run: runs.escapeController,
        message:
          'Invalid controller name "../x": use letters, digits, "_" and "-", in folders under app/http/controllers.',
      },
      {
        run: runs.escapeRequest,
        message:
          'Invalid request name "../x": use letters, digits, "_" and "-", in folders under app/http/requests.',
      },
      {
        run: runs.escapeResource,
        message:
          'Invalid resource name "../x": use letters, digits, "_" and "-", in folders under app/http/resources.',
      },
    ];
    for (const { run, message } of escapes) {
      expect(run.code, run.output).not.toBe(0);
      expect(run.output).toContain(message);
    }
    // No file of the rejected name, and none outside app/http, is written
    const files = [
      "app/http/x.ts",
      "app/http/xResource.ts",
      "app/http/xResourceCollection.ts",
      "app/x.ts",
      "x.ts",
    ];
    for (const file of files) expect(existsSync(join(project, file)), file).toBe(false);
  });

  it("make:gate, make:middleware, make:model and make:policy reject a path that leaves their folder", () => {
    const escapes = [
      {
        run: runs.escapeGate,
        message: 'Invalid gate name "../x": use letters, digits, "_" and "-", in folders under src/gates.',
      },
      {
        run: runs.escapeMiddleware,
        message:
          'Invalid middleware name "../x": use letters, digits, "_" and "-", in folders under src/http/middleware.',
      },
      {
        run: runs.escapeModel,
        message: 'Invalid model name "../x": use letters, digits, "_" and "-", in folders under src/models.',
      },
      {
        run: runs.escapePolicy,
        message: 'Invalid policy name "../x": use letters, digits, "_" and "-", in folders under src/policies.',
      },
    ];
    for (const { run, message } of escapes) {
      expect(run.code, run.output).not.toBe(0);
      expect(run.output).toContain(message);
    }
    // `../x` from each folder, its destination folder, the project root and the folder outside the project
    const files = [
      "src/x.ts",
      "src/http/x.ts",
      "src/gates/x.ts",
      "src/http/middleware/x.ts",
      "src/models/x.ts",
      "src/policies/x.ts",
      "x.ts",
    ];
    for (const file of files) expect(existsSync(join(project, file)), file).toBe(false);
    expect(existsSync(join(project, "..", "x.ts"))).toBe(false);
  });

  it("every generator that names a class or function after the file rejects a non-identifier name", () => {
    const message = (generator: string, folder: string) => [
      `Invalid ${generator} name "my-note": the last segment names the exported class or function,`,
      'so use a valid identifier (letters, digits and "_", not starting with a digit),',
      `under ${folder}.`,
    ].join(" ");
    const cases = [
      { run: runs.identifierController, message: message("controller", "app/http/controllers") },
      { run: runs.identifierRequest, message: message("request", "app/http/requests") },
      { run: runs.identifierResource, message: message("resource", "app/http/resources") },
      { run: runs.identifierMiddleware, message: message("middleware", "src/http/middleware") },
      { run: runs.identifierModel, message: message("model", "src/models") },
      { run: runs.identifierPolicy, message: message("policy", "src/policies") },
      { run: runs.identifierGate, message: message("gate", "src/gates") },
    ];
    for (const { run, message } of cases) {
      expect(run.code, run.output).not.toBe(0);
      expect(run.output).toContain(message);
    }
    // The folder may keep `-`; only the file name is the identifier
    expect(existsSync(join(project, "app/http/controllers/my-team/PostController.ts")), runs.hyphenFolder.output)
      .toBe(true);
    const files = [
      "app/http/controllers/my-note.ts",
      "app/http/requests/my-note.ts",
      "app/http/resources/my-noteResource.ts",
      "app/http/resources/my-noteResourceCollection.ts",
      "src/http/middleware/my-note.ts",
      "src/models/my-note.ts",
      "src/policies/my-note.ts",
      "src/gates/my-note.ts",
    ];
    for (const file of files) expect(existsSync(join(project, file)), file).toBe(false);
  });

  it("make:controller rejects a reserved word, which cannot name a class", () => {
    // A reserved word matches the identifier pattern but `export default class class` does not compile
    const message = [
      'Invalid controller name "class": the last segment names the exported class or function,',
      'so use a valid identifier (letters, digits and "_", not starting with a digit),',
      "under app/http/controllers.",
    ].join(" ");
    expect(runs.reservedController.code, runs.reservedController.output).not.toBe(0);
    expect(runs.reservedController.output).toContain(message);
    expect(existsSync(join(project, "app/http/controllers/class.ts"))).toBe(false);
  });

  it("make:policy checks its -m model name with the make:model rules", async () => {
    expect(runs.policyModel.code, runs.policyModel.output).not.toBe(0);
    expect(runs.policyModel.output).toContain([
      'Invalid model name "my-note": the last segment names the exported class or function,',
      'so use a valid identifier (letters, digits and "_", not starting with a digit),',
      "under src/models.",
    ].join(" "));
    expect(existsSync(join(project, "src/policies/RejectedPolicy.ts"))).toBe(false);

    // The last segment used to come from `../x` silently: the model rules refuse it before the stub is written
    const escape = await sauf("make:policy", "EscapedPolicy", "-m", "../x");
    expect(escape.code, escape.output).not.toBe(0);
    expect(escape.output).toContain(
      'Invalid model name "../x": use letters, digits, "_" and "-", in folders under src/models.',
    );
    expect(existsSync(join(project, "src/policies/EscapedPolicy.ts"))).toBe(false);
  }, 120_000);

  it("make:policy -m writes the model import and a distinct subject parameter", () => {
    expectOk(runs.policyModelOk);
    const stub = readFileSync(join(project, "src/policies/PostPolicy.ts"), "utf8");
    expect(stub).toContain('import type Post from "../models/Post";');
    expect(stub).toContain("viewAny(user: User)");
    // A fixed subject name, so a model called `User` does not collide with the actor (`update(user, user)`)
    expect(stub).toContain("update(user: User, subject: Post)");
    expect(stub).not.toContain("post: Post");
    // A v1 policy is a plain class, with no 0.5 base class to extend
    expect(stub).toContain("export default class PostPolicy {");
    expect(stub).not.toContain("extends Policy");
    // The setup text shows the export default interface merge, which pairs with the model's export default class
    expect(stub).toContain("export default interface Post extends HasPolicy<PostPolicy> {}");
    expect(stub).toContain("beside its `export default class`");
    expect(stub).not.toContain("`interface Post");
  });

  it("make:policy -m User reuses the actor import and a distinct subject name", () => {
    expectOk(runs.policyModelUser);
    const stub = readFileSync(join(project, "src/policies/UserPolicy.ts"), "utf8");
    // One `User` import binding, not the actor's plus the model's
    expect(stub.match(/import type User from "\.\.\/models\/User";/g)).toHaveLength(1);
    expect(stub).toContain("update(user: User, subject: User)");
    expect(stub).not.toContain("update(user: User, user: User)");
  });

  it("make:policy without -m shows the default-exported interface merge too", () => {
    expectOk(runs.policy);
    const stub = readFileSync(join(project, "src/policies/DraftPolicy.ts"), "utf8");
    expect(stub).toContain("export default interface Model extends HasPolicy<DraftPolicy> {}");
    expect(stub).not.toContain("`interface Model");
    expect(stub).not.toContain("import type DraftPolicy");
  });

  it("make:gate writes a typed gate value, not a 0.5 gate class", () => {
    expectOk(runs.gate);
    const stub = readFileSync(join(project, "src/gates/UpdateUserGate.ts"), "utf8");
    expect(stub).toContain('import { Gate } from "@laratype/auth";');
    expect(stub).toContain('export default Gate.define("update-user", (user: User, target: User) => user.id === target.id);');
    expect(stub).not.toContain("extends Gate");
    // The usage example names the imported value, never the kebab name that is only the diagnostic name
    expect(stub).toContain('`import gateAbility from "../gates/UpdateUserGate"`');
    expect(stub).toContain("`Gate.allows(user, gateAbility, target)`");
    expect(stub).not.toContain("Gate.allows(user, update-user,");
    // The generated value is a default export, so a distinct local name keeps `Gate` for the framework class
    expect(stub).not.toContain("import UpdateUserGate from");
  });

  it("make:gate Gate keeps a distinct import name for the generated value", () => {
    expectOk(runs.gateNamedGate);
    const stub = readFileSync(join(project, "src/gates/Gate.ts"), "utf8");
    expect(stub).toContain('import { Gate } from "@laratype/auth";');
    expect(stub).toContain('export default Gate.define("gate",');
    expect(stub).toContain('`import gateAbility from "../gates/Gate"`');
    expect(stub).toContain("`Gate.allows(user, gateAbility, target)`");
    // One `Gate` binding: the framework class is not shadowed by the generated value
    expect(stub).not.toContain("import Gate from");
    expect(stub).not.toContain("`import Gate from");
  });

  it("make:gate keeps an underscore file name and kebab-cases the gate name", () => {
    expectOk(runs.underscoreGate);
    const stub = readFileSync(join(project, "src/gates/Update_UserGate.ts"), "utf8");
    expect(stub).toContain('`import gateAbility from "../gates/Update_UserGate"`');
    expect(stub).toContain('export default Gate.define("update-user",');
    expect(stub).toContain('`Gate.allows(user, gateAbility, target)`');
  });

  it("make:gate keeps a sub-path and drops a trailing .ts in the usage comment", () => {
    expectOk(runs.nestedGate);
    const stub = readFileSync(join(project, "src/gates/admin/AdminGate.ts"), "utf8");
    expect(stub).toContain('`import gateAbility from "../gates/admin/AdminGate"`');
    expect(stub).toContain("`Gate.allows(user, gateAbility, target)`");
    expect(stub).toContain('export default Gate.define("admin",');
    expect(stub).not.toContain("AdminGate.ts\"`");
  });

  it("make:request writes a FormRequest with the contract import to fill in", () => {
    expectOk(runs.request);
    const stub = readFileSync(join(project, "app/http/requests/DraftRequest.ts"), "utf8");
    expect(stub).toContain('import { FormRequest } from "@laratype/validation";');
    expect(stub).toContain("export default class DraftRequest extends FormRequest<Endpoint> {");
    expect(stub).toContain('//   import type users from "../../api/users";');
    expect(stub).toContain("r.request(DraftRequest)");
    expect(stub).not.toContain("rules()");
  });

  it("make:request refuses the names its own stub declares, before it writes anything", () => {
    expect([...stubDeclarations].sort()).toEqual(
      ["AnyEndpoint", "Endpoint", "FormRequest", "FormRequestMessages", "FormRequestRules"],
    );
    const message = (name: string, className: string) =>
      `Invalid request name "${name}": the generated file already declares "${className}". Choose another class name.`;
    const cases = [
      ...stubDeclarations.map((name) => [name, name, name] as const),
      ["admin/Endpoint", "admin/Endpoint", "Endpoint"] as const,
      ["mixed", "FormRequest", "FormRequest"] as const,
    ];
    for (const [run, argument, className] of cases) {
      const result = declaredRuns.get(run)!;
      expect(result.code, result.output).not.toBe(0);
      expect(result.output).toContain(message(argument, className));
    }
    const files = [...stubDeclarations, "admin/Endpoint", "KeptRequest"];
    for (const file of files) expect(existsSync(join(project, `app/http/requests/${file}.ts`)), file).toBe(false);
  });

  it("types:generate gives the nested folder its Prefix", () => {
    expectOk(runs.types);
    const types = join(project, ".laratype/types/app/api/reports/$types.d.ts");
    expect(existsSync(types), runs.types.output).toBe(true);
    expect(readFileSync(types, "utf8")).toContain("ContractPrefix<'/api/reports', []>");
  });

  it("the generated stubs type-check with examples/basic's tsconfig", () => {
    for (const name of Object.keys(runs) as RunName[]) {
      if (failingRuns.has(name)) continue;
      const result = runs[name];
      expect(result.code, `${name}: ${result.output}`).toBe(0);
    }

    // The 0.5 folders (`src/gates`, `src/policies`) are outside examples/basic's `app/` tree, so the stubs' own
    // `../models/<Model>` imports have nothing to resolve to there: the models they import are written for the check.
    mkdirSync(join(project, "src/models"), { recursive: true });
    for (const model of ["User", "Post"]) {
      writeFileSync(
        join(project, `src/models/${model}.ts`),
        `import { Model } from "@laratype/database";\n\nexport default class ${model} extends Model {\n  id!: number\n}\n`,
      );
    }

    const generated = [
      "app/api/my-note.ts",
      "app/api/reports/monthly.ts",
      "app/api/reports/index.ts",
      "app/console/commands/DraftCommand.ts",
      "app/http/controllers/DraftController.ts",
      "app/http/controllers/my-team/PostController.ts",
      "app/http/requests/DraftRequest.ts",
      "app/http/resources/DraftResource.ts",
      "app/http/resources/DraftResourceCollection.ts",
      // A sub-path is a folder, never part of an exported name
      "app/http/resources/admin/NoteResource.ts",
      "app/http/resources/admin/NoteResourceCollection.ts",
      // DB1 #145 replaced the 0.5 stub: the v1 Model stub type-checks
      "src/models/Draft.ts",
      // The v1 policy and gate stubs (A3 #121), both policy setup branches, `-m User`, and every gate name case
      "src/policies/PostPolicy.ts",
      "src/policies/DraftPolicy.ts",
      "src/policies/UserPolicy.ts",
      "src/gates/UpdateUserGate.ts",
      "src/gates/Gate.ts",
      "src/gates/Update_UserGate.ts",
    ].map((path) => join(project, path));
    for (const file of generated) expect(existsSync(file), file).toBe(true);

    const { config } = ts.readConfigFile(join(project, "tsconfig.json"), ts.sys.readFile);
    const { options } = ts.parseJsonConfigFileContent(config, ts.sys, project);
    const program = ts.createProgram(
      [...generated, join(repo, "packages/global.d.ts"), join(repo, "packages/http/src/overload.d.ts")],
      { ...options, noEmit: true, composite: false, declaration: false, incremental: false },
    );
    const diagnostics = ts.getPreEmitDiagnostics(program).map((diagnostic) =>
      ts.formatDiagnostic(diagnostic, {
        getCanonicalFileName: (file) => file,
        getCurrentDirectory: () => repo,
        getNewLine: () => "\n",
      }),
    );
    expect(diagnostics).toEqual([]);
  }, 120_000);
});
