import { PASSPORT } from "@laratype/auth";
import { AppServiceProvider, Env } from "@laratype/support";
import GoogleStrategy from "passport-google-oidc";
import { findOrCreateGoogleUser, type IdTokenClaims } from "../services/google/accounts";
import LoginAttemptStore from "../services/google/loginAttempts";
import { googleCallbackUrl, googleConfigured, requireGoogleInProduction } from "../services/google/settings";
import { settleTokenRequests, type TokenClient } from "../services/google/tokenClient";

type Verified = (error: unknown, user?: unknown) => void;

/**
 * The claims of an ID token the strategy received from Google's https token endpoint (keep the default `tokenURL`).
 * Never pass it an ID token from any other source.
 */
const claimsOf = (idToken: string): IdTokenClaims =>
  JSON.parse(Buffer.from(idToken.split(".")[1]!, "base64url").toString());

/** Registers the `google` strategy on the app's passport instance (docs: examples/basic/README.md). */
export default class GoogleAuthServiceProvider extends AppServiceProvider {

  public boot() {
    requireGoogleInProduction();
    if (!googleConfigured()) return;

    const app = this.app;
    // The library picks the arguments by the function's arity: exactly these five
    function verify(issuer: string, _profile: unknown, _context: unknown, idToken: string, done: Verified) {
      // `done` is called exactly once, for a result and for an error
      new Promise<IdTokenClaims>((resolve) => resolve(claimsOf(idToken)))
        .then((claims) => findOrCreateGoogleUser(app, issuer, claims))
        .then(
          (user) => done(null, user ?? false),
          (error) => done(error),
        );
    }

    const strategy = new GoogleStrategy({
      clientID: Env.get("AUTH_GOOGLE_CLIENT_ID", ""),
      clientSecret: Env.get("AUTH_GOOGLE_CLIENT_SECRET", ""),
      callbackURL: googleCallbackUrl(),
      scope: ["profile", "email"],
      nonce: true,
      store: new LoginAttemptStore(app),
    }, verify);
    settleTokenRequests((strategy as unknown as { _oauth2: TokenClient })._oauth2);
    app.make(PASSPORT).use("google", strategy);
  }

  public async down() {
    this.app.make(PASSPORT).unuse("google");
  }

}
