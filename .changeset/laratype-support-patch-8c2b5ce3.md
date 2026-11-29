---
"@laratype/support": patch
---

A7 #338 round 1: add loadEnvOnce(container), which loads the env file once per app boot, so PassportServiceProvider.register() can load app/config/auth.ts's environment even when a provider list puts it before EnvLoadServiceProvider. loadEnv passes explicit dotenv options, so DOTENV_* environment variables cannot override platform values.
