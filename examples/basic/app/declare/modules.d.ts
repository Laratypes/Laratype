
declare module 'passport-google-oidc' {
  const GoogleStrategy: new (options: object, verify: (...args: any[]) => void) => import('passport').Strategy;
  export default GoogleStrategy;
}

declare module 'passport-local' {
}