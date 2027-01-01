// Scoping logins on a model (docs/v1/auth.md). TypeORM's statics are generic over the class they are called on, so each
// override declares its signature twice: TypeScript compares a static with two signatures without that type parameter.
import { Column, Entity, PrimaryGeneratedColumn, type FindOptionsWhere, type Repository, type SelectQueryBuilder } from 'typeorm'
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

  static override findOneBy(where: FindOptionsWhere<Account>): Promise<Account | null>
  static override findOneBy(where: FindOptionsWhere<Account>): Promise<Account | null>
  static override findOneBy(where: FindOptionsWhere<Account>) {
    return super.findOneBy<Account>(where)
  }

  static override getRepository(): Repository<Account>
  static override getRepository(): Repository<Account>
  static override getRepository() {
    return super.getRepository<Account>()
  }
}
