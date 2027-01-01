// The part of `passport-local` that the tests construct: the repository does not install its types
declare module 'passport-local' {
  import type { Strategy as PassportStrategy } from 'passport'

  type Verified = (error: unknown, user?: unknown) => void

  export default class Strategy implements PassportStrategy {
    constructor(verify: (username: string, password: string, done: Verified) => void)
    constructor(
      options: { usernameField?: string; passwordField?: string },
      verify: (username: string, password: string, done: Verified) => void,
    )
    authenticate: PassportStrategy['authenticate']
  }
}
