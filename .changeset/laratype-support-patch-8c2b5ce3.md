---
"@laratype/support": patch
---

A7 #338 round 1: add loadEnvOnce(container), which loads the env file once per app boot, so PassportServiceProvider.register() can load app/config/auth.ts's environment even when a provider list puts it before EnvLoadServiceProvider. loadEnv passes explicit dotenv options, so DOTENV_* environment variables cannot override platform values.

**Behaviour change:** an existing but unreadable env file (for example EACCES) now fails the boot, `sauf dev` and type generation with the read error, where it was ignored before; a missing file, or one that vanished before the read, still loads nothing.
