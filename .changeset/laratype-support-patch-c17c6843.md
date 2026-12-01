---
"@laratype/support": patch
---

Bump dotenv to ^18.0.10 and load the env file with configDotenv(): DOTENV_* / DOTENV_CONFIG_* variables and DOTENV_KEY with a .env.vault are ignored by loadEnv(), while values already set are still kept.
