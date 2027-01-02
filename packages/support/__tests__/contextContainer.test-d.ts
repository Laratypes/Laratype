import { describe, expectTypeOf, it } from 'vitest'
import type { Container } from '@laratype/core'
import { ContextApi } from '@laratype/support'

it('getContainer() always returns a container', () => {
  expectTypeOf(ContextApi.getContainer()).toEqualTypeOf<Container>()
})

describe('ContextApi.run()', () => {
  const store = ContextApi.getRequestStore().getStore()!
  /** Type-level checks only: the body is type-checked but never run. */
  const typeOnly = (_fn: () => void) => {}

  it('returns what its callback returns, sync or async', () => {
    typeOnly(() => {
      expectTypeOf(ContextApi.run(store, async () => 1)).toEqualTypeOf<Promise<number>>()
      expectTypeOf(ContextApi.run(store, () => 'x')).toEqualTypeOf<string>()
      expectTypeOf(ContextApi.run(store, () => null)).toEqualTypeOf<null>()
      expectTypeOf(ContextApi.run(store, () => undefined)).toEqualTypeOf<undefined>()
      expectTypeOf(ContextApi.run(store, () => {})).toEqualTypeOf<void>()
      expectTypeOf(ContextApi.run(store, () => { throw new Error() })).toEqualTypeOf<never>()
    })
  })

  it('refuses a callback that is not a function', () => {
    typeOnly(() => {
      // @ts-expect-error not a function
      ContextApi.run(store, 1)
      // @ts-expect-error not a function
      ContextApi.run(store, undefined)
      // @ts-expect-error not a function
      ContextApi.run(store, null)
      // @ts-expect-error not a function
      ContextApi.run(store, {})
      // @ts-expect-error the result is the callback's, not any
      const wrong: number = ContextApi.run(store, () => 'x')
      void wrong
    })
  })
})
