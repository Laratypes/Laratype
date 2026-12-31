import { randomBytes } from "node:crypto";
import type { Container } from "@laratype/core";
import { DataSource, QueryFailedError } from "@laratype/database";
import { Hash } from "@laratype/support";
import GoogleAccount from "../../models/GoogleAccount";
import User from "../../models/User";

/** The claims the example reads from an ID token. */
export interface IdTokenClaims {
  readonly sub?: unknown;
  readonly email?: unknown;
  readonly email_verified?: unknown;
  readonly given_name?: unknown;
  readonly family_name?: unknown;
}

interface Identity {
  readonly issuer: string;
  readonly subject: string;
}

const isUniqueConflict = (error: unknown) =>
  error instanceof QueryFailedError
  && ((error.driverError as { code?: unknown }).code === "ER_DUP_ENTRY"
    || error.driverError.message.includes("UNIQUE constraint failed"));

const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : null);

const linkedUser = async (db: DataSource, { issuer, subject }: Identity): Promise<User | null> => {
  const link = await db.getRepository(GoogleAccount).findOneBy({ issuer, subject });
  // Issuer and subject match exactly, case included
  if (!link || link.issuer !== issuer || link.subject !== subject) return null;
  return db.getRepository(User).findOneBy({ id: link.user_id });
};

const createLinkedUser = async (db: DataSource, identity: Identity, email: string, claims: IdTokenClaims) => {
  // The account has no password anyone knows
  const password = await Hash.makeAsync(randomBytes(32).toString("base64url"));
  return db.transaction(async (manager) => {
    const users = manager.getRepository(User);
    const user = await users.save(users.create({
      email,
      password,
      firstName: text(claims.given_name),
      lastName: text(claims.family_name),
      age: null,
      isActive: true,
    }));
    await manager.getRepository(GoogleAccount).insert({ ...identity, user_id: user.id });
    return user;
  });
};

/**
 * The user of a Google identity, created on its first sign-in with a verified email. An email a local user already has
 * is refused (`null`): accounts are never linked by email.
 */
export const findOrCreateGoogleUser = async (app: Container, issuer: string, claims: IdTokenClaims): Promise<User | null> => {
  const subject = text(claims.sub);
  if (!subject) return null;
  const identity = { issuer, subject };
  const db = app.make(DataSource);
  const linked = await linkedUser(db, identity);
  if (linked) return linked;
  const email = text(claims.email);
  if (claims.email_verified !== true || !email) return null;
  try {
    return await createLinkedUser(db, identity, email, claims);
  } catch (error) {
    if (!isUniqueConflict(error)) throw error;
    // Either a parallel sign-in of this identity created the link, or the email belongs to someone else
    return linkedUser(db, identity);
  }
};
