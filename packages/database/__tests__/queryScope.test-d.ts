// The Model static overrides of docs/v1/auth.md, the code of docs/v1/examples/auth/query-scope.ts (H64 #524).
import { describe, expectTypeOf, it } from 'vitest'
import type { Repository, SelectQueryBuilder } from 'typeorm'
import { Model } from '@laratype/database'
import type { ModelQueryBuilder } from '@laratype/database'
import { Account } from '../../../docs/v1/examples/auth/query-scope'

/** Type-level checks only: the body is type-checked but never run. */
const typeOnly = (_fn: () => void) => {}

describe('Model static overrides', () => {
  it('keeps the model type of the overridden statics', () => {
    typeOnly(() => {
      expectTypeOf(Account.createQueryBuilder()).toEqualTypeOf<SelectQueryBuilder<Account>>()
      expectTypeOf(Account.createQueryBuilder('a')).toEqualTypeOf<SelectQueryBuilder<Account>>()
      expectTypeOf(Account.findOneBy({ email: 'a' })).toEqualTypeOf<Promise<Account | null>>()
      expectTypeOf(Account.getRepository()).toEqualTypeOf<Repository<Account>>()
    })
  })

  it('keeps the inherited statics', () => {
    typeOnly(() => {
      expectTypeOf(Account.find(1)).toEqualTypeOf<Promise<Account | null>>()
      expectTypeOf(Account.query()).toEqualTypeOf<ModelQueryBuilder<Account>>()
    })
  })

  it('refuses what is not a query of the model', () => {
    typeOnly(() => {
      // @ts-expect-error not a property of the model
      void Account.findOneBy({ nope: 1 })
      // @ts-expect-error the alias is a string
      Account.createQueryBuilder(1)
      // @ts-expect-error null is no alias
      Account.createQueryBuilder(null)
      // @ts-expect-error a primitive is no where object
      void Account.findOneBy(1)
      // @ts-expect-error undefined is no where object
      void Account.findOneBy(undefined)
      // @ts-expect-error null is no where object
      void Account.findOneBy(null)
    })
  })

  it('refuses the override with one signature', () => {
    // @ts-expect-error TypeORM's static is generic over the class it is called on, so one signature is not assignable
    class Plain extends Model {
      static override createQueryBuilder(alias?: string): SelectQueryBuilder<Plain> {
        return super.createQueryBuilder<Plain>(alias)
      }
    }
    void Plain
  })
})
