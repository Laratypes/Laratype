
declare module 'passport-google-oidc' {
  type Verify = (
    issuer: string,
    profile: unknown,
    context: unknown,
    idToken: string,
    done: (error: unknown, user?: unknown) => void,
  ) => void;
  const GoogleStrategy: new (options: object, verify: Verify) => import('passport').Strategy;
  export default GoogleStrategy;
}

declare module 'passport-local' {
}