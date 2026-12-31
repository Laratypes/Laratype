import { Model } from "@laratype/database"
import { Entity, PrimaryGeneratedColumn, Column, Unique } from "@laratype/database"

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
}
