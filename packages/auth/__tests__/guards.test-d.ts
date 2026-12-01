// Type tests (A4 #151): run by `bunx vitest run --project types`.
import { describe, expectTypeOf, test } from 'vitest'
import type { Strategy } from 'passport'
import type { Request } from '@laratype/http'
import type { Container } from '@laratype/core'
import type { LaratypeConfig } from '@laratype/support'
import { AUTH_CONFIG, AuthManager, PASSPORT } from '../src'
import type { GuardConfig, PassportGuard, PassportInstance, TokenGuard } from '../src'

declare class User { id: number }
declare const strategy: typeof Strategy
declare const container: Container

describe('container bindings', () => {
  test('AUTH_CONFIG and AuthManager resolve typed', () => {
    expectTypeOf(container.make(AUTH_CONFIG)).toEqualTypeOf<LaratypeConfig.Auth>()
    expectTypeOf(container.make(AuthManager)).toEqualTypeOf<AuthManager>()
    expectTypeOf<GuardConfig>().toEqualTypeOf<LaratypeConfig.Auth['guards'][string]>()
  })

  test('PASSPORT resolves the app passport instance (A7 #338)', () => {
    expectTypeOf(container.make(PASSPORT)).toEqualTypeOf<PassportInstance>()
  })

  test('negatives', () => {
    // @ts-expect-error AUTH_CONFIG takes the auth config
    container.instance(AUTH_CONFIG, { guards: {} })
    // @ts-expect-error AuthManager takes an AuthManager
    container.instance(AuthManager, {})
    // @ts-expect-error PASSPORT takes a passport Authenticator
    container.instance(PASSPORT, {})
  })
})

describe('AuthManager.guard()', () => {
  const manager = new AuthManager({ default: { guard: 'web' }, guards: {} })

  test('returns a token guard typed by its user', () => {
    expectTypeOf(manager.guard()).toEqualTypeOf<TokenGuard<any>>()
    expectTypeOf(manager.guard<User>('admin')).toEqualTypeOf<TokenGuard<User>>()
    expectTypeOf(manager.guard<User>().verify).returns.toEqualTypeOf<Promise<User | false>>()
    expectTypeOf(manager.guard<User>().attempt).returns.toEqualTypeOf<Promise<User | null>>()
    expectTypeOf(manager.guard<User>().issueToken).parameter(0).toEqualTypeOf<User>()
    expectTypeOf(manager.defaultGuard).toEqualTypeOf<string>()
  })

  test('PassportGuard is a TokenGuard', () => {
    expectTypeOf<PassportGuard<User>>().toExtend<TokenGuard<User>>()
  })

  test('TokenGuard reads the request and answers its user', () => {
    const guard = manager.guard<User>('admin')
    expectTypeOf(guard.token).parameter(0).toEqualTypeOf<Request>()
    expectTypeOf(guard.token({} as Request)).toEqualTypeOf<string | undefined>()
    expectTypeOf(guard.user({} as Request)).toEqualTypeOf<Promise<User | false>>()
  })

  test('negatives', () => {
    // @ts-expect-error a guard name is a string
    manager.guard(1)
    // @ts-expect-error issueToken needs the token name and abilities
    manager.guard().issueToken({}, { expiresIn: 60 })
  })
})

describe('LaratypeConfig.Auth guards', () => {
  test('a guard has a strategy (PassportGuard) or not (TokenGuard)', () => {
    expectTypeOf({
      default: { guard: 'web' },
      guards: {
        web: { strategyName: 'local', strategy, options: { usernameField: 'email', passwordField: 'password' }, provider: User, verification: 'jwt' },
        api: { provider: User, verification: 'jwt' },
      },
    } as const).toExtend<LaratypeConfig.Auth>()
  })

  test('negatives', () => {
    // @ts-expect-error verification is required
    const noVerification = { default: { guard: 'api' }, guards: { api: { provider: User } } } satisfies LaratypeConfig.Auth
    // @ts-expect-error verification is jwt or oauth2
    const badVerification = { default: { guard: 'api' }, guards: { api: { provider: User, verification: 'session' } } } satisfies LaratypeConfig.Auth
    void noVerification, badVerification
  })
})
