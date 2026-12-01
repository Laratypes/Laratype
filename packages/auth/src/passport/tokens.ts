import { token } from "@laratype/core";
import passport from "passport";

/** One app's passport instance, as `new passport.Passport()` builds it; the module singleton is `Passport.passport`. */
export type PassportInstance = passport.Authenticator;

/**
 * The app's passport instance, bound by `PassportServiceProvider.register()` (A7 #338). One `Authenticator` per app
 * boot, so two apps in one process never share strategies; the module-global `passport` stays the 0.5 export.
 */
export const PASSPORT = token<PassportInstance>("auth.passport");
