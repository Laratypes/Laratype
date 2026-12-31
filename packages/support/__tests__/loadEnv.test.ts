import { createCipheriv, randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import dotenv from 'dotenv'
import { loadEnv } from '../src/environ'

describe('loadEnv', () => {
  const dirs: string[] = []
  // The runner sets NODE_ENV, and K4's loader reads it: every test starts from none and restores the original after
  const savedNodeEnv = process.env.NODE_ENV
  const savedSecret = process.env.SECRET
  const tmp = () => {
    const dir = mkdtempSync(join(tmpdir(), 'laratype-env-'))
    dirs.push(dir)
    return dir
  }

  beforeEach(() => {
    delete process.env.NODE_ENV
  })

  afterEach(() => {
    if (savedNodeEnv === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = savedNodeEnv
    if (savedSecret === undefined) delete process.env.SECRET
    else process.env.SECRET = savedSecret
    vi.restoreAllMocks()
    for (const name of [
      'DOTENV_KEY',
      'DOTENV_FAST',
      'DOTENV_CONFIG_FAST',
      'DOTENV_CONFIG_QUIET',
      'DOTENV_CONFIG_DEBUG',
      'DOTENV_CONFIG_ENCODING',
      'K4_VAULT_SECRET',
      'K4_VAULT_ONLY',
      'K4_FAST_MULTILINE',
      'K4_FAST_JUNK',
      'K4_UTF8_VALUE',
      'K4_NULL_DIR',
      'H1_OTHER_SECRET',
      'H1_OWN_VALUE',
      'H1_BRACKET_VALUE',
      'H1_WILDCARD_VALUE',
      'H1_PRECEDENCE',
      'H1_LOCAL_WINS',
      'H1_MODE_ORDER',
      'H1_CWD_MODE',
      'H1_FILES_ONLY',
      'K4_FALLBACK_EXAMPLE',
      'K4_FALLBACK_PROD',
      'K4_FALLBACK_TEMPLATE',
      'K4_FALLBACK_UPPER',
      'K4_FALLBACK_LEAKED',
      'K4_FALLBACK_SAFE',
      'K4_FALLBACK_DIR',
      'K4_FALLBACK_LEFT_OUT',
      'K4_FALLBACK_LINKED',
    ]) delete process.env[name]
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it("with a projectDir that has no env file, loads nothing, not the current directory's .env", () => {
    const cwd = tmp()
    writeFileSync(join(cwd, '.env'), 'H1_OTHER_SECRET=leaked\n')
    const project = join(tmp(), 'project')
    mkdirSync(project)
    vi.spyOn(process, 'cwd').mockReturnValue(cwd)
    const before = globalThis.__laratype_env_file
    expect(loadEnv(project)).toBeUndefined()
    expect(process.env.H1_OTHER_SECRET).toBeUndefined()
    expect(globalThis.__laratype_env_file).toBe(before)
  })

  it("loads the projectDir's own .env", () => {
    const project = tmp()
    writeFileSync(join(project, '.env'), 'H1_OWN_VALUE=mine\n')
    expect(loadEnv(project)).toBe(join(project, '.env'))
    expect(process.env.H1_OWN_VALUE).toBe('mine')
  })

  it('lists a project directory whose name has a glob metacharacter, instead of reading it as a pattern', () => {
    // NODE_ENV is unset, and no .env/.env.local exists, so only the .env.* discovery can select this file
    delete process.env.NODE_ENV
    const project = join(tmp(), 'project[1]')
    mkdirSync(project)
    writeFileSync(join(project, '.env.production'), 'H1_BRACKET_VALUE=bracket\n')
    expect(loadEnv(project)).toBe(join(project, '.env.production'))
    expect(process.env.H1_BRACKET_VALUE).toBe('bracket')
  })

  it.skipIf(process.platform === 'win32')('lists a project directory whose name has * and ? as well', () => {
    // Windows file names cannot contain * or ?; POSIX directories can
    // NODE_ENV is unset, and no .env/.env.local exists, so only the .env.* discovery can select this file
    delete process.env.NODE_ENV
    const project = join(tmp(), 'project*?')
    mkdirSync(project)
    writeFileSync(join(project, '.env.production'), 'H1_WILDCARD_VALUE=wildcard\n')
    expect(loadEnv(project)).toBe(join(project, '.env.production'))
    expect(process.env.H1_WILDCARD_VALUE).toBe('wildcard')
  })

  it('with a projectDir that does not exist, loads nothing (as the glob did)', () => {
    const project = join(tmp(), 'missing')
    expect(() => loadEnv(project)).not.toThrow()
    expect(loadEnv(project)).toBeUndefined()
  })

  it('rejects a non-string projectDir, as path.resolve did before', () => {
    // `undefined` and `null` are the documented "current directory" input (`??`); every other non-string is a TypeError
    for (const value of [123, Number.NaN, Number.POSITIVE_INFINITY, {}, [], { length: 1e9 }]) {
      expect(() => loadEnv(value as unknown as string)).toThrow(TypeError)
    }
  })

  it('treats a null projectDir like an omitted one: the current directory', () => {
    const project = tmp()
    writeFileSync(join(project, '.env'), 'K4_NULL_DIR=loaded\n')
    vi.spyOn(process, 'cwd').mockReturnValue(project)

    expect(loadEnv(null as unknown as string)).toBe(join(project, '.env'))
    expect(process.env.K4_NULL_DIR).toBe('loaded')
  })

  it('keeps .env over .env.local over .env.<mode>', () => {
    const project = tmp()
    writeFileSync(join(project, '.env'), 'H1_PRECEDENCE=dotenv\n')
    writeFileSync(join(project, '.env.local'), 'H1_PRECEDENCE=local\n')
    writeFileSync(join(project, '.env.production'), 'H1_PRECEDENCE=production\n')
    expect(loadEnv(project)).toBe(join(project, '.env'))
    expect(process.env.H1_PRECEDENCE).toBe('dotenv')
  })

  it('keeps .env.local over .env.<mode>', () => {
    const project = tmp()
    writeFileSync(join(project, '.env.local'), 'H1_LOCAL_WINS=local\n')
    writeFileSync(join(project, '.env.production'), 'H1_LOCAL_WINS=production\n')
    expect(loadEnv(project)).toBe(join(project, '.env.local'))
    expect(process.env.H1_LOCAL_WINS).toBe('local')
  })

  it('loads the first .env.<mode> in name order', () => {
    const project = tmp()
    writeFileSync(join(project, '.env.production'), 'H1_MODE_ORDER=production\n')
    writeFileSync(join(project, '.env.development'), 'H1_MODE_ORDER=development\n')
    expect(loadEnv(project)).toBe(join(project, '.env.development'))
    expect(process.env.H1_MODE_ORDER).toBe('development')
  })

  it('finds a .env.<mode> without a projectDir, in the current directory', () => {
    const project = tmp()
    writeFileSync(join(project, '.env.staging'), 'H1_CWD_MODE=staging\n')
    vi.spyOn(process, 'cwd').mockReturnValue(project)
    expect(loadEnv()).toBe(join(project, '.env.staging'))
    expect(process.env.H1_CWD_MODE).toBe('staging')
  })

  it('reads files only: a directory named .env.<mode> is not an env file', () => {
    const project = tmp()
    mkdirSync(join(project, '.env.production'))
    expect(loadEnv(project)).toBeUndefined()

    writeFileSync(join(project, '.env.development'), 'H1_FILES_ONLY=file\n')
    // NODE_ENV names the directory: it is skipped, not returned as the loaded file
    process.env.NODE_ENV = 'production'
    expect(loadEnv(project)).toBe(join(project, '.env.development'))
    expect(process.env.H1_FILES_ONLY).toBe('file')
  })

  it('reads files only: a directory named .env or .env.local is not an env file', () => {
    const project = tmp()
    mkdirSync(join(project, '.env'))
    mkdirSync(join(project, '.env.local'))
    writeFileSync(join(project, '.env.production'), 'K4_FALLBACK_DIR=file\n')
    // NODE_ENV is unset, so the name-ordered fallback picks the only regular env file
    expect(loadEnv(project)).toBe(join(project, '.env.production'))
    expect(process.env.K4_FALLBACK_DIR).toBe('file')
  })

  it('prefers .env.<NODE_ENV> over a template file (production over .env.example)', () => {
    const project = tmp()
    writeFileSync(join(project, '.env.example'), 'K4_FALLBACK_EXAMPLE=example\n')
    writeFileSync(join(project, '.env.production'), 'K4_FALLBACK_PROD=production\n')
    process.env.NODE_ENV = 'production'

    expect(loadEnv(project)).toBe(join(project, '.env.production'))
    expect(process.env.K4_FALLBACK_PROD).toBe('production')
    expect(process.env.K4_FALLBACK_EXAMPLE).toBeUndefined()
  })

  it('never falls back to a template: .env.production wins over .env.example with NODE_ENV unset', () => {
    const project = tmp()
    writeFileSync(join(project, '.env.example'), 'K4_FALLBACK_EXAMPLE=example\n')
    writeFileSync(join(project, '.env.production'), 'K4_FALLBACK_PROD=production\n')

    expect(loadEnv(project)).toBe(join(project, '.env.production'))
    expect(process.env.K4_FALLBACK_PROD).toBe('production')
    expect(process.env.K4_FALLBACK_EXAMPLE).toBeUndefined()
  })

  it('loads nothing when only template files exist, and does not throw', () => {
    for (const name of ['.env.example', '.env.sample', '.env.template', '.env.dist']) {
      const project = tmp()
      writeFileSync(join(project, name), 'K4_FALLBACK_TEMPLATE=template\n')
      delete process.env.K4_FALLBACK_TEMPLATE

      expect(() => loadEnv(project)).not.toThrow()
      expect(loadEnv(project)).toBeUndefined()
      expect(process.env.K4_FALLBACK_TEMPLATE).toBeUndefined()
      // NODE_ENV cannot select a template either
      process.env.NODE_ENV = name.slice('.env.'.length)
      expect(loadEnv(project)).toBeUndefined()
      expect(process.env.K4_FALLBACK_TEMPLATE).toBeUndefined()
      delete process.env.NODE_ENV
    }
  })

  it('treats a template name in any case as a template (.env.EXAMPLE)', () => {
    const project = tmp()
    writeFileSync(join(project, '.env.EXAMPLE'), 'K4_FALLBACK_UPPER=example\n')

    expect(loadEnv(project)).toBeUndefined()
    expect(process.env.K4_FALLBACK_UPPER).toBeUndefined()
  })

  it('loads nothing when only a .env.vault exists, in any case', () => {
    for (const name of ['.env.vault', '.env.VAULT']) {
      const project = tmp()
      writeFileSync(join(project, name), 'DOTENV_VAULT_DEVELOPMENT="ciphertext"\nK4_VAULT_ONLY=ciphertext\n')
      const before = globalThis.__laratype_env_file

      expect(() => loadEnv(project)).not.toThrow()
      expect(loadEnv(project)).toBeUndefined()
      expect(process.env.K4_VAULT_ONLY).toBeUndefined()
      expect(globalThis.__laratype_env_file).toBe(before)
      // NODE_ENV cannot select a vault either
      process.env.NODE_ENV = name.slice('.env.'.length)
      expect(loadEnv(project)).toBeUndefined()
      expect(process.env.K4_VAULT_ONLY).toBeUndefined()
      delete process.env.NODE_ENV
    }
  })

  // One test per name: files a tool keeps next to the env files are never the env file, in any case, whatever NODE_ENV
  // says. A `.previous` name is a backup, of any env file
  for (const name of ['.env.keys', '.env.me', '.env.project', '.env.previous', '.env.ci.previous']) {
    it(`never loads ${name}, in any case`, () => {
      for (const file of [name, `.env.${name.slice('.env.'.length).toUpperCase()}`]) {
        const project = tmp()
        writeFileSync(join(project, file), 'K4_FALLBACK_LEFT_OUT=left-out\n')

        for (const mode of [undefined, file.slice('.env.'.length), name.slice('.env.'.length)]) {
          if (mode === undefined) delete process.env.NODE_ENV
          else process.env.NODE_ENV = mode

          expect(loadEnv(project)).toBeUndefined()
          expect(process.env.K4_FALLBACK_LEFT_OUT).toBeUndefined()
        }

        // The name-ordered fallback goes on to the next file
        delete process.env.NODE_ENV
        writeFileSync(join(project, '.env.production'), 'K4_FALLBACK_PROD=production\n')
        expect(loadEnv(project)).toBe(join(project, '.env.production'))
        expect(process.env.K4_FALLBACK_LEFT_OUT).toBeUndefined()
        delete process.env.K4_FALLBACK_PROD
      }
    })
  }

  // Files are left out by their name in the directory; a link is followed to what it points at
  it('follows a symbolic link, judging it by its own name', (ctx) => {
    const project = tmp()
    writeFileSync(join(project, '.env.example'), 'K4_FALLBACK_LINKED=linked\n')
    try {
      symlinkSync(join(project, '.env.example'), join(project, '.env.production'), 'file')
    } catch (error) {
      // Windows without the privilege to create file links
      if ((error as NodeJS.ErrnoException).code === 'EPERM') return ctx.skip()
      throw error
    }

    expect(loadEnv(project)).toBe(join(project, '.env.production'))
    expect(process.env.K4_FALLBACK_LINKED).toBe('linked')
  })

  it('ignores a NODE_ENV that is not one plain name: it never forms a path outside the project directory', () => {
    const cwd = tmp()
    writeFileSync(join(cwd, '.env'), 'K4_FALLBACK_LEAKED=leaked\n')
    vi.spyOn(process, 'cwd').mockReturnValue(cwd)
    const project = tmp()
    writeFileSync(join(project, '.env.production'), 'K4_FALLBACK_SAFE=production\n')

    for (const value of [undefined, '', '../x', 'a/b', 'a\\b', '..', '%2e%2e', 'a.b', 'a\u0000b', 'a\u0001b', '\uD800', 'a'.repeat(100_000)]) {
      delete process.env.K4_FALLBACK_LEAKED
      if (value === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = value

      // The mode file is skipped, and the name-ordered fallback stays inside the project directory
      expect(loadEnv(project)).toBe(join(project, '.env.production'))
      expect(process.env.K4_FALLBACK_LEAKED).toBeUndefined()
      expect(process.env.K4_FALLBACK_SAFE).toBe('production')
    }
  })

  it('passes explicit dotenv options, so DOTENV_* variables cannot override platform values or log', () => {
    const project = tmp()
    writeFileSync(join(project, '.env'), 'NODE_ENV=from-file\nSECRET=from-file\n')
    const names = ['NODE_ENV', 'SECRET', 'DOTENV_CONFIG_OVERRIDE', 'DOTENV_DEBUG'] as const
    const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]))
    const config = vi.spyOn(dotenv, 'configDotenv')
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {})
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      process.env.NODE_ENV = 'preset'
      process.env.SECRET = 'preset-secret'
      process.env.DOTENV_CONFIG_OVERRIDE = 'true'
      process.env.DOTENV_DEBUG = '1'

      expect(loadEnv(project)).toBe(join(project, '.env'))
      // The explicit options win over DOTENV_CONFIG_OVERRIDE and DOTENV_DEBUG, and the config dotenv call never
      // reads a vault or switches parser
      expect(process.env.NODE_ENV).toBe('preset')
      expect(process.env.SECRET).toBe('preset-secret')
      expect(consoleLog).not.toHaveBeenCalled()
      expect(consoleError).not.toHaveBeenCalled()
      expect(config).toHaveBeenCalledWith({
        path: join(project, '.env'),
        quiet: true,
        override: false,
        debug: false,
        encoding: 'utf8',
        fast: false,
      })
    }
    finally {
      for (const name of names) {
        if (saved[name] === undefined) delete process.env[name]
        else process.env[name] = saved[name]
      }
    }
  })

  it('ignores DOTENV_KEY and never reads a .env.vault next to the env file', () => {
    const project = tmp()
    writeFileSync(join(project, '.env'), 'NODE_ENV=from-file\nSECRET=from-file\n')
    // A real vault entry: dotenv 16 pushes it through config() whenever DOTENV_KEY is set, so the value below
    // reaches process.env with the old call, and the file is never read with configDotenv()
    const key = randomBytes(32)
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, nonce)
    const ciphertext = Buffer.concat([
      cipher.update('K4_VAULT_SECRET=vault-secret\n', 'utf8'),
      cipher.final(),
      cipher.getAuthTag(),
    ])
    writeFileSync(join(project, '.env.vault'), [
      '#/-------------------[DOTENV_PUBLIC_KEY]--------------------/',
      '#/ public key: not used by the loader /',
      '#/----------------------------------------------------------/',
      `DOTENV_VAULT_DEVELOPMENT="${Buffer.concat([nonce, ciphertext]).toString('base64')}"`,
      '',
    ].join('\n'))
    const names = ['NODE_ENV', 'SECRET', 'DOTENV_KEY', 'K4_VAULT_SECRET'] as const
    const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]))
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {})
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      process.env.NODE_ENV = 'preset'
      process.env.SECRET = 'preset-secret'
      process.env.DOTENV_KEY = `dotenv://:${key.toString('hex')}@dotenvx.com/vault/.env.vault?environment=development`

      expect(loadEnv(project)).toBe(join(project, '.env'))
      expect(process.env.NODE_ENV).toBe('preset')
      expect(process.env.SECRET).toBe('preset-secret')
      expect(process.env.K4_VAULT_SECRET).toBeUndefined()
      expect(consoleLog).not.toHaveBeenCalled()
      expect(consoleError).not.toHaveBeenCalled()
    }
    finally {
      for (const name of names) {
        if (saved[name] === undefined) delete process.env[name]
        else process.env[name] = saved[name]
      }
    }
  })

  it('pins the classic parser, whatever DOTENV_FAST and DOTENV_CONFIG_FAST say', () => {
    const project = tmp()
    // Values the fast scanner read differently from the classic parser before dotenv 18.0.2 (dotenv #1043): an empty
    // value continued by a quoted multi-line value, and junk after a closing quote
    const content = [
      'K4_FAST_MULTILINE=',
      '',
      '"first',
      'second"',
      'K4_FAST_JUNK="abc" oops',
      '',
    ].join('\n')
    writeFileSync(join(project, '.env'), content)
    // dotenv.parse with no options is the classic (fast: false) parser
    const expected = dotenv.parse(content)
    const names = ['NODE_ENV', 'SECRET', 'DOTENV_FAST', 'DOTENV_CONFIG_FAST', 'K4_FAST_MULTILINE', 'K4_FAST_JUNK'] as const
    const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]))
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {})
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      process.env.NODE_ENV = 'preset'
      process.env.SECRET = 'preset-secret'
      for (const combination of [['DOTENV_FAST'], ['DOTENV_CONFIG_FAST'], ['DOTENV_FAST', 'DOTENV_CONFIG_FAST']]) {
        delete process.env.DOTENV_FAST
        delete process.env.DOTENV_CONFIG_FAST
        delete process.env.K4_FAST_MULTILINE
        delete process.env.K4_FAST_JUNK
        for (const name of combination) process.env[name] = 'true'

        expect(loadEnv(project)).toBe(join(project, '.env'))
        expect(process.env.K4_FAST_MULTILINE).toBe(expected.K4_FAST_MULTILINE)
        expect(process.env.K4_FAST_JUNK).toBe(expected.K4_FAST_JUNK)
        expect(process.env.NODE_ENV).toBe('preset')
        expect(process.env.SECRET).toBe('preset-secret')
      }
      expect(consoleLog).not.toHaveBeenCalled()
      expect(consoleError).not.toHaveBeenCalled()
    }
    finally {
      for (const name of names) {
        if (saved[name] === undefined) delete process.env[name]
        else process.env[name] = saved[name]
      }
    }
  })

  it('keeps quiet, debug and encoding explicit, whatever DOTENV_CONFIG_* says', () => {
    const project = tmp()
    writeFileSync(join(project, '.env'), 'NODE_ENV=from-file\nSECRET=from-file\nK4_UTF8_VALUE=café ✓\n')
    const names = [
      'NODE_ENV',
      'SECRET',
      'DOTENV_CONFIG_QUIET',
      'DOTENV_CONFIG_DEBUG',
      'DOTENV_CONFIG_ENCODING',
      'K4_UTF8_VALUE',
    ] as const
    const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]))
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {})
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      process.env.NODE_ENV = 'preset'
      process.env.SECRET = 'preset-secret'
      process.env.DOTENV_CONFIG_QUIET = 'false'
      process.env.DOTENV_CONFIG_DEBUG = 'true'
      process.env.DOTENV_CONFIG_ENCODING = 'latin1'

      expect(loadEnv(project)).toBe(join(project, '.env'))
      expect(process.env.K4_UTF8_VALUE).toBe('café ✓')
      expect(process.env.NODE_ENV).toBe('preset')
      expect(process.env.SECRET).toBe('preset-secret')
      expect(consoleLog).not.toHaveBeenCalled()
      expect(consoleError).not.toHaveBeenCalled()
    }
    finally {
      for (const name of names) {
        if (saved[name] === undefined) delete process.env[name]
        else process.env[name] = saved[name]
      }
    }
  })
})
