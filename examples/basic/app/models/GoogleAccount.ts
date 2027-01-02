import { Model } from "@laratype/database"
import { Entity, PrimaryGeneratedColumn, Column, Unique, ManyToOne, JoinColumn, type Relation } from "@laratype/database"
import User from "./User"

/** A Google identity linked to a user. The identity is the issuer and subject, never the email. */
@Entity("google_accounts")
@Unique(["issuer", "subject"])
export default class GoogleAccount extends Model {
  @PrimaryGeneratedColumn()
  id: number

  @Column({ type: "varchar", length: 255, collation: "utf8mb4_bin" })
  issuer: string

  @Column({ type: "varchar", length: 255, collation: "utf8mb4_bin" })
  subject: string

  @Column({ type: "int" })
  user_id: number

  /** The foreign key of `user_id`: deleting a user deletes its links. */
  @ManyToOne(() => User, { onDelete: "CASCADE", nullable: false })
  @JoinColumn({ name: "user_id" })
  user?: Relation<User>
}
