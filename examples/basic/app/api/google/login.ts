// app/api/google/login.ts → /api/google/login, route name google.login.handleGoogleLogin
import { defineContract, endpoint } from "@laratype/contract";
import { CallbackResponse } from "../_schemas";
import type { Prefix } from "./$types";

/** Starts a Google sign-in: the middleware answers the redirect to Google. */
export default defineContract<Prefix>()({
  handleGoogleLogin: endpoint.get("/").throttle({ limit: 5, per: "1m" }).response(CallbackResponse),
});
