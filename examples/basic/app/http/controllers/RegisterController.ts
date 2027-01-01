import { errors } from "@laratype/contract";
import { Controller } from "@laratype/http";
import type { Ctx } from "@laratype/http";
import { toUserProfile } from "../../api/_schemas";
import registerContract from "../../api/register";
import User from "../../models/User";
import { EMAIL_TAKEN } from "../requests/RegisterRequest";

/** MySQL's refusal of a second row for a unique index. */
const isDuplicateEntry = (error: unknown) => (error as { code?: unknown } | null)?.code === "ER_DUP_ENTRY";

export default class RegisterController extends Controller {

  public async register({ body }: Ctx<typeof registerContract.register>) {
    // The 0.5 signup (POST /api/register) still persists through the User model; /api/users uses the demo UserService.
    try {
      return toUserProfile(await User.save({
        ...body,
        isActive: true,
      }));
    } catch (error) {
      // Two signups can pass RegisterRequest's rule together: the unique index refuses the second one
      if (!isDuplicateEntry(error)) throw error;
      throw errors.validation({ email: [EMAIL_TAKEN] });
    }
  }

}
