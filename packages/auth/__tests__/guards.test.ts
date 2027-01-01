// A4 #151: guards resolved from the app container, booted like `sauf dev` with the auth flows of examples/basic
import 'reflect-metadata'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import dotenv from 'dotenv'
import jsonwebtoken from 'jsonwebtoken'
import LocalStrategy from 'passport-local'
import { config, Container, depsRegistry, Facade } from '@laratype/core'
import { bootProviders, ConfigLoadServiceProvider, ContextApi, EnvLoadServiceProvider, HTTP_APP, Hash, InternalException, ModelBindingRegistry, ServiceProvider, setAppManifest, type AppManifest, type LaratypeConfig } from '@laratype/support'
import { Controller, Middleware, RequestKernel, ResponseKernel, type Request } from '@laratype/http'
import { AUTH_CONFIG, Auth, AuthGuard, AuthManager, AuthVerification, PASSPORT, Passport, PassportGuard, PassportServiceProvider, PassportStrategy, TokenGuard } from '../src'

const passwordColumn = { propertyPath: 'password', isSelect: false }
const repository = {
  metadata: {
    primaryColumns: [{ propertyName: 'id' }],
    columns: [
      { propertyName: 'id', propertyPath: 'id', relationMetadata: undefined, embeddedMetadata: undefined, type: Number },
      { propertyName: 'email', propertyPath: 'email', relationMetadata: undefined, embeddedMetadata: undefined, type: String },
      { propertyName: 'password', propertyPath: 'password', relationMetadata: undefined, embeddedMetadata: undefined, type: String, isSelect: false },
    ],
    relations: [],
    embeddeds: [],
    getEntityIdMap: (row: { id?: unknown } | null | undefined) =>
      row && row.id !== undefined ? { id: row.id } : undefined,
    findColumnWithPropertyName: (name: string) => (name === 'password' ? passwordColumn : undefined),
  },
}

/** The model statics the test models share: rows, the password-column repository and the query of `attempt()`. */
class ModelFixture {
  id!: number
  email!: string
  static rows: ModelFixture[] = []
  static getRepository = () => repository
  static async findOneBy(fields: Record<string, unknown>) {
    return this.rows.find(row => Object.entries(fields).every(([key, value]) => (row as any)[key] === value)) ?? null
  }
  /** The password column is { select: false }: the login adds it to the select, then reads it off the row. */
  static createQueryBuilder(this: typeof ModelFixture, alias: string) {
    let where: Record<string, unknown> = {}
    const Model = this
    const query = {
      alias,
      where: (value: Record<string, unknown>) => { where = value; return query },
      andWhere: (sql: string, parameters: Record<string, unknown> = {}) => {
        const match = /\.`?([^`.]+)`? = :(\w+)/.exec(sql)
        if (match) where[match[1]!] = parameters[match[2]!]
        return query
      },
      addSelect: (_: string) => query,
      getOne: async () => {
        // A typeorm entity, so issueToken() finds the model by the constructor name
        const row = Model.rows.find(row => Object.entries(where).every(([key, value]) => (row as any)[key] === value))
        return row ? Object.assign(new Model(), row) : null
      },
    }
    return query
  }
}

// Two separate models, as examples/basic: an Admin is not a User (A6 #358)
class User extends ModelFixture {
  static override rows: User[] = []
}

class Admin extends ModelFixture {
  static override rows: Admin[] = []
}

const tokenRepository = {
  metadata: {
    primaryColumns: [{ propertyName: 'id' }],
    getEntityIdMap: (row: { id?: unknown }) => (row.id === undefined ? undefined : { id: row.id }),
    findColumnWithPropertyPath: (name: string) => ({ propertyPath: name, isUpdate: true }),
  },
}

/** The PersonalAccessToken model: a token must have a live record. */
class PersonalAccessToken {
  static rows: any[] = []
  static insert = vi.fn(async (row: any) => { PersonalAccessToken.rows.push({ id: PersonalAccessToken.rows.length + 1, ...row }) })
  /** verify() writes the used record through the repository */
  static update = vi.fn(async (_key: { id: number }, _values: Record<string, unknown>) => {})
  static getRepository = () => ({ ...tokenRepository, update: PersonalAccessToken.update })
  static createQueryBuilder = () => {
    let params: { token: string, expires_at: Date }
    const query = {
      where: (_: string, values: typeof params) => { params = values; return query },
      getOne: async () => PersonalAccessToken.rows.find(row => row.token === params.token && row.expires_at > params.expires_at) ?? null,
    }
    return query
  }
}

const make = <T extends ModelFixture>(Model: { new(): T, rows: T[] }, id: number, email: string) => {
  const row = Object.assign(new Model(), { id, email, password: Hash.make('secret') })
  Model.rows.push(row)
  return row
}

const local = { strategyName: 'local', strategy: PassportStrategy.make(LocalStrategy), options: { usernameField: 'email', passwordField: 'password' } }

/** The app key of the tests. */
const KEY = 'a4-test-key'

// examples/basic/app/config/auth.ts, without the google guard (it needs network)
const authConfig = {
  default: { guard: 'web' },
  guards: {
    web: { ...local, provider: User, verification: 'jwt' },
    admin: { ...local, provider: Admin, verification: 'jwt' },
    api: { provider: User, verification: 'jwt' },
  },
} satisfies LaratypeConfig.Auth

const entry = (name: string, value: unknown) => ({ name, path: `app/${name}.ts`, load: async () => ({ default: value }) })

const manifest = (withTokenModel = true, auth: LaratypeConfig.Auth = authConfig): AppManifest => ({
  configs: [entry('auth', auth)],
  models: withTokenModel ? [entry('PersonalAccessToken', PersonalAccessToken)] : [],
  routes: [], commands: [], migrations: [], seeders: [], factories: [], modules: [], lang: [],
})

class LocalAuthentication extends Middleware {
  async handle(_: Request, res: any, next: any) {
    return (await Passport.authenticate('web', {}))(res, next)
  }
}

class AdminLocalAuthentication extends Middleware {
  async handle(_: Request, res: any, next: any) {
    return (await Passport.authenticate('admin', {}))(res, next)
  }
}

class CallbackAuthentication extends Middleware {
  async handle(_: Request, res: any, next: any) {
    // passport's (strategy, callback) form: the second argument is the callback, not options
    return (await Passport.authenticate('web', (user: any) => ({ callbackUser: user?.email })))(res, next)
  }
}

// The controllers of examples/basic: LoginController, AdminLoginController, UserController.me
class LoginController extends Controller {
  async login() {
    const authenticated = Auth.user<any>()
    if (!authenticated) return { user: null }
    return { user: authenticated.getUser(), token: await authenticated.generateToken({ name: 'Default Token', abilities: '*' }) }
  }

  async manualLogin(request: Request) {
    const attempt = await Auth.guard<any>('web').attempt(request.all())
    if (!attempt) return { user: null }
    return { user: attempt.getUser(), token: await attempt.generateToken({ name: 'Default Token', abilities: '*' }) }
  }

  async adminLogin() {
    // No guard name: Auth.user() must bind the guard AdminLocalAuthentication authenticated with (A6 #335)
    const authenticated = Auth.user<any>()
    if (!authenticated) return { user: null }
    return { user: authenticated.getUser(), token: await authenticated.generateToken({ name: 'Default Token', abilities: '*' }) }
  }

  async adminRelogin() {
    const authenticated = Auth.user<any>()
    if (!authenticated) return { user: null }
    const relogged = Auth.login<any>(authenticated.getUser())
    return { user: relogged.getUser(), token: await relogged.generateToken({ name: 'Default Token', abilities: '*' }) }
  }

  me() {
    return { user: ContextApi.getUser() }
  }
}

const boot = async (withTokenModel = true, auth: LaratypeConfig.Auth = authConfig) => {
  setAppManifest(manifest(withTokenModel, auth))
  const container = new Container({ deps: depsRegistry })
  const app = new Hono()
  container.instance(HTTP_APP, app)
  // The TypeORM entities `DatabaseServiceProvider` registers, for TokenGuard's tokenable_type lookup (D7 #114)
  const registry = new ModelBindingRegistry()
  registry.models = { User, Admin, PersonalAccessToken }
  container.instance(ModelBindingRegistry, registry)
  await bootProviders(container, [RequestKernel, PassportServiceProvider, ResponseKernel])
  app.post('/login', RequestKernel.handle({ method: 'post', path: '/login', controller: [LoginController, 'login'], middleware: [LocalAuthentication] }))
  app.post('/login/callback', RequestKernel.handle({ method: 'post', path: '/login/callback', controller: [LoginController, 'login'], middleware: [CallbackAuthentication] }))
  app.post('/login/manual', RequestKernel.handle({ method: 'post', path: '/login/manual', controller: [LoginController, 'manualLogin'] }))
  app.post('/admin/login', RequestKernel.handle({ method: 'post', path: '/admin/login', controller: [LoginController, 'adminLogin'], middleware: [AdminLocalAuthentication] }))
  app.post('/admin/login/again', RequestKernel.handle({ method: 'post', path: '/admin/login/again', controller: [LoginController, 'adminRelogin'], middleware: [AdminLocalAuthentication] }))
  app.get('/me', RequestKernel.handle({ method: 'get', path: '/me', controller: [LoginController, 'me'], middleware: [AuthGuard] }))
  return { app, container }
}

const post = (app: Hono, path: string, body: unknown) =>
  app.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

const me = (app: Hono, token: string) => app.request('/me', { headers: { Authorization: `Bearer ${token}` } })

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  globalThis.__laratype_config = { key: KEY }
  User.rows = []
  Admin.rows = []
  PersonalAccessToken.rows = []
  PersonalAccessToken.update.mockClear()
})

afterEach(() => {
  vi.restoreAllMocks()
  // bootProviders() makes its container the facade application when none is set: don't leak it into the next test
  Facade.setFacadeApplication(undefined)
})

afterAll(() => {
  delete (globalThis as any).__laratype_manifest
  delete (globalThis as any).__laratype_config
  delete (globalThis as any).__laratype_configs
})

describe('PassportServiceProvider', () => {
  /** Clears env keys for one test and returns the restore, so an inherited value never makes a load look applied. */
  const isolateEnv = (...names: string[]) => {
    const saved = Object.fromEntries(names.map(name => [name, process.env[name]]))
    for (const name of names) delete process.env[name]
    return () => {
      for (const name of names) {
        if (saved[name] === undefined) delete process.env[name]
        else process.env[name] = saved[name]
      }
    }
  }

  it('binds AUTH_CONFIG and an AuthManager singleton', async () => {
    const { container } = await boot()
    expect(container.make(AUTH_CONFIG)).toBe(authConfig)
    expect(container.make(AuthManager)).toBe(container.make(AuthManager))
    expect(container.make(AuthManager).config).toBe(authConfig)
  })

  it('loads the env file before app/config/auth.ts', async () => {
    const restoreEnv = isolateEnv('A4_AUTH_ENV')
    const dir = mkdtempSync(join(tmpdir(), 'laratype-auth-env-'))
    writeFileSync(join(dir, '.env'), 'A4_AUTH_ENV=loaded\n')
    vi.spyOn(process, 'cwd').mockReturnValue(dir)
    try {
      let seen: string | undefined
      setAppManifest({
        ...manifest(),
        configs: [{
          name: 'auth',
          path: 'app/config/auth.ts',
          load: async () => {
            seen = process.env.A4_AUTH_ENV
            return { default: authConfig }
          },
        }, entry('config', { name: 'app' })],
      })
      const container = new Container({ deps: depsRegistry })
      await bootProviders(container, [EnvLoadServiceProvider, ConfigLoadServiceProvider, PassportServiceProvider])
      expect(seen).toBe('loaded')
    }
    finally {
      restoreEnv()
      delete (globalThis as any).__laratype_env_file
      delete (globalThis as any).__laratype_configs
      delete (globalThis as any).__laratype_config
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('loads the env file itself when a provider list puts PassportServiceProvider first', async () => {
    const restoreEnv = isolateEnv('A7_AUTH_ENV_ORDER')
    const dir = mkdtempSync(join(tmpdir(), 'laratype-auth-env-'))
    writeFileSync(join(dir, '.env'), 'A7_AUTH_ENV_ORDER=loaded\n')
    vi.spyOn(process, 'cwd').mockReturnValue(dir)
    const load = vi.spyOn(dotenv, 'configDotenv')
    try {
      let seen: string | undefined
      setAppManifest({
        ...manifest(),
        configs: [{
          name: 'auth',
          path: 'app/config/auth.ts',
          load: async () => {
            seen = process.env.A7_AUTH_ENV_ORDER
            return { default: authConfig }
          },
        }],
      })
      const container = new Container({ deps: depsRegistry })
      // The reverse of the kernel's order: PassportServiceProvider reads app/config/auth.ts before EnvLoadServiceProvider
      // registers, so it must load the env file itself (A7 #338 round 1)
      await bootProviders(container, [PassportServiceProvider, EnvLoadServiceProvider])
      expect(seen).toBe('loaded')
      // ... and EnvLoadServiceProvider's register() is the idempotent second call
      expect(load).toHaveBeenCalledOnce()
    }
    finally {
      restoreEnv()
      delete (globalThis as any).__laratype_env_file
      delete (globalThis as any).__laratype_configs
      delete (globalThis as any).__laratype_config
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('loads the env file once, in EnvLoadServiceProvider.register(), before every register()', async () => {
    const restoreEnv = isolateEnv('A7_AUTH_ENV')
    const dir = mkdtempSync(join(tmpdir(), 'laratype-auth-env-'))
    writeFileSync(join(dir, '.env'), 'A7_AUTH_ENV=loaded\n')
    vi.spyOn(process, 'cwd').mockReturnValue(dir)
    const load = vi.spyOn(dotenv, 'configDotenv')
    try {
      // A provider later in the list still sees the value: EnvLoadServiceProvider.register() runs first, and
      // bootProviders() awaits each register() before the next one (D4)
      let seen: string | undefined
      class Probe extends ServiceProvider {
        register() { seen = process.env.A7_AUTH_ENV }
      }
      setAppManifest(manifest())
      const container = new Container({ deps: depsRegistry })
      await bootProviders(container, [EnvLoadServiceProvider, Probe, PassportServiceProvider])
      expect(seen).toBe('loaded')
      // PassportServiceProvider.register() no longer loads it a second time (A7 #338)
      expect(load).toHaveBeenCalledOnce()
    }
    finally {
      restoreEnv()
      delete (globalThis as any).__laratype_env_file
      delete (globalThis as any).__laratype_configs
      delete (globalThis as any).__laratype_config
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("binds app/config/auth.ts before K1's config store fills config('auth')", async () => {
    setAppManifest({ ...manifest(), configs: [entry('auth', authConfig), entry('config', { name: 'app' })] })
    try {
      // Every register() runs before any boot(), so at this point ConfigLoadServiceProvider has not run
      expect(() => config('auth')).toThrow('ran before the configs were loaded')
      const container = new Container({ deps: depsRegistry })
      await bootProviders(container, [EnvLoadServiceProvider, ConfigLoadServiceProvider, PassportServiceProvider])
      // ... and both hold the one auth config once auth.ts is evaluated
      expect(container.make(AUTH_CONFIG)).toBe(authConfig)
      expect(config('auth')).toBe(authConfig)
    }
    finally {
      delete (globalThis as any).__laratype_configs
      delete (globalThis as any).__laratype_config
    }
  })

  /** The app's passport instance, with the private `_strategy()` the assertions read. */
  const passportOf = (container: Container) => container.make(PASSPORT) as unknown as {
    _strategy(name: string): unknown
    unuse(name: string): unknown
  }

  it('registers the strategy of each passport guard under its name on the app instance', async () => {
    const { container } = await boot()
    const instance = passportOf(container)
    expect(instance._strategy('web')).toBeDefined()
    expect(instance._strategy('admin')).toBeDefined()
    // A guard without a strategy is a TokenGuard: passport has nothing under its name
    expect(instance._strategy('api')).toBeUndefined()
    // The module-global stays empty: strategies no longer leak out of the app (A7 #338)
    expect((Passport.passport as unknown as ReturnType<typeof passportOf>)._strategy('web')).toBeUndefined()
  })

  it('unregisters the strategies this boot added from its own instance in down()', async () => {
    setAppManifest(manifest())
    const container = new Container({ deps: depsRegistry })
    container.instance(HTTP_APP, new Hono())
    const cleanups = await bootProviders(container, [PassportServiceProvider])
    const instance = passportOf(container)
    const unuse = vi.spyOn(instance, 'unuse')

    await Promise.all(cleanups.map((down) => down()))

    // A dev restart or a second test boot starts from this app's defaults, not the previous credentials
    expect(unuse.mock.calls.map(([name]) => name)).toEqual(['web', 'admin'])
    expect(instance._strategy('web')).toBeUndefined()
    expect(instance._strategy('admin')).toBeUndefined()

    // down() clears its list, so calling the cleanup again unregisters nothing
    await Promise.all(cleanups.map((down) => down()))
    expect(unuse).toHaveBeenCalledTimes(2)
  })

  it('keeps two apps in one process apart, with a guard removed from one config absent there', async () => {
    const first = await boot()
    // The same guard name with another provider, and no admin: the earlier boot must not decide this app's strategies
    const second = await boot(true, {
      default: { guard: 'web' },
      guards: { web: { ...local, provider: Admin, verification: 'jwt' } },
    })
    const firstPassport = passportOf(first.container)
    const secondPassport = passportOf(second.container)

    expect(firstPassport).not.toBe(secondPassport)
    expect(firstPassport._strategy('web')).toBeDefined()
    expect(secondPassport._strategy('web')).toBeDefined()
    expect(firstPassport._strategy('web')).not.toBe(secondPassport._strategy('web'))
    // admin was removed from the second app's config: its instance never got it, and the first's kept it
    expect(firstPassport._strategy('admin')).toBeDefined()
    expect(secondPassport._strategy('admin')).toBeUndefined()

    // Each app logs in through its own "web" strategy: if the second boot replaced it, the first app's User login
    // would look the user up in Admin
    make(User, 1, 'ada@example.com')
    make(Admin, 2, 'root@example.com')
    const userLogin = await post(first.app, '/login', { email: 'ada@example.com', password: 'secret' })
    expect((await userLogin.json()).user).toMatchObject({ id: 1, email: 'ada@example.com' })
    const adminLogin = await post(second.app, '/login', { email: 'root@example.com', password: 'secret' })
    expect((await adminLogin.json()).user).toMatchObject({ id: 2, email: 'root@example.com' })
  })

  it('boots the same app twice: the second boot gets its own instance, and the first down() leaves it alone', async () => {
    setAppManifest(manifest())
    const container = new Container({ deps: depsRegistry })
    container.instance(HTTP_APP, new Hono())
    const firstCleanups = await bootProviders(container, [PassportServiceProvider])
    const first = passportOf(container)
    const secondCleanups = await bootProviders(container, [PassportServiceProvider])
    const second = passportOf(container)

    expect(second).not.toBe(first)
    expect(second._strategy('web')).toBeDefined()

    // A dev restart runs the previous boot's down(): it removes that boot's strategies only
    await Promise.all(firstCleanups.map((down) => down()))
    expect(first._strategy('web')).toBeUndefined()
    expect(second._strategy('web')).toBeDefined()
    expect(second._strategy('admin')).toBeDefined()

    await Promise.all(secondCleanups.map((down) => down()))
    expect(second._strategy('web')).toBeUndefined()
  })

  it('registers only own guards: a key inherited through the guards prototype is not a guard', async () => {
    // AuthManager.guard() already treats an inherited key as undefined; the boot loop must not fail on it
    const guards = Object.assign(
      Object.create({ inherited: { ...local, provider: User, verification: 'jwt' } }),
      { web: { ...local, provider: User, verification: 'jwt' } },
    ) as LaratypeConfig.Auth['guards']
    const { container } = await boot(true, { default: { guard: 'web' }, guards })
    const instance = passportOf(container)
    expect(instance._strategy('web')).toBeDefined()
    expect(instance._strategy('inherited')).toBeUndefined()
  })

  it('fails the boot without app/config/auth.ts', async () => {
    setAppManifest({ ...manifest(), configs: [] })
    const container = new Container({ deps: depsRegistry })
    await expect(bootProviders(container, [PassportServiceProvider])).rejects.toThrow('app/config/auth.ts not found')
  })

  it('binds AUTH_CONFIG and AuthManager before every provider boot()', async () => {
    setAppManifest(manifest())
    const container = new Container({ deps: depsRegistry })
    container.instance(HTTP_APP, new Hono())
    let seen: unknown[] = []
    class Probe extends ServiceProvider {
      boot() { seen = [this.app.make(AUTH_CONFIG), this.app.make(AuthManager)] }
    }
    await bootProviders(container, [PassportServiceProvider, Probe])
    expect(seen).toEqual([authConfig, container.make(AuthManager)])
  })
})

describe('module-global strategies (A7 #338 round 1)', () => {
  afterEach(() => {
    // The module-global is shared by every boot in the process: leave no 0.5 strategy behind
    for (const name of ['github', 'web']) Passport.passport.unuse(name)
  })

  it('runs a strategy registered only on the module-global', async () => {
    class GithubStrategy {
      authenticate(this: any) { this.success({ id: 42, provider: 'github' }) }
    }
    class GlobalAuthentication extends Middleware {
      async handle(_: Request, res: any, next: any) {
        return (await Passport.authenticate('github', {}))(res, next)
      }
    }
    // A 0.5-style provider registers its strategy directly on the global export
    Passport.passport.use('github', new GithubStrategy() as any)
    const { app } = await boot()
    app.get('/global', RequestKernel.handle({ method: 'get', path: '/global', controller: [LoginController, 'me'], middleware: [GlobalAuthentication] }))

    const response = await app.request('/global')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ user: { id: 42, provider: 'github' } })
  })

  it('runs the app guard strategy over a same-named module-global one', async () => {
    const globalRan = vi.fn()
    class GlobalWeb {
      authenticate(this: any) { globalRan(); this.success({ id: 99 }) }
    }
    Passport.passport.use('web', new GlobalWeb() as any)
    const { app } = await boot()
    make(User, 1, 'ada@example.com')

    const login = await post(app, '/login', { email: 'ada@example.com', password: 'secret' })
    expect((await login.json()).user).toMatchObject({ id: 1, email: 'ada@example.com' })
    // The app instance has "web": the module-global's same-named strategy never runs
    expect(globalRan).not.toHaveBeenCalled()
  })

  it('runs a Strategy object passed directly on the app instance', async () => {
    class DirectStrategy {
      name = 'direct'
      authenticate(this: any) { this.success({ id: 7 }) }
    }
    const direct = new DirectStrategy()
    class DirectAuthentication extends Middleware {
      async handle(_: Request, res: any, next: any) {
        return (await Passport.authenticate(direct as any, {}))(res, next)
      }
    }
    const { app } = await boot()
    app.get('/direct', RequestKernel.handle({ method: 'get', path: '/direct', controller: [LoginController, 'me'], middleware: [DirectAuthentication] }))

    expect(await (await app.request('/direct')).json()).toEqual({ user: { id: 7 } })
    // A direct Strategy object gets a per-request child too, never the callbacks themselves
    expect(Object.prototype.hasOwnProperty.call(direct, 'success')).toBe(false)
  })
})

describe('passport middleware (A7 #338 round 2)', () => {
  /** The parts of a Hono request `Passport.authenticate()` reads (`getHttpRequest()`). */
  const requestOf = (body: Record<string, unknown>) => ({
    method: () => 'POST',
    headers: () => ({}),
    query: () => ({}),
    all: () => body,
    protocol: () => 'http:',
  }) as unknown as Request

  /** Runs one `Passport.authenticate()` call in its own request store, the way a request does. */
  const run = (
    container: Container,
    strategy: string | string[] | any,
    body: Record<string, unknown> = {},
    options: any = {},
  ) => ContextApi.run(
    { request: requestOf(body), user: undefined, modelBindings: {}, container } as any,
    async () => {
      const nextCalls: unknown[] = []
      // The pipeline's rule: an `Error` is the error path; anything else means the handler ran
      let handlerRan = false
      const next = (value?: unknown) => {
        nextCalls.push(value)
        if (value instanceof Error) return value
        handlerRan = true
        return { user: ContextApi.getUser(), next: value }
      }
      const middleware = await Passport.authenticate(strategy, options)
      const result = await (middleware as any)({} as any, next)
      return { result, nextCalls, handlerRan }
    },
  ) as unknown as Promise<{ result: any, nextCalls: unknown[], handlerRan: boolean }> // ContextApi.run is typed void and returns the callback's value

  /** Fails after `ms` instead of hanging the suite when a request never settles. */
  const within = <T>(promise: Promise<T>, ms = 1000) => new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`did not settle within ${ms} ms`)), ms)
    promise.then(
      (value) => { clearTimeout(timer); resolve(value) },
      (error) => { clearTimeout(timer); reject(error) },
    )
  })

  it('gives each overlapping request its own strategy callbacks', async () => {
    const { container } = await boot()
    const strategy = new (class DelayedStrategy {
      name = 'delayed'
      validDelay = 50
      badDelay = 100
      authenticate(this: any, req: any) {
        const { email, password } = req.body
        const valid = password === 'secret'
        setTimeout(() => {
          if (valid) this.success({ email })
          else this.fail({ message: 'bad credentials' })
        }, valid ? this.validDelay : this.badDelay)
      }
    })()
    ;(container.make(PASSPORT) as any).use('delayed', strategy)

    // The security probe's shape: a valid request and a bad one in flight together, in both settlement orders
    const probe = async (validDelay: number, badDelay: number) => {
      strategy.validDelay = validDelay
      strategy.badDelay = badDelay
      const [victim, attacker] = await Promise.all([
        run(container, 'delayed', { email: 'victim@example.com', password: 'secret' }),
        run(container, 'delayed', { email: 'attacker@example.com', password: 'wrong' }),
      ])
      // Each handler sees its own user; the failing request never reaches the handler
      expect(victim.result.user).toMatchObject({ email: 'victim@example.com' })
      expect(attacker.result).toEqual({ challenge: { message: 'bad credentials' } })
      expect(attacker.nextCalls).toEqual([])
    }
    await probe(50, 100)
    await probe(100, 50)

    // The registered instance never got a request's callbacks
    expect(Object.prototype.hasOwnProperty.call(strategy, 'success')).toBe(false)
  })

  it('settles once when a strategy calls back more than once', async () => {
    const { container } = await boot()
    ;(container.make(PASSPORT) as any).use('twice', {
      authenticate(this: any) {
        this.success({ id: 1 })
        this.success({ id: 2 })
        this.fail({ message: 'late' })
        this.pass()
      },
    })
    const { result, nextCalls } = await run(container, 'twice')
    expect(result.user).toMatchObject({ id: 1 })
    expect(nextCalls).toHaveLength(1)
  })

  it('passes without logging a user in', async () => {
    const { container } = await boot()
    ;(container.make(PASSPORT) as any).use('passing', { authenticate(this: any) { this.pass() } })
    const { result, nextCalls } = await run(container, 'passing')
    expect(nextCalls).toHaveLength(1)
    expect(result.user).toBeUndefined()
  })

  it('fails a synchronous strategy throw instead of hanging', async () => {
    const { container } = await boot()
    ;(container.make(PASSPORT) as any).use('throwing', {
      authenticate() { throw new Error('strategy boom') },
    })
    const { nextCalls } = await run(container, 'throwing')
    expect(nextCalls).toHaveLength(1)
    expect(nextCalls[0]).toBeInstanceOf(Error)
    expect((nextCalls[0] as Error).message).toBe('strategy boom')
  })

  it('fails when the user callback throws instead of hanging', async () => {
    const { container } = await boot()
    ;(container.make(PASSPORT) as any).use('immediate', { authenticate(this: any) { this.success({ id: 3 }) } })
    const { nextCalls } = await run(container, 'immediate', {}, () => { throw new Error('callback boom') })
    expect(nextCalls).toHaveLength(1)
    expect(nextCalls[0]).toBeInstanceOf(Error)
    expect((nextCalls[0] as Error).message).toBe('callback boom')
  })

  it("fails an unknown strategy name with passport's error, not a TypeError", async () => {
    const { container } = await boot()
    const { nextCalls } = await run(container, 'missing')
    expect(nextCalls).toHaveLength(1)
    expect(nextCalls[0]).toBeInstanceOf(Error)
    expect((nextCalls[0] as Error).message).toBe('Unknown authentication strategy "missing"')
  })

  it('hands an unknown strategy name to the callback when one is given', async () => {
    const { container } = await boot()
    const callback = vi.fn()
    await run(container, 'missing', {}, callback)
    expect(callback).toHaveBeenCalledWith(expect.objectContaining({ message: 'Unknown authentication strategy "missing"' }))
  })

  it('tries a name list in order, stops at success/error/redirect and uses the last failure', async () => {
    const { container } = await boot()
    const instance = container.make(PASSPORT) as any
    instance.use('first', { authenticate(this: any) { this.fail({ message: 'first failed' }) } })
    instance.use('second', { authenticate(this: any) { this.success({ id: 2 }) } })
    instance.use('third', { authenticate(this: any) { this.fail({ message: 'third failed' }) } })
    instance.use('errored', { authenticate(this: any) { this.error(new Error('second layer error')) } })
    instance.use('redirected', { authenticate(this: any) { this.redirect('/login', 302) } })

    // The first name fails, the second succeeds: the chain stops at the success
    const success = await run(container, ['first', 'second'])
    expect(success.result.user).toMatchObject({ id: 2 })
    expect(success.nextCalls).toHaveLength(1)

    // Every name fails: the last failure is the answer, and next() never runs
    const failed = await run(container, ['first', 'third'])
    expect(failed.result).toEqual({ challenge: { message: 'third failed' } })
    expect(failed.nextCalls).toEqual([])

    // An error stops the chain before a later name would succeed
    const errored = await run(container, ['first', 'errored', 'second'])
    expect(errored.nextCalls).toHaveLength(1)
    expect((errored.nextCalls[0] as Error).message).toBe('second layer error')

    // A redirect stops it too
    const redirected = await run(container, ['first', 'redirected', 'second'])
    expect(redirected.nextCalls).toEqual([])
  })

  it('resolves each name of a list on the instance that has it', async () => {
    const { container } = await boot()
    ;(Passport.passport as any).use('global-layer', {
      authenticate(this: any) { this.fail({ message: 'global failed' }) },
    })
    try {
      ;(container.make(PASSPORT) as any).use('app-layer', {
        authenticate(this: any) { this.success({ id: 5 }) },
      })
      // Names on different instances run in one chain: each resolves on its own instance (round 1's per-name rule)
      const { result } = await run(container, ['global-layer', 'app-layer'])
      expect(result.user).toMatchObject({ id: 5 })
    }
    finally {
      Passport.passport.unuse('global-layer')
    }
  })

  it('routes an async strategy rejection to next(err) without an unhandled rejection', async () => {
    const { container } = await boot()
    ;(container.make(PASSPORT) as any).use('async-reject', {
      async authenticate() { await null; throw new Error('async boom') },
    })
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)
    try {
      const { nextCalls } = await within(run(container, 'async-reject'))
      expect(nextCalls).toHaveLength(1)
      expect(nextCalls[0]).toBeInstanceOf(Error)
      expect((nextCalls[0] as Error).message).toBe('async boom')
      // A turn for any rejection the adapter failed to observe
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(unhandled).toEqual([])
    }
    finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('hands an async strategy rejection to the callback when one is given', async () => {
    const { container } = await boot()
    ;(container.make(PASSPORT) as any).use('async-reject-callback', {
      async authenticate() { await null; throw new Error('async callback boom') },
    })
    const callback = vi.fn()
    await within(run(container, 'async-reject-callback', {}, callback))
    expect(callback).toHaveBeenCalledWith(expect.objectContaining({ message: 'async callback boom' }))
  })

  it('routes a throw in an async success action to next(err) instead of hanging', async () => {
    const { container } = await boot()
    ;(container.make(PASSPORT) as any).use('async-success', {
      async authenticate(this: any) { await null; this.success({ id: 9 }) },
    })
    // The success action throws from login/setAuthenticatedUser, after the layer already decided
    const setUser = vi.spyOn(ContextApi, 'setUser').mockImplementation(() => { throw new Error('login boom') })
    try {
      const { nextCalls } = await within(run(container, 'async-success'))
      expect(nextCalls).toHaveLength(1)
      expect(nextCalls[0]).toBeInstanceOf(Error)
      expect((nextCalls[0] as Error).message).toBe('login boom')
    }
    finally {
      setUser.mockRestore()
    }
  })

  describe('error normalization (A7 #338)', () => {
    const failures: Array<[string, { authenticate: (this: any) => unknown }, string]> = [
      ['a synchronous throw of a string', { authenticate() { throw 'bad token' } }, 'bad token'],
      ['an async throw of a string', { async authenticate() { await null; throw 'bad token' } }, 'bad token'],
      ['a thrown object', { authenticate() { throw { status: 401 } } }, 'Authentication strategy failed'],
      ['a rejection with undefined', { authenticate() { return Promise.reject() } }, 'Authentication strategy failed'],
      ['this.error(string)', { authenticate(this: any) { this.error('x') } }, 'x'],
      ['this.error(undefined)', { authenticate(this: any) { this.error(undefined) } }, 'Authentication strategy failed'],
    ]

    it.each(failures)('normalizes %s to an Error before next()', async (_name, strategy, message) => {
      const { container } = await boot()
      ;(container.make(PASSPORT) as any).use('non-error', strategy)
      const { nextCalls, handlerRan } = await run(container, 'non-error')
      // The pipeline's error path ran and the handler did not
      expect(nextCalls).toHaveLength(1)
      expect(nextCalls[0]).toBeInstanceOf(Error)
      expect((nextCalls[0] as Error).message).toBe(message)
      expect(handlerRan).toBe(false)
    })

    it('calls a throwing success callback once and sends an Error to next()', async () => {
      const { container } = await boot()
      ;(container.make(PASSPORT) as any).use('callback-throws', { authenticate(this: any) { this.success({ id: 3 }) } })
      const callback = vi.fn(() => { throw new Error('callback boom') })
      const { nextCalls, handlerRan } = await run(container, 'callback-throws', {}, callback)
      // The callback decides the answer itself: its throw takes the error path, without a second call
      expect(callback).toHaveBeenCalledTimes(1)
      expect(nextCalls).toHaveLength(1)
      expect(nextCalls[0]).toBeInstanceOf(Error)
      expect((nextCalls[0] as Error).message).toBe('callback boom')
      expect(handlerRan).toBe(false)
    })

    it('gives an error callback the raw value and does not call it again when it throws', async () => {
      const { container } = await boot()
      ;(container.make(PASSPORT) as any).use('error-callback-throws', { authenticate(this: any) { this.error('x') } })
      const callback = vi.fn(() => { throw new Error('callback boom') })
      const { nextCalls } = await run(container, 'error-callback-throws', {}, callback)
      expect(callback).toHaveBeenCalledTimes(1)
      expect(callback).toHaveBeenCalledWith('x')
      expect(nextCalls).toHaveLength(1)
      expect(nextCalls[0]).toBeInstanceOf(Error)
      expect((nextCalls[0] as Error).message).toBe('callback boom')
    })

    it('does not swallow a next() that throws on the error path', async () => {
      const { container } = await boot()
      ;(container.make(PASSPORT) as any).use('next-throws', { authenticate() { throw 'bad token' } })
      const thrown = new Error('next boom')
      const nextCalls: unknown[] = []
      const next = (value?: unknown) => {
        nextCalls.push(value)
        throw thrown
      }
      const call = ContextApi.run(
        { request: requestOf({}), user: undefined, modelBindings: {}, container } as any,
        async () => {
          const middleware = await Passport.authenticate('next-throws', {})
          return (middleware as any)({} as any, next)
        },
      ) as unknown as Promise<unknown>
      await expect(call).rejects.toBe(thrown)
      expect(nextCalls).toHaveLength(1)
      expect(nextCalls[0]).toBeInstanceOf(Error)
      expect((nextCalls[0] as Error).message).toBe('bad token')
    })

    it("ignores a rejection after fail(), so the next name's success stands", async () => {
      const { container } = await boot()
      const instance = container.make(PASSPORT) as any
      let rejectFirst!: (error: unknown) => void
      let releaseSecond!: () => void
      let secondStarted!: () => void
      const started = new Promise<void>((resolve) => { secondStarted = resolve })
      const release = new Promise<void>((resolve) => { releaseSecond = resolve })
      instance.use('fail-then-reject', {
        authenticate(this: any) {
          const pending = new Promise((_, reject) => { rejectFirst = reject })
          this.fail({ message: 'first failed' })
          return pending
        },
      })
      instance.use('second-slow', {
        authenticate(this: any) {
          secondStarted()
          // The continuation keeps this request's store, so the success logs its user in
          return release.then(() => { this.success({ id: 2 }) })
        },
      })

      const pending = run(container, ['fail-then-reject', 'second-slow'])
      await started
      // The first layer rejects while the second is still running: the late rejection must not override the success
      rejectFirst(new Error('late boom'))
      await new Promise((resolve) => setTimeout(resolve, 10))
      releaseSecond()
      const { result, nextCalls, handlerRan } = await within(pending)
      expect(result.user).toMatchObject({ id: 2 })
      expect(nextCalls).toHaveLength(1)
      expect(handlerRan).toBe(true)
    })

    it('passes an Error failure through as the same instance', async () => {
      const { container } = await boot()
      const error = new Error('db')
      ;(container.make(PASSPORT) as any).use('error-instance', { authenticate() { throw error } })
      const { nextCalls, handlerRan } = await run(container, 'error-instance')
      expect(nextCalls).toHaveLength(1)
      expect(nextCalls[0]).toBe(error)
      expect(handlerRan).toBe(false)
    })

    it("ignores a synchronous throw after fail(), so the next name's success stands", async () => {
      const { container } = await boot()
      const instance = container.make(PASSPORT) as any
      let releaseSecond!: () => void
      let secondStarted!: () => void
      const started = new Promise<void>((resolve) => { secondStarted = resolve })
      const release = new Promise<void>((resolve) => { releaseSecond = resolve })
      instance.use('fail-then-throw', {
        authenticate(this: any) {
          this.fail({ message: 'first failed' })
          throw new Error('after fail')
        },
      })
      instance.use('second-slow', {
        authenticate(this: any) {
          secondStarted()
          // The continuation keeps this request's store, so the success logs its user in
          return release.then(() => { this.success({ id: 2 }) })
        },
      })

      const pending = run(container, ['fail-then-throw', 'second-slow'])
      await started
      // The first layer throws while the second is still running: the throw must not preempt the next name
      releaseSecond()
      const { result, nextCalls, handlerRan } = await within(pending)
      expect(result.user).toMatchObject({ id: 2 })
      expect(nextCalls).toHaveLength(1)
      expect(handlerRan).toBe(true)
    })
  })
})

describe('AuthVerification', () => {
  it('resolves a named guard from the app container', async () => {
    const { container } = await boot()
    await ContextApi.run({ container } as any, () => {
      expect(AuthVerification.guard('admin')).toBe(container.make(AuthManager).guard('admin'))
    })
  })
})

describe('AuthManager', () => {
  const manager = new AuthManager(authConfig)

  it('builds the default guard when no name is given', () => {
    expect(manager.defaultGuard).toBe('web')
    expect(manager.guard().name).toBe('web')
    expect(manager.guard()).toBe(manager.guard('web'))
  })

  it('caches one guard per name', () => {
    expect(manager.guard('admin')).toBe(manager.guard('admin'))
    expect(manager.guard('admin')).not.toBe(manager.guard('web'))
  })

  it('builds a PassportGuard for a config with a strategy, else a TokenGuard', () => {
    expect(manager.guard('web')).toBeInstanceOf(PassportGuard)
    expect(manager.guard('api')).toBeInstanceOf(TokenGuard)
    expect(manager.guard('api')).not.toBeInstanceOf(PassportGuard)
    expect(manager.guard('admin').config).toBe(authConfig.guards.admin)
  })

  it('throws for a guard that is not in the config', () => {
    expect(() => manager.guard('missing')).toThrow('[@laratype/auth] Auth guard "missing" is not defined in app/config/auth.ts.')
    expect(() => manager.guard('toString')).toThrow('Auth guard "toString" is not defined')
  })
})

describe('TokenGuard', () => {
  const guard = new TokenGuard('api', authConfig.guards.api)
  // A token record's tokenable_type resolves through ModelBindingRegistry (D7 #114): these tests build the guard
  // outside boot(), so they get a facade application holding the models (the top-level afterEach clears it)
  let models: Record<string, unknown>
  beforeEach(() => {
    const container = new Container({ deps: depsRegistry })
    const registry = new ModelBindingRegistry()
    registry.models = { User, Admin, PersonalAccessToken }
    container.instance(ModelBindingRegistry, registry)
    Facade.setFacadeApplication(container)
    models = registry.models
  })

  it('reads the token through request.bearerToken() only', () => {
    expect(guard.token({ bearerToken: () => 'valid.token' } as unknown as Request)).toBe('valid.token')
    expect(guard.token({ bearerToken: () => '' } as unknown as Request)).toBeUndefined()
  })

  it('answers the user of the request token, or false', async () => {
    const user = { id: 1 } as any
    const verify = vi.spyOn(guard, 'verify').mockResolvedValue(user)
    const request = { bearerToken: () => 'valid.token' } as unknown as Request
    await expect(guard.user(request)).resolves.toBe(user)
    expect(verify).toHaveBeenCalledWith('valid.token')

    verify.mockResolvedValue(false)
    await expect(guard.user(request)).resolves.toBe(false)
    await expect(guard.user({ bearerToken: () => '' } as unknown as Request)).resolves.toBe(false)
  })

  it('signs its tokens with HS256', async () => {
    const token = await guard.issueToken(make(User, 1, 'ada@example.com'), { name: 'Default Token', abilities: '*' })
    // issueToken() pins the algorithm instead of relying on jsonwebtoken's default
    expect((jsonwebtoken.decode(token, { complete: true }) as any).header.alg).toBe('HS256')
  })

  it('answers a real model instance from user()', async () => {
    const token = await guard.issueToken(make(User, 1, 'ada@example.com'), { name: 'Default Token', abilities: '*' })
    const verified = await guard.user({ bearerToken: () => token } as unknown as Request)
    expect(verified).toBeInstanceOf(User)
    expect(verified).toMatchObject({ id: 1, email: 'ada@example.com' })
  })

  it('refuses to sign an Admin with a User guard', async () => {
    const admin = make(Admin, 2, 'root@example.com')
    // The default guard's provider is User: this token would verify as User#2
    const token = new TokenGuard('web', authConfig.guards.web).issueToken(admin, { name: 'Default Token', abilities: '*' })
    await expect(token).rejects.toBeInstanceOf(InternalException)
    await expect(token).rejects.toThrow('[@laratype/auth] Guard "web" issues tokens for User, not Admin.')
  })

  it('refuses to sign a User with an Admin guard', async () => {
    const user = make(User, 1, 'ada@example.com')
    const token = new TokenGuard('admin', authConfig.guards.admin).issueToken(user, { name: 'Default Token', abilities: '*' })
    await expect(token).rejects.toBeInstanceOf(InternalException)
    await expect(token).rejects.toThrow('[@laratype/auth] Guard "admin" issues tokens for Admin, not User.')
  })

  it('refuses a user that is not a model instance with an InternalException', async () => {
    for (const user of [null, undefined, { id: 1 }, 'User']) {
      await expect(guard.issueToken(user as any, { name: 'Default Token', abilities: '*' })).rejects.toBeInstanceOf(InternalException)
    }
  })

  it('signs a token for a subclass of the provider', async () => {
    class SuperAdmin extends Admin {
      static override rows: SuperAdmin[] = []
    }
    models.SuperAdmin = SuperAdmin

    const guard = new TokenGuard('admin', authConfig.guards.admin, PersonalAccessToken as any)
    const superAdmin = make(SuperAdmin, 9, 'root@example.com')
    const token = await guard.issueToken(superAdmin, { name: 'Default Token', abilities: '*' })
    // The record keeps the real model; the model it names is a subclass of the provider
    expect(PersonalAccessToken.rows[0]).toMatchObject({ tokenable_type: 'SuperAdmin', tokenable_id: 9 })
    await expect(guard.verify(token)).resolves.toMatchObject({ id: 9, email: 'root@example.com' })
    // The token names the user's own model, which the record names too
    expect((jsonwebtoken.decode(token) as any).payload.type).toBe('SuperAdmin')
  })

  it('refuses a subclass of the provider without a token record', async () => {
    // Its own table: verify() would load Admin#9 by the signed id, a different row than SuperAdmin#9
    class SuperAdmin extends Admin {
      static override rows: SuperAdmin[] = []
    }
    const guard = new TokenGuard('admin', authConfig.guards.admin)
    const token = guard.issueToken(make(SuperAdmin, 9, 'root@example.com'), { name: 'Default Token', abilities: '*' })
    await expect(token).rejects.toBeInstanceOf(InternalException)
    await expect(token).rejects.toThrow('[@laratype/auth] Guard "admin" issues tokens for Admin, not SuperAdmin.')
  })

  it('refuses a token record whose model is not the model the token was signed for', async () => {
    class SuperAdmin extends Admin {
      static override rows: SuperAdmin[] = []
    }
    models.SuperAdmin = SuperAdmin
    make(SuperAdmin, 9, 'root@example.com')
    // Signed for Admin#9, stored as SuperAdmin#9: the record would load a different identity than the token names
    const token = jsonwebtoken.sign({ guard: 'admin', payload: { id: 9, type: 'Admin' } }, KEY)
    PersonalAccessToken.rows.push({
      token,
      expires_at: new Date(Date.now() + 60_000),
      verification_type: 'jwt',
      tokenable_type: 'SuperAdmin',
      tokenable_id: 9,
    })

    const guard = new TokenGuard('admin', authConfig.guards.admin, PersonalAccessToken as any)
    await expect(guard.verify(token)).resolves.toBe(false)
  })

  it('rejects a token signed for another guard', async () => {
    const user = make(User, 1, 'ada@example.com')
    const token = await new TokenGuard('web', authConfig.guards.web)
      .issueToken(user, { name: 'Default Token', abilities: '*' })
    const admin = new TokenGuard('admin', authConfig.guards.admin)
    await expect(admin.verify(token)).resolves.toBe(false)
  })

  it('rejects a token without a guard claim', async () => {
    make(User, 1, 'ada@example.com')
    // A token from before the claim existed: a valid signature alone no longer authenticates it
    const token = jsonwebtoken.sign({ payload: { id: 1, type: 'User' } }, KEY)
    await expect(guard.verify(token)).resolves.toBe(false)
  })

  it('rejects a token without a model claim', async () => {
    make(User, 1, 'ada@example.com')
    // Tokens issued before the model claim existed carry the right guard and id but no model
    const token = jsonwebtoken.sign({ guard: 'api', payload: { id: 1 } }, KEY)
    await expect(guard.verify(token)).resolves.toBe(false)
  })

  it('rejects a token signed for another model, even with the right secret and guard', async () => {
    make(User, 1, 'ada@example.com')
    const token = jsonwebtoken.sign({ guard: 'api', payload: { id: 1, type: 'Admin' } }, KEY)
    await expect(guard.verify(token)).resolves.toBe(false)
  })

  it('rejects a token signed with another algorithm, even with the same secret', async () => {
    make(User, 1, 'ada@example.com')
    const token = jsonwebtoken.sign({ guard: 'api', payload: { id: 1, type: 'User' } }, KEY, { algorithm: 'HS384' })
    await expect(guard.verify(token)).resolves.toBe(false)
  })

  it('denies a token whose user no longer exists', async () => {
    const token = await guard.issueToken(make(User, 1, 'ada@example.com'), { name: 'Default Token', abilities: '*' })
    User.rows = []
    await expect(guard.verify(token)).resolves.toBe(false)
  })

  it('loads the user by the provider primary key, not always "id"', async () => {
    const row = { uuid: 'acc-1', email: 'ada@example.com' }
    class Account {
      uuid!: string
      email!: string
      static getRepository = () => ({ metadata: { primaryColumns: [{ propertyName: 'uuid' }] } })
      static findOneBy = vi.fn(async (fields: Record<string, unknown>) =>
        Object.entries(fields).every(([key, value]) => (row as any)[key] === value) ? Object.assign(new Account(), row) : null)
    }
    // issueToken() resolves the model by the instance's constructor name
    models.Account = Account

    const guard = new TokenGuard('api', { provider: Account, verification: 'jwt' } as any)
    const token = await guard.issueToken(Object.assign(new Account(), row) as any, { name: 'Default Token', abilities: '*' })
    await expect(guard.verify(token)).resolves.toMatchObject({ uuid: 'acc-1', email: 'ada@example.com' })
    expect(Account.findOneBy).toHaveBeenCalledWith({ uuid: 'acc-1' })
  })

  it('loads a token record user by the tokenable model primary key', async () => {
    const row = { uuid: 'acc-2', email: 'grace@example.com' }
    class Account {
      uuid!: string
      email!: string
      static getRepository = () => ({ metadata: { primaryColumns: [{ propertyName: 'uuid' }] } })
      static findOneBy = vi.fn(async (fields: Record<string, unknown>) =>
        Object.entries(fields).every(([key, value]) => (row as any)[key] === value) ? Object.assign(new Account(), row) : null)
    }
    models.Account = Account

    const record: any = {
      id: 1,
      token: 'stored.token',
      expires_at: new Date(Date.now() + 60_000),
      verification_type: 'jwt',
      tokenable_type: 'Account',
      tokenable_id: 'acc-2',
    }
    const update = vi.fn()
    const tokenModel = {
      getRepository: () => ({ ...tokenRepository, update }),
      createQueryBuilder: () => {
        const query = { where: () => query, getOne: async () => record }
        return query
      },
    }
    const guard = new TokenGuard('api', { provider: Account, verification: 'jwt' } as any, tokenModel as any)
    const token = jsonwebtoken.sign({ guard: 'api', payload: { id: 'acc-2', type: 'Account' } }, KEY)

    await expect(guard.verify(token)).resolves.toMatchObject({ uuid: 'acc-2', email: 'grace@example.com' })
    expect(update).toHaveBeenCalledExactlyOnceWith({ id: 1 }, { last_used_at: expect.any(Date) })
  })

  it('refuses a token record of a model that is not the provider or a subclass', async () => {
    const admin = make(Admin, 3, 'root@example.com')
    const token = jsonwebtoken.sign({ guard: 'api', payload: { id: admin.id, type: 'User' } }, KEY)
    PersonalAccessToken.rows.push({
      token,
      expires_at: new Date(Date.now() + 60_000),
      verification_type: 'jwt',
      tokenable_type: 'Admin',
      tokenable_id: admin.id,
    })

    const guard = new TokenGuard('api', authConfig.guards.api, PersonalAccessToken as any)
    await expect(guard.verify(token)).resolves.toBe(false)
  })
})

describe('PassportGuard', () => {
  it('registers its strategy under the guard name and fails another strategy as in 0.5', () => {
    let verifyCallback: any
    class FakeStrategy {
      constructor(_options: Record<string, unknown>, callback: any) { verifyCallback = callback }
    }
    const guard = new PassportGuard('api', {
      strategy: FakeStrategy as any,
      strategyName: 'google',
      provider: User,
      verification: 'jwt',
    })
    const use = vi.fn()
    guard.register({ use } as any, undefined)
    expect(use).toHaveBeenCalledWith('api', expect.any(FakeStrategy))

    const callback = vi.fn()
    verifyCallback({}, {}, callback)
    expect(callback).toHaveBeenCalledWith(null, false, { message: 'Strategy not implemented' })
  })

  it('refuses a local strategy without both lookup fields', () => {
    const local = (options?: Record<string, unknown>) => new PassportGuard('web', {
      strategy: LocalStrategy as any,
      strategyName: 'local',
      provider: User,
      verification: 'jwt',
      options,
    })
    const use = vi.fn()
    const message = '[@laratype/auth] Auth guard "web": a local strategy needs options.usernameField and options.passwordField.'
    expect(() => local().register({ use } as any, undefined)).toThrow(message)
    expect(() => local({ usernameField: 'email' }).register({ use } as any, undefined)).toThrow(message)
    expect(use).not.toHaveBeenCalled()
    local({ usernameField: 'email', passwordField: 'password' }).register({ use } as any, undefined)
    expect(use).toHaveBeenCalledWith('web', expect.any(LocalStrategy))
  })

  it('refuses passReqToCallback on a local strategy', () => {
    const guard = new PassportGuard('web', {
      strategy: LocalStrategy as any,
      strategyName: 'local',
      provider: User,
      verification: 'jwt',
      options: { usernameField: 'email', passwordField: 'password', passReqToCallback: true },
    })
    const use = vi.fn()
    expect(() => guard.register({ use } as any, undefined))
      .toThrow('[@laratype/auth] Auth guard "web": a local strategy does not support options.passReqToCallback.')
    expect(use).not.toHaveBeenCalled()
  })
})

describe('Auth.login', () => {
  it('signs with the default guard of the app container', async () => {
    const { container } = await boot()
    await ContextApi.run({ container } as any, async () => {
      const user = make(User, 3, 'lin@example.com')
      const authenticated = Auth.login<any>(user)
      const token = await authenticated.generateToken({ name: 'Default Token', abilities: '*' })
      expect(PersonalAccessToken.rows[0]).toMatchObject({ tokenable_type: 'User', tokenable_id: 3, token })
    })
  })

  it('refuses to generate a token for a model that is not the guard provider', async () => {
    const { container } = await boot()
    await ContextApi.run({ container } as any, async () => {
      const admin = make(Admin, 5, 'root@example.com')
      // The default guard's provider is User: the Admin login is refused where the token is signed
      const authenticated = Auth.login<any>(admin)
      await expect(authenticated.generateToken({ name: 'Default Token', abilities: '*' })).rejects.toThrow(
        '[@laratype/auth] Guard "web" issues tokens for User, not Admin.',
      )
      expect(PersonalAccessToken.rows).toEqual([])
    })
  })
})

describe('auth flows of examples/basic', () => {
  it('logs in through the local strategy, then authenticates the issued token', async () => {
    const { app } = await boot()
    const ada = make(User, 1, 'ada@example.com')

    const login = await post(app, '/login', { email: 'ada@example.com', password: 'secret' })
    expect(login.status).toBe(200)
    const { user, token } = await login.json()
    expect(user).toMatchObject({ id: 1, email: 'ada@example.com' })
    expect(PersonalAccessToken.rows).toEqual([expect.objectContaining({ tokenable_type: 'User', tokenable_id: 1, token, verification_type: 'jwt' })])

    const response = await me(app, token)
    expect(response.status).toBe(200)
    expect((await response.json()).user).toMatchObject({ id: ada.id, email: ada.email })
    expect(PersonalAccessToken.update).toHaveBeenCalledExactlyOnceWith({ id: 1 }, { last_used_at: expect.any(Date) })
  })

  it('runs a strategy through the (name, callback) form of Passport.authenticate()', async () => {
    const { app } = await boot()
    make(User, 1, 'ada@example.com')
    // The second argument is the callback, not options: Passport.authenticate() normalizes it before the app instance
    // runs the strategy (A7 #338)
    const login = await post(app, '/login/callback', { email: 'ada@example.com', password: 'secret' })
    expect(await login.json()).toEqual({ callbackUser: 'ada@example.com' })
  })

  it('answers the strategy challenge for wrong credentials', async () => {
    const { app } = await boot()
    make(User, 1, 'ada@example.com')
    const login = await post(app, '/login', { email: 'ada@example.com', password: 'wrong' })
    // 0.5 behaviour of the passport framework's strategy.fail(), unchanged by A4
    expect(await login.json()).toEqual({ challenge: { message: 'Incorrect username or password.' } })
    expect(PersonalAccessToken.rows).toEqual([])
  })

  it('logs in with Auth.guard(name).attempt()', async () => {
    const { app } = await boot()
    make(User, 2, 'grace@example.com')
    const login = await post(app, '/login/manual', { email: 'grace@example.com', password: 'secret' })
    const { user, token } = await login.json()
    expect(user).toMatchObject({ id: 2 })
    expect((await (await me(app, token)).json()).user).toMatchObject({ id: 2 })

    const wrong = await post(app, '/login/manual', { email: 'grace@example.com', password: 'nope' })
    expect(await wrong.json()).toEqual({ user: null })
  })

  it('signs the admin token for the guard that authenticated the request', async () => {
    const { app, container } = await boot()
    make(Admin, 7, 'root@example.com')
    const login = await post(app, '/admin/login', { email: 'root@example.com', password: 'secret' })
    const { user, token } = await login.json()
    expect(user).toMatchObject({ id: 7 })
    expect(PersonalAccessToken.rows[0]).toMatchObject({ tokenable_type: 'Admin', tokenable_id: 7 })
    // Auth.user() bound the admin guard Passport.authenticate('admin') ran
    expect((jsonwebtoken.decode(token) as any).guard).toBe('admin')
    // The default web guard rejects the token, and the admin guard accepts it
    expect((await me(app, token)).status).toBe(401)
    await ContextApi.run({ container } as any, async () => {
      expect(await AuthVerification.guard('admin').verify(token)).toMatchObject({ id: 7, email: 'root@example.com' })
    })
  })

  it('signs through Auth.login() for the guard that authenticated the request', async () => {
    const { app } = await boot()
    make(Admin, 8, 'ops@example.com')
    const login = await post(app, '/admin/login/again', { email: 'ops@example.com', password: 'secret' })
    const { token } = await login.json()
    expect((jsonwebtoken.decode(token) as any).guard).toBe('admin')
  })

  it('rejects a token with no live record', async () => {
    const { app } = await boot()
    make(User, 1, 'ada@example.com')
    const { token } = await (await post(app, '/login', { email: 'ada@example.com', password: 'secret' })).json()
    PersonalAccessToken.rows[0].expires_at = new Date(Date.now() - 1000)
    const response = await me(app, token)
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ code: 'UNAUTHORIZED', message: 'Token is invalid or expired.' })
  })

  it('loads the user from the provider model without a PersonalAccessToken model', async () => {
    const { app } = await boot(false)
    make(User, 1, 'ada@example.com')
    const { token } = await (await post(app, '/login', { email: 'ada@example.com', password: 'secret' })).json()
    // The payload id is looked up in the guard's provider model, so the response carries the user, not the JWT
    expect((await (await me(app, token)).json()).user).toMatchObject({ id: 1, email: 'ada@example.com' })
    expect(PersonalAccessToken.rows).toEqual([])
    expect((await me(app, `${token}x`)).status).toBe(401)
  })
})

describe('outside the app container', () => {
  it('Auth and AuthVerification name the missing container', async () => {
    expect(() => AuthVerification.verify('token')).toThrow('[@laratype/auth] No app container')
    await expect(Auth.guard('web').attempt({})).rejects.toThrow('[@laratype/auth] No app container')
    expect(Auth.user()).toBeNull()
  })

  it('a request container without AuthManager names the provider', async () => {
    const container = new Container({ deps: depsRegistry })
    await ContextApi.run({ container } as any, () => {
      expect(() => AuthVerification.verify('token')).toThrow('AuthManager is not bound in the app container: boot PassportServiceProvider')
    })
  })

  it('does not use the facade application outside a request (D11 #318)', () => {
    const app = new Container().instance(AuthManager, {} as AuthManager)
    Facade.setFacadeApplication(app)
    // The guards need a request: ContextApi.getContainer() would be this app container, the request store is empty
    expect(() => AuthVerification.verify('token')).toThrow('[@laratype/auth] No app container')
  })

  it('does not reuse the container of a finished request (D11 #318)', () => {
    const guard = { verify: async () => null }
    const request = new Container().instance(AuthManager, { guard: () => guard } as unknown as AuthManager)
    ContextApi.run({ container: request } as never, () => {
      // Inside the request the store answers, so the guard resolves
      expect(AuthVerification.guard('web')).toBe(guard)
    })
    // Outside it, the store is empty: the finished request's container is never read
    expect(() => AuthVerification.guard('web')).toThrow('[@laratype/auth] No app container')
  })
})
