// app/api/google/callback.ts → /api/google/callback, route name google.callback.handleGoogleCallback
import { defineContract, endpoint } from "@laratype/contract";
import { LoginResponse } from "../_schemas";
import type { Prefix } from "./$types";

/** Where Google sends the browser back; it answers like the password login. */
export default defineContract<Prefix>()({
  handleGoogleCallback: endpoint.get("/").throttle({ limit: 5, per: "1m" }).response(LoginResponse),
});
