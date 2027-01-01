import type { Context } from "hono";
import { HonoRequest } from "hono/request"
import RequestSupport, { DEFAULT_RULES, HONO_CONTEXT } from "../supports/Request"
import ResponseKernel from "../response/Response";
import { resolveContractResponse } from "../response/contractResponse";
import { isNativeResponse } from "../response/nativeResponse";
import { checkUndeclaredError } from "../response/undeclaredError";
import type { KernelRouteParams, PolicyFactory, RouteParams } from "../contracts/Route";
import { AppServiceProvider, ContextApi, InternalException, MetaDataKey, ModelBindingRegistry, NotFoundException, UnauthorizedException, ValidationException } from "@laratype/support"
import { FormValidation } from "@laratype/validation";
import type { MiddlewareClass } from "../routing/api/types";
import { Container } from "@laratype/core";
import { errors, isStandardSchema, validate } from "@laratype/contract";
import type { AnyEndpoint, StandardSchemaV1 } from "@laratype/contract";
import { createReadBudget, publicIssue, readBody, readQuery, validateInput } from "./input";
import { openFormRequest } from "./formRequest";
import type { FormRequestClass } from "./formRequest";
import type { RawInput } from "./input";
import { hasCachedBody, resolveAppBodyLimit, routeRaisesBodyLimit } from "./bodyLimit";
import { clearDeferredBodyRead, registerDeferredBodyRead } from "./deferredBody";
import { isTypedMiddleware, middlewareName } from "../middleware/defineMiddleware";
import type { AnyTypedMiddleware } from "../middleware/defineMiddleware";
import { interceptorName } from "../interceptor/defineInterceptor";
import type { AnyInterceptor } from "../interceptor/defineInterceptor";
import { mountCors } from "../middleware/cors";
import { resolveRouteBindings } from "../routing/api/bindings";
import type { RouteBindingInput } from "../routing/api/bindings";
import { ensureTrustProxy } from "../supports/trustProxy";
import { isError } from "../supports/isError";
import { isResponse } from "../supports/isResponse";

/** The Hono variable holding the request scope of the app container, set by `RequestKernel.boot()`. */
const CONTAINER = "laratype.container";

/**
 * A request path as one log line: Hono decodes the path, so `%0A` is a real newline and could break or forge a line in
 * the log (CWE-117). Control characters, C1 controls, the line separators and the bidi controls (LRM, RLM, ALM and
 * both bidi ranges) are escaped as `\uXXXX`, and a backslash as `\\`, so a literal `\u000a` a client sent never reads
 * as the escaped newline.
 */
const loggablePath = (path: string): string =>
  path.replace(/[\p{Cc}\u2028\u2029\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069\\]/gu, (char) =>
    char === "\\" ? "\\\\" : `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** Whether a thrown error is a column value type refusal from the database rule (docs/v1/database.md › Diagnostics). */
const isColumnValueTypeError = (error: unknown): boolean =>
  typeof error === "object" && error !== null && (error as { code?: unknown }).code === "COLUMN_VALUE_TYPE";

/**
 * The query `processData` parsed for a request, for the contract input: one parse per request, shared by the 0.5
 * `input()` and the endpoint's query schema (H31 #308). Hono's `query()` and `queries()` parse the URL on every call,
 * and the kernel used to call both on a contract route.
 */
const parsedQueryOf = new WeakMap<HonoRequest, Record<string, string | string[]>>();

/** The 0.5 `input()` query values: the first value of a repeated key, as `HonoRequest.query()` answered it. */
const firstQueryValues = (query: Record<string, string | string[]>): Record<string, string> =>
  Object.fromEntries(Object.entries(query).map(([key, value]) => [key, Array.isArray(value) ? value[0]! : value]));

/** The own enumerable keys of an extension, symbol keys included: the keys `applyExtensions()` copies. */
const extensionKeys = (ext: object): PropertyKey[] =>
  Reflect.ownKeys(ext).filter((key) => Object.prototype.propertyIsEnumerable.call(ext, key));

/**
 * A frozen copy of an extension's own enumerable keys at `next()` (security review B on #352): the values the request
 * will apply, whatever the middleware does to the object afterward (or a Proxy to its ownKeys). Each key is a data
 * property on a null prototype, so an own `__proto__` key stays a field and no setter runs.
 */
const snapshotExtension = (ext: object): object => {
  const snapshot: Record<PropertyKey, unknown> = Object.create(null);
  for (const key of extensionKeys(ext)) {
    Object.defineProperty(snapshot, key, {
      value: (ext as Record<PropertyKey, unknown>)[key],
      enumerable: true,
      writable: false,
      configurable: false,
    });
  }
  return Object.freeze(snapshot);
};

/**
 * Refuses a call of next(): a rejection with `failure`, already marked handled. `warning` is what is logged when the
 * failure is not the outcome of the request: by default its message.
 */
type RefuseNext = (failure: unknown, warning?: string) => Promise<never>;

/** The refused calls of next() of one request, each of them seen once. */
interface RefusalLog {
  add(failure: unknown, warning: string): void;
  /** The request has its outcome: warns for each refusal that is not it, and from now on for each one as it comes. */
  close(outcome: unknown): void;
}

const createRefusalLog = (): RefusalLog => {
  let pending: Array<readonly [unknown, string]> | undefined = [];
  return {
    add(failure, warning) {
      if (pending) pending.push([failure, warning]);
      else console.warn(warning);
    },
    close(outcome) {
      for (const [failure, warning] of pending ?? []) {
        if (failure !== outcome) console.warn(warning);
      }
      pending = undefined;
    },
  };
};

/** The outcome of a request that no error ends: no refusal is it. */
const NO_ERROR = Symbol();

/** Why next() cannot take a value for what it is: a thenable, or one whose prototype or `then` cannot be read. */
const unusable = (value: unknown): "a thenable" | "an unreadable value" | undefined => {
  if ((typeof value !== "object" || value === null) && typeof value !== "function") return undefined;
  try {
    Object.getPrototypeOf(value);
    return typeof (value as { readonly then?: unknown }).then === "function" ? "a thenable" : undefined;
  } catch {
    return "an unreadable value";
  }
};

/** Marks a native promise handed to a refused next() as handled. Calls the `then` of no other thenable. */
const markHandled = (value: unknown): void => {
  try {
    Promise.prototype.then.call(value, undefined, () => {});
  } catch {
    // Not a native promise
  }
};

/** What one first next() of a pipeline run handed to its caller. */
interface Continuation {
  promise?: Promise<unknown>;
  /** Whether a refusal further in rejects it: it is then marked handled. */
  refused?: boolean;
}

/** One run of a middleware's or interceptor's `handle`, and what its next() does. */
interface NextRun<Arg> {
  /** How the diagnostics name it: `middleware Audit`, `interceptor log`. */
  readonly caller: string;
  readonly handle: (next: (arg: Arg) => Promise<unknown>) => unknown;
  /** The call that runs the rest of the pipeline. It refuses an argument it cannot take with `refuse`. */
  readonly proceed: (arg: Arg, refuse: RefuseNext) => Promise<unknown>;
  /** What a call that comes too late still does with its argument. */
  readonly onRefused?: (arg: Arg) => void;
  /** Whether an error is already recorded as the answer of the request. */
  readonly hasError: () => boolean;
  /** One list per pipeline run, outermost first: a run that starts finds the calls it is nested in. */
  readonly continuations: Continuation[];
  /** Where each refused call is noted. */
  readonly refusals: RefusalLog;
  /** Sees the answer in the step that receives it, before the run settles. */
  readonly onAnswer?: (answer: unknown) => void;
}

/**
 * Runs `handle` with its own next(), which runs the rest of the pipeline once, until `handle` settles. A refused call
 * is marked handled, so one nobody awaits does not end the process, and its failure is the answer of a run that then
 * returns undefined, unless an error is recorded. A refusal that leaves the run also rejects what the runs around it
 * got from next(): those promises are marked handled too, and no other one.
 */
const runWithNext = async <Arg>({ caller, handle, proceed, onRefused, hasError, continuations, refusals, onAnswer }: NextRun<Arg>): Promise<unknown> => {
  let called = false;
  let settled = false;
  const failures: unknown[] = [];
  const depth = continuations.length;
  const refuse: RefuseNext = (failure, warning = (failure as Error).message) => {
    failures.push(failure);
    refusals.add(failure, warning);
    const rejected = Promise.reject(failure);
    rejected.catch(() => {});
    return rejected;
  };
  // Not async: that would wrap a refusal in a new promise, which nothing has marked handled
  const next = (arg: Arg): Promise<unknown> => {
    if (called || settled) {
      onRefused?.(arg);
      markHandled(arg);
      const reason = called ? "more than once" : "after it returned";
      return refuse(new TypeError(`[@laratype/http] ${caller} called next() ${reason}`));
    }
    called = true;
    const continuation: Continuation = {};
    continuations.push(continuation);
    const rest = proceed(arg, refuse);
    continuation.promise = rest;
    // A run further in can refuse before proceed() has returned
    if (continuation.refused) rest.catch(() => {});
    return rest;
  };
  try {
    let answer = handle(next);
    // A result with no then() has answered now: awaiting it would let a queued next() in first
    if (typeof (answer as Partial<PromiseLike<unknown>> | null | undefined)?.then === "function") answer = await answer;
    if (answer === undefined && failures.length && !hasError()) throw failures[0];
    onAnswer?.(answer);
    return answer;
  } catch (error) {
    if (failures.includes(error)) {
      for (const outer of continuations.slice(0, depth)) {
        outer.refused = true;
        outer.promise?.catch(() => {});
      }
    }
    throw error;
  } finally {
    settled = true;
  }
};

/** The ctx keys of a contract route an extension cannot replace: the validated input and the pinned endpoint. */
const RESERVED_EXTENSION_KEYS: ReadonlySet<string> = new Set(["query", "body", "endpoint"]);

/** Whether the handler step (handler plus interceptors) completed with a value. */
interface PipelineOutcome {
  handlerCompleted?: boolean;
  /** The native Responses a middleware returned before it did: its own answers, never the handler's. */
  earlyAnswers?: WeakSet<object>;
}

/** Remembers a middleware's native Response returned while the handler step had not completed. */
const noteEarlyAnswer = (outcome: PipelineOutcome | undefined, answer: unknown): void => {
  if (outcome && !outcome.handlerCompleted && isNativeResponse(answer)) {
    (outcome.earlyAnswers ??= new WeakSet()).add(answer);
  }
};

/** What the request step of a contract route validates: the raw input, and the endpoint's FormRequest (H10 #137). */
type ContractInput = { endpoint: AnyEndpoint, input: RawInput, formRequest?: FormRequestClass };

type PipeLineType = {
  type: 'middleware',
  handler: MiddlewareClass,
} | {
  type: 'typed-middleware',
  handler: AnyTypedMiddleware,
} | {
  type: 'bindings',
  /** The route's explicit map, implicit keys, scoping and path (H7/H14). */
  input: RouteBindingInput,
} | {
  type: 'authorization',
  authorization: NonNullable<RouteParams["authorization"]>,
} | {
  type: 'interceptors',
  handler: readonly AnyInterceptor[],
} | {
  type: 'request',
  handler: RequestSupport,
  /** A contract route's endpoint and raw input, validated before the handler runs. */
  contract?: ContractInput,
  /** A raised route's deferred body read, run at the very start of this step (H48 #382). */
  prepare?: () => Promise<void>,
} | {
  type: 'controller',
  handler: any,
} | {
  type: 'policies',
  handler: PolicyFactory,
};

export enum ControllerMethodHttpStatusCode {
  index = 200,
  show = 200,
  store = 201,
  update = 200,
  destroy = 204,
}

export default class Request extends AppServiceProvider {

  /** @deprecated The 0.5 `FormValidation` path: validate a Standard Schema with `validate()` from `@laratype/contract`. */
  public static async validate(data: any, rule: any) {
    const result = FormValidation.validationResult(rule, data);
    return result
  }

  /**
   * The container controllers, middleware and policies are resolved from: the request scope `boot()` puts on each
   * request, else the app container (`ContextApi.getContainer()`, D11 #318), which is the shared fallback without a
   * boot. Outside `RequestKernel` app bindings now apply, instead of an autowire-only container of its own.
   */
  public static container(): Container {
    return ContextApi.getContainer();
  }

  public static controllerKernel (c: NonNullable<RouteParams['controller']>) {
    // `arg`: the 0.5 request, or the ctx of a contract route
    return (arg: unknown) => {

      // Constructor DI (H2 #105): an unbound controller is autowired, a new instance per request as with `new`
      const controller = Request.container().make(c[0]) as any;
      const method = c[1]
      if(typeof controller[method] === "function") {
        // handle req
        return controller[method](arg, ContextApi.getModelBindings())
      }
      else
        console.error(`Invoke function expected: function, but got ${typeof controller[method]}`);
      
      throw new InternalException()
    }
  }

  public static transformRequest(request: HonoRequest, routeOption: KernelRouteParams) {
    if(routeOption.request) {
      return new routeOption.request(request);
    }
    return new RequestSupport(request)
  }

  public static explicitModelBinding(request: RequestSupport) {
    const res: Record<string, any> = {};
    const params = request.param();
    const registry = ModelBindingRegistry.current();
    
    for (const paramName in params) {
      let model = registry.bindings[paramName];
      if (!model) {
        const modelName = registry.paramModelMap?.[paramName];
        if(modelName) {
          model = registry.models?.[modelName];
        }
      }

      if(!model) continue;

      res[paramName] = {
        model,
        param: params[paramName]
      };
    }

    return res;
  }

  private static isModel(binding: any) {
    return (binding.model.constructor && binding.model.constructor.dataSource) || binding.model.dataSource;
  }

  /**
   * The property a 0.5 route filters a bound model by: its one primary column, declared on the model itself
   * (docs/v1/http.md › Model binding). Any other primary key needs a resolver function.
   */
  private static bindingKey(param: string, model: any): string {
    const columns = model.getRepository().metadata?.primaryColumns;
    if(!columns?.length) {
      throw new InternalException(`Model ${model.name} does not have a primary key defined.`)
    }
    const [{ propertyName, propertyPath = propertyName }] = columns;
    if(columns.length > 1 || propertyPath !== propertyName) {
      const reason = columns.length > 1 ? "composite" : "inside an embedded class";
      throw new InternalException(
        `[@laratype/http] model binding: \`${param}\` binds \`${model.name}\`, whose primary key is ${reason}: model binding`
        + ` needs a model with one primary column. Fix: bind the param with a resolver function, Route.bind('${param}', (value) => ...).`,
      )
    }
    return propertyName;
  }

  public static async queryFromModelBinding(modelBindings: Record<string, any>) {
    // Every bound model is checked before the first lookup, so a refused binding runs no query
    const keys = new Map<string, string>();
    for (const [param, binding] of Object.entries(modelBindings)) {
      if (typeof binding.param === "string" && this.isModel(binding)) {
        keys.set(param, this.bindingKey(param, binding.model));
      }
    }

    const models = await Promise.all(
      Object.entries(modelBindings).map(async ([key, binding]) => {
        const isModel = this.isModel(binding);
        let modelInstance;
        // A route parameter is a path string: any other value is a miss before any model or resolver lookup
        if (typeof binding.param !== "string") {
          modelInstance = null;
        }
        else if(isModel) {
          const modelClass = binding.model;
          const paramValue = binding.param;
          const primaryKey = keys.get(key)!;
          try {
            modelInstance = await modelClass.findOne({
              where: {
                [primaryKey]: paramValue
              }
            });
          } catch (error) {
            if (!isColumnValueTypeError(error)) throw error;
            // A key that does not fit its column is a miss (404), like a missing row
            modelInstance = null;
          }
        }
        else {
          modelInstance = await binding.model(binding.param);
        }

        return [key, modelInstance];
      })
    )

    if(models.some(([, modelInstance]) => modelInstance === null)) {
      throw new NotFoundException("Requested resource not found.");
    }

    return Object.fromEntries(models);
  }

  /**
   * The 0.5 `input()`: the query merged with the body (`readBody`: JSON by media type, else form fields). `body` is
   * one `readBody()` already read, so the body is parsed once; the query is parsed once here and shared with the
   * contract input of the same request (H31 #308).
   */
  public static async processData(request: HonoRequest, body?: unknown) {
    const query = readQuery(request);
    parsedQueryOf.set(request, query);
    request.input = {
      ...firstQueryValues(query),
      ...(body === undefined ? await readBody(request) : body) as Record<string, any>,
    }
    
    return request;
  }

  /**
   * The handler context of a contract route (docs/v1/http.md › Controller typing: Ctx and ControllerOf): the raw path
   * params (with the `r.bind()` models in place of their strings), and the query and body validated by the endpoint's
   * schemas (their output). `endpoint` is a read-only, non-enumerable own field, so spreading or logging the ctx
   * doesn't copy the endpoint definition.
   */
  public static async contractContext(
    { endpoint, input, formRequest }: ContractInput,
    extensions: readonly object[] = [],
    bound: Record<string, unknown> = {},
  ) {
    // The FormRequest is resolved here, after the policies, and runs inside this step: its rules after both schemas
    // passed, and the ctx is built only once they did (H10 #137)
    const form = formRequest && openFormRequest(formRequest, Request.container());
    const { query, body } = await validateInput(endpoint, input, form && ((issues) => form.messages(issues)));
    await form?.rules(input.body, body);
    // Bindings merge last: a typed middleware extension adding the same param key must not replace the model the
    // route proof promises the handler (docs/v1/http.md › Model binding)
    const merged = Object.keys(bound).length ? [...extensions, { params: bound }] : extensions;
    const ctx = this.applyExtensions({ params: input.params, query, body }, merged);
    return Object.defineProperty(ctx, 'endpoint', { value: endpoint, writable: false, enumerable: false, configurable: false });
  }

  /**
   * Merges the context keys typed middleware passed to `next(ext)` into the handler argument (docs/v1/http.md › Typed
   * middleware, H6 #117): a later middleware wins a key it also adds, and `params` is merged one level deep, as `Ctx`
   * merges it, so an extension adds a key next to the path params instead of dropping them. Own enumerable string and
   * symbol keys are copied; each is an own data property, never an assignment: an own `__proto__` key (JSON.parse,
   * `{ ['__proto__']: ... }`) then stays a field of the ctx instead of swapping its prototype, and no inherited setter
   * runs for another key.
   */
  private static applyExtensions<T extends object>(arg: T, extensions: readonly object[]): T {
    const target = arg as Record<PropertyKey, unknown>;
    for (const ext of extensions) {
      for (const key of extensionKeys(ext)) {
        const value = (ext as Record<PropertyKey, unknown>)[key];
        const params = target.params;
        const merged = key === "params" && isObject(value) && isObject(params) ? { ...params, ...value } : value;
        Object.defineProperty(target, key, { value: merged, writable: true, enumerable: true, configurable: true });
      }
    }
    return arg;
  }

  /**
   * Rejects an extension key that would replace something the route owns (docs/v1/http.md › Typed middleware ›
   * Diagnostics): `query`, `body` and `endpoint` of a contract route, whose ctx keeps the validated input and the pinned
   * endpoint, and any member of the request the handler gets on a route without a contract, a method or a data field
   * (`next({ param })` would replace `request.param`, and a custom request class may add fields).
   */
  private static checkExtension(ext: object, name: string, request: RequestSupport, contract: boolean): void {
    for (const key of extensionKeys(ext)) {
      if (contract) {
        if (typeof key === "string" && RESERVED_EXTENSION_KEYS.has(key)) {
          throw new TypeError(
            `[@laratype/http] typed middleware ${name} passed ${key} to next(): \`${key}\` is reserved on a contract route (the validated query and body, and the endpoint)`,
          );
        }
      } else if (key in request) {
        throw new TypeError(
          `[@laratype/http] typed middleware ${name} passed ${String(key)} to next(): it is a member of the 0.5 request, and the extension would replace it`,
        );
      }
    }
  }

  public static async pipeline(requestInstance: RequestSupport, pipelines: PipeLineType[], routeOption: KernelRouteParams, res: Response | (() => Response), outcome?: PipelineOutcome) {
    if(pipelines.length) {
      const pipeline = async () => {
        let index = 0;
        let error: any;
        // Interceptors wrap the handler: the handler step completes only when the whole interceptor chain returns
        const hasInterceptors = pipelines.some((step) => step.type === 'interceptors');
        // What the handler gets: the 0.5 request, or the ctx of a contract route
        let handlerArg: unknown = requestInstance;
        // The `r.bind()` models, resolved once by the bindings step and merged into the ctx params (H7 #118)
        let bound: Record<string, unknown> = {};
        // What typed middleware passed to next(ext), merged into the handler argument once the request step runs
        const extensions: object[] = [];
        const continuations: Continuation[] = [];
        const refusals = createRefusalLog();
        const next = async (arg?: any): Promise<any> => {
          const currentPipeline = pipelines[index++];
          if(isError(arg)) {
            error ??= arg;
            return arg;
          }
          if (currentPipeline) {
            const currentPipelineType = currentPipeline.type;
            if(currentPipelineType === 'bindings') {
              bound = await resolveRouteBindings(currentPipeline.input, requestInstance.param());
              return await next(arg);
            }
            if(currentPipelineType === 'request') {
              // A raised route reads its body at the START of the request step, after auth, middleware and policies
              if(currentPipeline.prepare) await currentPipeline.prepare();
              handlerArg = currentPipeline.contract
                ? await this.contractContext(currentPipeline.contract, extensions, bound)
                : this.applyExtensions(await this.processValidation(requestInstance, routeOption), extensions);
              return await next(arg);
            }
            else if(currentPipelineType === 'controller') {
              if(routeOption.controller) {
                const answer = await this.controllerKernel(routeOption.controller)(handlerArg);
                if(outcome && !hasInterceptors) outcome.handlerCompleted = true;
                return answer;
              }
              // An ad-hoc route (`r.get('/health', () => 'ok')`, H12 #139) has no contract: its handler gets the 0.5
              // request and the raw path params (no model binding), not the ctx of a contract handler
              if('handler' in routeOption) {
                const { handler } = routeOption;
                const answer = await handler(requestInstance, ContextApi.getModelBindings());
                if(outcome && !hasInterceptors) outcome.handlerCompleted = true;
                return answer;
              }
              return await next(arg);
            }
            else if(currentPipelineType === 'authorization') {
              const { ability, scopes, policy, models, checks } = currentPipeline.authorization;
              // The guard's user, never the ctx extension: a route middleware may replace `ctx.user`, but the policies
              // must run as the principal the auth capability authenticated (A2 #120, H8 #122)
              const user = ContextApi.getUser();
              const container = Request.container();
              // With no endpoint policy, at least one scope must allow explicitly: an ability(true) passes its scope
              // only, every scope falling through is the 403 (docs/v1/http.md › Authorization from the contract)
              let explicitlyAllowed = false;
              // A scope hook gets a frozen snapshot: a mutation cannot change the endpoint policy's arguments or
              // ctx.params, which keep reading the record. The record's prototype is not changed either.
              const scopeBound = Object.freeze({ ...bound });
              for (const scope of scopes) {
                const answer = await checks.check(container.make(scope), user, ability, scopeBound);
                // false from before or the ability is the 403 at once; a null check (before fell through and the
                // ability matches no method) passes the scope and continues. Anything else that is not a tagged true —
                // a bare boolean from an older @laratype/auth registered on the slot, or an unknown tag — is the 403
                // too: a denial must never become the allow of a route with no endpoint policy
                if (answer === null) continue;
                if (answer?.answer !== true) throw errors.forbidden();
                // Only a scope's before(true) is the admin bypass: it allows the request and skips the remaining inner
                // scopes and the endpoint policy. An ability(true) passes this scope only and the chain continues.
                if (answer.by === "before") return await next(arg);
                if (answer.by !== "ability") throw errors.forbidden();
                explicitlyAllowed = true;
              }
              if (policy !== undefined) {
                // The endpoint policy's arguments: the endpoint's own bound models, in path order. A binding the request
                // did not carry (an absent optional param, or a key the contract does not bind) is undefined. Read own
                // keys only: an unbound param named `constructor`, `toString` or `hasOwnProperty` must not pass an
                // Object.prototype member to the policy as if it were a bound model
                const args = models.map((key) => Object.hasOwn(bound, key) ? bound[key] : undefined);
                await checks.authorize(container.make(policy), user, ability, ...args);
                return await next(arg);
              }
              // No endpoint policy: a scope's ability(true) allows, and every scope falling through is the 403
              if (explicitlyAllowed) return await next(arg);
              throw errors.forbidden();
            }
            else if(currentPipelineType === "policies") {
              const policyHandler = currentPipeline.handler;
              const modelBindings = ContextApi.getModelBindings();

              const modelBinding = (model: any) => {
                if(typeof model === 'string') {
                  return modelBindings[model];
                }
                return model;
              }
              const modelArgs = policyHandler.args.map((arg: any) => modelBinding(arg));

              let modelPolicy = policyHandler.modelPolicy;
              if(typeof modelPolicy === 'string') {
                const registry = ModelBindingRegistry.current();
                const modelName = registry.paramModelMap?.[modelPolicy];
                if(modelName) {
                  modelPolicy = registry.models?.[modelName];
                }
              }
              
              const policy = Reflect.getMetadata(MetaDataKey.POLICY, modelPolicy);
              if(!policy) {
                throw new InternalException(`Policy not found for model ${policyHandler.modelPolicy}`);
              }
              // Constructor DI (H21 #269): the policy comes from the request's container, as the controller does
              const allowed = await policyHandler.handle(policyHandler.ability, Request.container().make(policy), ...modelArgs);
              // A policy handler allows a request explicitly: any other result, `undefined` from a custom one included,
              // answers 401 rather than running the controller
              if(allowed !== true) {
                throw new UnauthorizedException();
              }
              return await next(arg);
            }
            else if(currentPipelineType === 'typed-middleware') {
              const middleware = currentPipeline.handler;
              const name = middlewareName(middleware);
              // A second next() would run the controller a second time (H6 #117)
              return await runWithNext<unknown>({
                caller: `typed middleware ${name}`,
                refusals,
                handle: (run) => middleware.handle(requestInstance, run),
                hasError: () => error !== undefined,
                proceed: (ext, refuse) => {
                  try {
                    if(ext !== undefined) {
                      // An error or a Response is no context: the middleware meant to end the request (H59 #507)
                      const kind = unusable(ext) ?? (isError(ext) ? "an Error" : isResponse(ext) ? "a Response" : undefined);
                      if(kind !== undefined || !isObject(ext)) {
                        throw new TypeError(
                          `[@laratype/http] typed middleware ${name} passed ${kind ?? typeof ext} to next(): pass an object of context keys, or call next()`,
                          kind === "an Error" ? { cause: ext } : undefined,
                        );
                      }
                      // Snapshot before the rest of the pipeline runs: a middleware that mutates the extension after next()
                      // (or a Proxy that changes its ownKeys) must not change what the handler ctx gets (security review B)
                      let extension: object;
                      try {
                        extension = snapshotExtension(ext);
                      } catch (failure) {
                        markHandled(ext);
                        // What reading it threw can carry a value of the request: the warning does not
                        return refuse(failure, `[@laratype/http] typed middleware ${name}: reading what it passed to next() threw`);
                      }
                      // The snapshot reads `then` again: a getter can answer it with a function this time
                      if(typeof (extension as { readonly then?: unknown }).then === "function") {
                        throw new TypeError(
                          `[@laratype/http] typed middleware ${name} passed a thenable to next(): pass an object of context keys, or call next()`,
                        );
                      }
                      this.checkExtension(extension, name, requestInstance, routeOption.endpoint !== undefined);
                      extensions.push(extension);
                    }
                  } catch (failure) {
                    markHandled(ext);
                    return refuse(failure);
                  }
                  return next(arg);
                },
                continuations,
                onAnswer: (answer) => noteEarlyAnswer(outcome, answer),
              });
            }
            else if(currentPipelineType === 'interceptors') {
              // The chain wraps the handler (H11 #138): the first registered is outermost, next() runs the rest once.
              // `handlerArg` is the ctx the request step built; nothing between this step and the controller writes it.
              const chain = currentPipeline.handler;
              let at = 0;
              const run = async (): Promise<unknown> => {
                const interceptor = chain[at++];
                if(!interceptor) return await next(arg);
                const handle = interceptor.handle as unknown as (ctx: unknown, next: () => Promise<unknown>) => unknown;
                const name = interceptorName(interceptor);
                return await runWithNext<unknown>({
                  caller: `interceptor ${name}`,
                  refusals,
                  handle: (proceed) => handle(handlerArg, proceed as () => Promise<unknown>),
                  hasError: () => error !== undefined,
                  // next() takes no argument. A value that says the interceptor meant to end the request is refused, as
                  // typed middleware refuses it; any other one is ignored, so next stays a plain callback (H61 #514)
                  proceed: (value, refuse) => {
                    const kind = unusable(value) ?? (isError(value) ? "an Error" : isResponse(value) ? "a Response" : undefined);
                    if(kind === undefined) return run();
                    markHandled(value);
                    const advice = kind === "an Error" ? "call next() without it, and throw an error"
                      : kind === "a Response" ? "return it instead"
                      : kind === "a thenable" ? "await it first" : "call next() without an argument";
                    return refuse(new TypeError(
                      `[@laratype/http] interceptor ${name} passed ${kind} to next(): ${advice}`,
                      kind === "an Error" ? { cause: value } : undefined,
                    ));
                  },
                  continuations,
                });
              };
              const answer = await run();
              if(outcome) outcome.handlerCompleted = true;
              return answer;
            }
            else {
              // Constructor DI (H21 #269): the middleware comes from the request's container, as the controller does
              const middleware = Request.container().make(currentPipeline.handler);
              // A subclass that redeclares the 0.5 field (`protected previousResult!: T`) gets an own property under
              // define semantics (sauf's SWC, esbuild), which hides the request-local accessor: fail closed (H21 #269)
              if(Object.hasOwn(middleware, "previousResult")) {
                throw new InternalException(
                  `[@laratype/http] ${middleware.constructor.name} declares previousResult as a class field, which hides the request-local previous result. Fix: remove the field, use \`declare\`, or type it through Middleware<T>.`
                );
              }
              // The same instance can be mounted at more than one level (a container singleton at group and route
              // level): each run restores the value it found, so an inner run leaves no result behind for the outer
              // one to read after `next()` (H21 #269)
              const previousResult = middleware.getPreviousResult();
              middleware.setPreviousResult(arg);
              try {
                // Read ctx.res lazily only here, for the 0.5 middleware: it gets the real context Response
                const middlewareRes = typeof res === 'function' ? res() : res;
                // A middleware may call next() once per run: a second call is a TypeError (H58 #502)
                const name = currentPipeline.handler.name || "(anonymous)";
                return await runWithNext<unknown>({
                  caller: `middleware ${name}`,
                  refusals,
                  handle: (run) => middleware.handle(requestInstance, middlewareRes, run),
                  hasError: () => error !== undefined,
                  proceed: (value, refuse) => {
                    // A Response is an answer, never a value for the next step (H59 #507), and a thenable is not yet one
                    const kind = unusable(value) ?? (isResponse(value) ? "a Response" : undefined);
                    if(kind === undefined) return next(value);
                    markHandled(value);
                    const advice = kind === "a Response" ? "return it instead"
                      : kind === "a thenable" ? "await it first" : "pass a value that can be read";
                    return refuse(new TypeError(`[@laratype/http] middleware ${name} passed ${kind} to next(): ${advice}`));
                  },
                  // An error handed to a refused next() is still recorded as the answer, as a first next(error) is: one that
                  // a first call refuses (a thenable, which the pipeline would wait for, or an unreadable value) is not
                  onRefused: (value) => {
                    if(unusable(value) === undefined && isError(value)) error ??= value;
                  },
                  continuations,
                  onAnswer: (answer) => noteEarlyAnswer(outcome, answer),
                });
              } finally {
                middleware.setPreviousResult(previousResult);
              }
            }
          }
        };
        let ending: unknown = NO_ERROR;
        try {
          const result = await next();
          const answer = error ?? result;
          // An Error as the answer is thrown by handle()
          if(isError(answer)) ending = answer;
          return answer;
        } catch (failure) {
          ending = failure;
          throw failure;
        } finally {
          refusals.close(ending);
        }
      };
      return pipeline();
    }
  }

  public static async processValidation(requestInstance: RequestSupport, routeOption: KernelRouteParams) {
    // A request class that doesn't override rules() has nothing to validate: validated() keeps its default `{}`.
    // Told by the default's brand, not by prototype identity, which fails with two copies of @laratype/http (CJS, ESM)
    if(routeOption.request && (requestInstance.rules as { [DEFAULT_RULES]?: true })[DEFAULT_RULES] !== true) {
      // Only invalid input is a 422, with its field errors (#275). Anything thrown, by rules() or inside the schema (an
      // AggregateError, an ORM error, a nested parse), goes on to resolveException: a generic 500 and a server-side log
      const rules = requestInstance.rules() as StandardSchemaV1;
      if(!isStandardSchema(rules)) {
        throw new TypeError(`${requestInstance.constructor.name}.rules() must return a Standard Schema (zod 4.6.6+, valibot, ...)`);
      }
      // The contract's adapter runs a zod schema once (safeParseAsync); the 422 lists `{ path, message }` only. The
      // scrubber gets the same object the schema validated, so an issue's path resolves to the submitted value (H31 #308)
      const input = requestInstance.all();
      const result = await validate(rules, input);
      if(!result.ok) {
        const budget = createReadBudget();
        throw new ValidationException({
          errors: result.issues.map((issue) => publicIssue(issue, input, budget)),
        })
      }
      requestInstance.validated = () => result.value
    }

    return requestInstance
  }
  
  public static handle (routeOption: KernelRouteParams) {
    const { endpoint } = routeOption;
    // A contract route validates its endpoint's schemas: the rules() of a request class would be skipped silently
    if(endpoint && routeOption.request) {
      throw new TypeError(`${routeOption.name ?? routeOption.path}: a contract route validates its endpoint's query and body schemas, so it takes no request class (${routeOption.request.name}). Fix: mount a FormRequest with r.request() in the endpoints callback`);
    }
    return async (ctx: Context) => {
      const routeLimit = routeOption.bodyLimit;
      // A route that raises any body kind above the app cap defers its read to the request step, after the auth guard,
      // route middleware and policies (docs/v1/http.md › Default body limit › Per-route body limit)
      const deferred = routeLimit !== undefined && routeRaisesBodyLimit(routeLimit);
      let body: unknown;
      if (!deferred) {
        // A lowering route keeps the early read, measured against its own cap (equal to the smaller one); a route
        // without an override reads under the app caps
        body = await readBody(ctx.req, routeLimit === undefined ? undefined : { route: routeLimit, mode: "route" });
      }
      const requestInstance = await this.processData(ctx.req, deferred ? {} : body);
      // A contract route's raw input: Hono builds a new params object per call; the query is the one `processData`
      // parsed, so a contract route parses the URL once (H31 #308)
      const contract = endpoint && { endpoint, formRequest: routeOption.formRequest, input: { params: ctx.req.param(), query: endpoint.def.query && parsedQueryOf.get(ctx.req), body } };
      const transformedRequest = this.transformRequest(requestInstance, routeOption);
      const deferredRead = deferred && routeLimit !== undefined
        ? registerDeferredBodyRead(ctx.req, routeLimit, () => readBody(ctx.req, { route: routeLimit, mode: "min" }))
        : undefined;
      // For request.ip() (A5 #288, H30 #299). Non-enumerable, so logging or serializing the request doesn't copy the
      // Hono context, and the adapter's getConnInfo still reads the request's own context
      Object.defineProperty(transformedRequest, HONO_CONTEXT, { value: ctx, writable: false, enumerable: false, configurable: true });
      // The endpoint (#105) is also a read-only, non-enumerable field of the request, for middleware. A contract route
      // takes no request class, so the request has no own `endpoint` to clash with
      if(endpoint) {
        Object.defineProperty(transformedRequest, 'endpoint', { value: endpoint, writable: false, enumerable: false, configurable: false });
      }
      // Route.api routes get the raw path params: their model binding is r.bind (H7 #118), never a 0.5 lookup that
      // could run a query or answer an undeclared 404
      const res = routeOption.modelBinding === false
        ? { ...transformedRequest.param() }
        : await this.queryFromModelBinding(this.explicitModelBinding(transformedRequest));

      return ContextApi.run({
        request: transformedRequest,
        user: undefined,
        modelBindings: res,
        container: (ctx.get as (key: string) => Container | undefined)(CONTAINER),
      }, async () => {

        const pipelines: PipeLineType[] = [];
        if(routeOption.middleware?.length) {
          // Order is the route's: a 0.5 class, or a typed middleware whose next(ext) extends the handler ctx (H6 #117)
          pipelines.push(...routeOption.middleware.map(m => isTypedMiddleware(m)
            ? { type: 'typed-middleware' as const, handler: m }
            : { type: 'middleware' as const, handler: m }));
        }
        // After the route middleware and before the policies: a 404 here means the policy never runs (H7 #118)
        if((routeOption.bindings && Object.keys(routeOption.bindings).length) || routeOption.implicitBindings?.length) {
          pipelines.push({
            type: 'bindings' as const,
            input: {
              explicit: routeOption.bindings ?? {},
              implicit: routeOption.implicitBindings ?? [],
              scoped: routeOption.scopedBindings === true,
              path: routeOption.path,
            },
          });
        }
        // The contract policies run on the models the bindings step resolved, before the query/body validation: a 403
        // must come before a 422 and neither may leak a resource (H8 #122)
        if(routeOption.authorization) {
          pipelines.push({ type: 'authorization' as const, authorization: routeOption.authorization });
        }
        if(routeOption.can?.length) {
          pipelines.push(...routeOption.can.map(c => ({ type: 'policies' as const, handler: c })));
        }
        const prepare = deferredRead && (async () => {
          // At the START of the request step, check whether Hono's body cache is already filled. A body cached by then,
          // or a read started earlier from elsewhere (a route middleware's `request.all()`), is measured against the
          // smaller of the route's and the app's cap; only this step's own read uses the route cap as it is.
          const cached = hasCachedBody(ctx.req);
          const pending = deferredRead.pending();
          const result = pending !== undefined
            ? await pending
            : cached
              ? await deferredRead.startMin()
              : await readBody(ctx.req, { route: deferredRead.route, mode: "route" });
          clearDeferredBodyRead(ctx.req);
          const query = parsedQueryOf.get(ctx.req) ?? readQuery(ctx.req);
          ctx.req.input = { ...firstQueryValues(query), ...(result as Record<string, any>) };
          if (contract) contract.input.body = result;
        });
        pipelines.push({ type: 'request' as const, handler: transformedRequest, contract, ...(prepare ? { prepare } : {}) });
        // After validation and bindings, before the handler (H11 #138): a cache hit still validates the request
        if(routeOption.endpoint && routeOption.interceptors?.length) {
          pipelines.push({ type: 'interceptors' as const, handler: routeOption.interceptors });
        }
        pipelines.push({ type: 'controller' as const, handler: 'controller' });

        try {
          const outcome: PipelineOutcome = {};
          // A getter so a route without a 0.5 middleware does not initialize Hono's response store: a native Response
          // can then be assigned by Hono as it is, without rebuilding (or materializing its lightweight class)
          const pipelineResult = await this.pipeline(transformedRequest, pipelines, routeOption, () => ctx.res, outcome);
          if(isError(pipelineResult)) {
            throw pipelineResult;
          }
          // `await`ed inside the try: a contract response resolution that rejects (a `JsonResource` whose `toJson()`
          // throws) is a route error too, and must be checked, not escape the catch as a rejected promise
          return routeOption.endpoint
            ? await resolveContractResponse(
              ctx,
              pipelineResult,
              routeOption.endpoint,
              routeOption.name ?? routeOption.path,
              // A middleware's answer from before the handler step completed stays its own, however late the rest ends
              outcome.handlerCompleted === true && !outcome.earlyAnswers?.has(pipelineResult as object),
            )
            : ResponseKernel.resolveResponse(ctx, pipelineResult, routeOption);
        }
        catch (error) {
          // A route's thrown error must be declared on its endpoint (docs/v1/http.md › Undeclared-error check, X3 #157):
          // dev logs it, test answers the generic 500, production skips the check and the error is rethrown untouched
          checkUndeclaredError(error, routeOption);
          throw error;
        }
      });
    }
  }

  public resolveRequest(request: Context) {
    console.log(`${request.req.method} - ${request.req.url}`);
  }

  /** Disposals `boot()` started that have not settled yet; `settled()` awaits them. */
  protected readonly disposals = new Set<Promise<void>>();

  /**
   * Fresh route bindings per app boot (an HMR restart boots again): they do not outlive the previous app. Cleared in
   * `register()`, which runs before the app providers' (bootstrap lists RequestKernel first), so a `Route.bind()` from
   * an app provider's `register()` or `boot()` is kept. Only the bindings are cleared: the models and the param map
   * `DatabaseServiceProvider` fills stay.
   */
  public register(): void {
    this.app.make(ModelBindingRegistry).bindings = {};
  }

  public boot(): void {
    // A config load that ran before this package was imported left no compiled trust list (H35 #320 round 1): validate
    // it here, the http boot that always follows the config load, so an invalid http.trustProxy fails the boot
    ensureTrustProxy();
    // First, before the routes are mounted (an app provider's boot) and before the request scope: a preflight is
    // answered before routing and before the body read, and the headers Hono sets before next() reach error responses
    mountCors(this.apps);
    this.apps.use(async (ctx, next) => {
      // One request scope per request (D6 #112): request-scoped values are built in it and disposed once the handler
      // settles, without holding the response back: a slow or hung disposer must not delay or hang the response
      const scope = this.app.createRequestScope();
      (ctx.set as (key: string, value: Container) => void)(CONTAINER, scope);
      try {
        this.resolveRequest(ctx);
        return await next();
      } finally {
        this.disposeRequestScope(scope, ctx);
      }
    });
  }

  /**
   * @internal For tests only: resolves once every disposal this kernel started so far has settled, so a dispose test
   * doesn't depend on timing. Call it once the response has resolved: the middleware starts the disposal before it
   * returns, so a call earlier sees no disposal to wait for. A disposer that never settles keeps it pending, like the
   * request's own work.
   */
  public async settled(): Promise<void> {
    while (this.disposals.size) await Promise.all(this.disposals);
  }

  /**
   * The response is already resolved when this runs, so it is started, never awaited, and a failed disposal is logged
   * once, never turned into an error response. The rejection is handled on the promise itself, so it is never unhandled.
   */
  protected disposeRequestScope(scope: Container, ctx: Context): void {
    // Read before the disposal starts: the catch closure keeps only this line alive, not the whole context, while a
    // disposer hangs
    const label = `${ctx.req.method} ${loggablePath(ctx.req.path)}`;
    const disposal = scope.dispose().catch((error: unknown) => {
      console.error(`[@laratype/http] ${label}: disposing the request scope failed`, error);
    });
    this.disposals.add(disposal);
    // Dropped once settled, so `settled()` waits on the right ones and only running disposals stay in the set
    void disposal.then(() => this.disposals.delete(disposal));
  }
}
