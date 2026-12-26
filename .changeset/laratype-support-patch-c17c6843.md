---
"@laratype/support": patch
---

Bump dotenv to ^18.0.10 and load the env file with configDotenv(): DOTENV_* / DOTENV_CONFIG_* variables and DOTENV_KEY are ignored by loadEnv(), while values already set are still kept. A .env.vault is never selected or read, in any case: vault users must ship a plain env file.
