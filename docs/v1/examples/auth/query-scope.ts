// Scoping logins on a model (docs/v1/auth.md). TypeORM's statics are generic over the class they are called on, so the
// override declares its signature twice: TypeScript compares a static with two signatures without that type parameter.
import { Column, Entity, PrimaryGeneratedColumn, type SelectQueryBuilder } from 'typeorm'
import { Model } from '@laratype/database'

@Entity()
export class Account extends Model {
  @PrimaryGeneratedColumn()
  id!: number

  @Column()
  email!: string

  @Column()
  active!: boolean

  static override createQueryBuilder(alias?: string): SelectQueryBuilder<Account>
  static override createQueryBuilder(alias?: string): SelectQueryBuilder<Account>
  static override createQueryBuilder(alias = 'account') {
    return super.createQueryBuilder<Account>(alias).where(`${alias}.active = :active`, { active: true })
  }
}
