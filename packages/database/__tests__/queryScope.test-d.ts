// The Model static overrides of docs/v1/auth.md (H64 #524): createQueryBuilder() is the code of
// docs/v1/examples/auth/query-scope.ts; findOneBy() and getRepository() are declared the same way.
import { describe, expectTypeOf, it } from 'vitest'
import type { FindOptionsWhere, Repository, SelectQueryBuilder } from 'typeorm'
import { Model } from '@laratype/database'
import type { ModelQueryBuilder } from '@laratype/database'
import { Account } from '../../../docs/v1/examples/auth/query-scope'

/** Type-level checks only: the body is type-checked but never run. */
const typeOnly = (_fn: () => void) => {}

class Lookups extends Account {
  static override findOneBy(where: FindOptionsWhere<Account> | FindOptionsWhere<Account>[]): Promise<Account | null>
  static override findOneBy(where: FindOptionsWhere<Account> | FindOptionsWhere<Account>[]): Promise<Account | null>
  static override findOneBy(where: FindOptionsWhere<Account> | FindOptionsWhere<Account>[]) {
    return super.findOneBy<Account>(where as FindOptionsWhere<Account>)
  }

  static override getRepository(): Repository<Account>
  static override getRepository(): Repository<Account>
  static override getRepository() {
    return super.getRepository<Account>()
  }
}

describe('Model static overrides', () => {
  it('keeps the model type of the overridden statics', () => {
    typeOnly(() => {
      expectTypeOf(Account.createQueryBuilder()).toEqualTypeOf<SelectQueryBuilder<Account>>()
      expectTypeOf(Account.createQueryBuilder('a')).toEqualTypeOf<SelectQueryBuilder<Account>>()
      expectTypeOf(Lookups.findOneBy({ email: 'a' })).toEqualTypeOf<Promise<Account | null>>()
      expectTypeOf(Lookups.findOneBy([{ email: 'a' }, { id: 1 }])).toEqualTypeOf<Promise<Account | null>>()
      expectTypeOf(Lookups.getRepository()).toEqualTypeOf<Repository<Account>>()
      expectTypeOf(Lookups.createQueryBuilder()).toEqualTypeOf<SelectQueryBuilder<Account>>()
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
      void Lookups.findOneBy([{ nope: 1 }])
      // @ts-expect-error not a property of the model
      void Lookups.findOneBy({ nope: 1 })
      // @ts-expect-error the alias is a string
      Account.createQueryBuilder(1)
      // @ts-expect-error null is no alias
      Account.createQueryBuilder(null)
      // @ts-expect-error a primitive is no where object
      void Lookups.findOneBy(1)
      // @ts-expect-error undefined is no where object
      void Lookups.findOneBy(undefined)
      // @ts-expect-error null is no where object
      void Lookups.findOneBy(null)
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
