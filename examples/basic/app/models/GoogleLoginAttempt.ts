import { Model } from "@laratype/database"
import { Entity, PrimaryColumn, Column, Index } from "@laratype/database"

/** One started Google sign-in, consumed by its callback. Only hashes of the state and browser value are stored. */
@Entity("google_login_attempts")
export default class GoogleLoginAttempt extends Model {
  @PrimaryColumn({ type: "varchar", length: 64 })
  state_hash: string

  @Column({ type: "varchar", length: 64 })
  browser_hash: string

  @Column({ type: "varchar", length: 255 })
  nonce: string

  /** Milliseconds since the epoch, from the app's clock. Indexed: every start deletes the expired rows. */
  @Index()
  @Column({ type: "bigint" })
  expires_at: number
}
