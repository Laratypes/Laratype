import { FormRequest } from "@laratype/validation";
import type { FormRequestRules } from "@laratype/validation";
import type registerContract from "../../api/register";
import User from "../../models/User";

type Endpoint = typeof registerContract.register;

/** Neutral on purpose: a public signup must not say more about which addresses have an account. */
export const EMAIL_TAKEN = "This email address cannot be used.";

/** The signup's checks beyond the contract's schema, mounted with `r.request()` in app/routes/api.ts. */
export default class RegisterRequest extends FormRequest<Endpoint> {

  asyncRules(): FormRequestRules<Endpoint> {
    return {
      // A hint for the user only: the unique index on users.email is the guarantee
      email: async (email) => (await User.findOne({ where: { email } })) ? EMAIL_TAKEN : undefined,
    };
  }
}
