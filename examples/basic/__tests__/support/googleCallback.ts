import { PASSPORT } from "@laratype/auth";
import type { Container } from "@laratype/core";

type PassportCallbacks = {
  success(user: unknown, info?: unknown): void;
  fail(challenge?: unknown, status?: number): void;
  error(error: unknown): void;
  redirect(url: string, status?: 301 | 302 | 303 | 307 | 308): void;
};

export type GoogleStubAction =
  | { readonly kind: "success"; readonly user: unknown; readonly info?: unknown }
  | { readonly kind: "fail"; readonly challenge?: unknown; readonly status?: number }
  | { readonly kind: "error"; readonly error: unknown }
  | { readonly kind: "redirect"; readonly url: string; readonly status?: 301 | 302 | 303 | 307 | 308 };

export interface GoogleStub {
  /** Changes what the next request's `google` strategy does. */
  readonly install: (action: GoogleStubAction) => void;
}

/**
 * Replaces the app's registered Google strategy with an in-process stub (no network, no real credentials), using the
 * per-app passport instance the framework bound. The request adapter and `GoogleAuthentication` middleware run for real.
 */
export const installGoogleStub = (container: Container): GoogleStub => {
  let action: GoogleStubAction = { kind: "fail" };
  const strategy = {
    name: "google",
    authenticate(this: PassportCallbacks) {
      switch (action.kind) {
        case "success":
          this.success(action.user, action.info);
          return;
        case "fail":
          this.fail(action.challenge, action.status);
          return;
        case "error":
          this.error(action.error);
          return;
        case "redirect":
          this.redirect(action.url, action.status ?? 302);
          return;
      }
    },
  };
  const passport = container.make(PASSPORT) as unknown as { use(name: string, strategy: unknown): void };
  passport.use("google", strategy);
  return { install: (next) => { action = next; } };
};
