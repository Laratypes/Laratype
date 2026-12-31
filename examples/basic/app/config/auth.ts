import { type LaratypeConfig as Config, Env } from "@laratype/support";
import User from "../models/User";
import Admin from "../models/Admin";

export default {

  default: {
    guard: Env.get('AUTH_GUARD', 'web')
  },
  
  guards: {
    web: {
      provider: User,
      verification: 'jwt',
    },
    admin: {
      provider: Admin,
      verification: 'jwt',
    }
  },

} satisfies Config.Auth
