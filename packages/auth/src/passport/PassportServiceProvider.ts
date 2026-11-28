import passport from "passport";
import type { Model } from "@laratype/database";
import { ServiceProvider, type LaratypeConfig as Config, manifestEntry, loadDefault, loadEnvOnce } from "@laratype/support";
import AuthManager from "../guard/AuthManager";
import PassportGuard from "../guard/PassportGuard";
import { AUTH_CONFIG } from "../guard/tokens";
import type { GuardName } from "../Register";
import { PASSPORT, type PassportInstance } from "./tokens";
import { authenticate, initialize, storeManagement } from "./middleware";


export default class PassportServiceProvider extends ServiceProvider {

  /** The guards whose strategy this boot registered, so `down()` removes exactly those from this app's instance. */
  private readonly registered: string[] = [];

  /** This app's passport instance, created and bound by `register()` (A7 #338). */
  private instance!: PassportInstance;

  /** Binds this app's passport instance, `AUTH_CONFIG` and the `AuthManager` singleton from app/config/auth.ts (A4 #151). */
  public async register() {
    // app/config/auth.ts and the PersonalAccessToken model, from the app manifest (docs/v1/build.md › Plugin chain)
    const authEntry = manifestEntry('configs', 'auth');
    if(!authEntry) throw new Error("app/config/auth.ts not found: the app manifest has no auth config");

    // One Authenticator per app boot (A7 #338): the module-global `passport` is shared by every app in the process, so the
    // last boot would win and a guard removed from app/config/auth.ts would keep the strategy of the earlier boot.
    // Bound before any boot() so Passport.authenticate and every provider's boot() resolve this app's instance.
    this.instance = new passport.Passport();
    this.app.instance(PASSPORT, this.instance);

    // Every register() runs before any boot() (K1 #152's ConfigLoadServiceProvider included), so config('auth') is not
    // loaded yet: the config comes from the manifest, and K1 loads the same module later for config('auth').
    // EnvLoadServiceProvider.register() usually loaded the env file already (it is first in the kernel's list), but a
    // list that puts this provider first still gets it: loadEnvOnce() is a no-op after the boot's first load (A7 #338).
    loadEnvOnce(this.app);
    const authConfig = await loadDefault<Config.Auth>(authEntry);

    const personalModel = manifestEntry('models', 'PersonalAccessToken');
    const tokenModel = personalModel ? await loadDefault<typeof Model>(personalModel) : undefined;

    this.app.instance(AUTH_CONFIG, authConfig);
    this.app.singleton(AuthManager, (app) => new AuthManager(app.make(AUTH_CONFIG), tokenModel));
  }

  /** Registers the strategy of every passport guard under the guard's name, on this app's instance. */
  public async boot() {
    const auth = this.app.make(AuthManager);

    // Own guards only, as AuthManager.guard() resolves them: an inherited key is not a guard of app/config/auth.ts
    for (const guardName of Object.keys(auth.config.guards)) {
      // The guard names come from the same app/config/auth.ts the app registers in `Register['guards']`
      const guard = auth.guard(guardName as GuardName);
      if(guard instanceof PassportGuard) {
        // PassportGuard.register() reads only use(); its public parameter stays PassportStatic, the module singleton's
        // type, so every caller keeps its signature while the strategy goes to this app's instance
        guard.register(this.instance as unknown as passport.PassportStatic, storeManagement);
        this.registered.push(guardName);
      }
    }

    // Passport.authenticate() calls the adapter directly; this keeps `container.make(PASSPORT).authenticate()` working too
    this.instance.framework({
      initialize,
      authenticate,
    });
  }

  /** Unregisters the strategies this boot added from this app's instance: a dev restart or a second test boot starts clean. */
  public async down() {
    // Only a boot that started has an instance to clean; bootProviders() skips the down() of a failed register()
    if(!this.instance) return;
    for (const guardName of this.registered) {
      this.instance.unuse(guardName);
    }
    this.registered.length = 0;
  }

}
