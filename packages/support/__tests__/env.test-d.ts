// Type tests for the env validation error (K1 #152): run by `bunx vitest run --project types`.
import { describe, expectTypeOf, test } from 'vitest'
import type { Container } from '@laratype/core'
import { EnvValidationError } from '../src/environ/validateEnv'
import type { EnvIssue } from '../src/environ/validateEnv'
import { loadEnvOnce } from '../src/environ/EnvLoadServiceProvider'

describe('EnvValidationError', () => {
  test('lists names and messages only', () => {
    expectTypeOf<EnvValidationError['issues']>().toEqualTypeOf<ReadonlyArray<EnvIssue>>()
    expectTypeOf<EnvIssue>().toEqualTypeOf<{ readonly name: string; readonly message: string }>()
    expectTypeOf<EnvValidationError>().toExtend<Error>()
  })
})

describe('loadEnvOnce', () => {
  test('takes the app container and loads nothing back', () => {
    expectTypeOf(loadEnvOnce).parameter(0).toEqualTypeOf<Container>()
    expectTypeOf(loadEnvOnce).returns.toEqualTypeOf<void>()
  })
})
