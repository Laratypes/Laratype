At the repo root, install and build the workspace packages first (sauf runs from its `dist`):
```
bun install
bun run build && bun run build:type
```

The example uses the v1 project layout (`docs/v1/overview.md` › Project structure): contracts under `app/api/`, controllers, middleware and resources under `app/http/` (request validation now lives in the contract body schemas), models, policies, providers and services under `app/`, routes and config under `app/routes/` and `app/config/`, and factories and seeders under `database/`.

The DB-backed routes (`POST /api/register`, `POST /api/admin/register`, `POST /api/login`, `POST /api/login/manual`, `POST /api/admin/login`, `GET /api/admin/admins/:admin`, `GET /api/google/login`, `GET /api/google/callback`) connect to MySQL (`DB_HOST`, `DB_PORT`, `DB_USERNAME`, `DB_PASSWORD`, `DB_DATABASE`; defaults `localhost:3306`, `root`, no password, database `test`, in `app/config/config.ts`). Google sign-in reads `AUTH_GOOGLE_CLIENT_ID`, `AUTH_GOOGLE_CLIENT_SECRET` and `AUTH_GOOGLE_CALLBACK_URL` (see [Google sign-in](#google-sign-in)). Set them in your environment or an `.env` file in `examples/basic`. Google sign-in is skipped when the client id or secret is missing only in an explicit non-production environment: `sauf dev` (`__PROD__ === false`), or `development`/`test` in `NODE_ENV` or `APP_ENV`. A `production` in either variable wins and requires them, and any other value (`local`, `staging`, unset) alone is treated as production and fails the boot until the credentials are set.

`GET /api/users` and `POST /api/users` use the in-memory `UserService` and are **behind the contract's auth capability**: send a bearer token. The signup and login routes are contracts too; they stay DB-backed, so they need MySQL for a successful sign-in. `/api/users` is a demo store, not a database: it starts empty on each boot, has no size limit, and is reachable only by an authenticated caller.

Then start the example:
```
cd examples/basic
bun run dev
```

```
open http://localhost:3000
```

The route surface:

| Method and path | Auth / policy |
|---|---|
| `GET /api/users`, `POST /api/users`, `GET /api/users/:id` | `auth: true` + `UserPolicy` (`index` / `store` / `show`) |
| `GET /api/me` | `auth: true` |
| `POST /api/register`, `POST /api/login`, `POST /api/login/manual`, `GET /api/google/login`, `GET /api/google/callback` | public; the credential and Google routes are rate-limited to 5 requests a minute per client |
| `POST /api/admin/login` | public, rate-limited to 5 requests a minute per client |
| `POST /api/admin/register` | `auth: 'admin'` + `AdminPolicy.register` (an existing admin creates admins) |
| `GET /api/admin/me` | `auth: 'admin'` + `AdminPolicy` |
| `GET /api/admin/admins/:admin` | `auth: 'admin'` + `AdminPolicy`, explicit `r.bind({ admin: ... })` |
| `GET /api/greeting`, `GET /api/posts`, `POST /api/posts` | public |

### Google sign-in

| Variable | Value |
|---|---|
| `AUTH_GOOGLE_CLIENT_ID`, `AUTH_GOOGLE_CLIENT_SECRET` | the OAuth client of your Google Cloud project. Required in production. |
| `AUTH_GOOGLE_CALLBACK_URL` | required with them: the absolute URL of the callback route, e.g. `https://app.example.com/api/google/callback`. `https`, or `http` for `localhost`, `127.0.0.1` and `[::1]` only; no credentials, query or fragment. Register the same URL with Google. Any other value fails the boot. |

This is example code for the flow, not a production-ready sign-in.

Run `bunx sauf db:init` to create the tables, `google_accounts` and `google_login_attempts` included.

`google_accounts.user_id` is a foreign key to the `user` table. On a database whose `google_accounts` table has no such
key yet, `db:init` adds it, and fails while a row names a user that does not exist. Delete those rows first:

```sql
DELETE FROM google_accounts WHERE user_id NOT IN (SELECT id FROM user);
```

| Route | What it does |
|---|---|
| `GET /api/google/login` | redirects to Google and sets the `__Host-google_login` cookie |
| `GET /api/google/callback` | answers `{ user, token }`, like the password login |

- `HEAD` on either route answers 405 with `Allow: GET`: it starts no login and leaves the state and cookie as they are. It counts against the route's 5 requests a minute, so a request over that limit gets 429.
- A callback without a valid, unused, unexpired state from the same browser is refused. A state lasts 10 minutes and only the last login started in a browser can finish.
- The start route refuses a request that carries `code`, `state` or `error`. The callback needs exactly one `code` and one `state`, and refuses an `error`.
- An account is identified by Google's issuer and subject. The first sign-in creates a user, and needs a verified email.
- A sign-in whose email belongs to an existing user is refused: accounts are never linked by email.
- 401, the same for each: a state or cookie that does not match, a missing or repeated `code` or `state`, an `error` from Google, an ID token with a wrong issuer, audience or nonce (a missing nonce included), or an expired one, an unverified or missing email, an email that belongs to another user.
- 500, the same generic body for each: Google's token endpoint rejects the code, cannot be reached, has not answered in full after 10 seconds, or sends an answer that cannot be read; the ID token is missing or cannot be read, has no `iss`, `sub`, `aud`, `exp` or `iat` claim, or has an `aud` that is neither a string nor a list; or the database fails. 503: the client id or secret is not set.
- A rate-limited callback (429) leaves the cookie, which then expires by itself after 10 minutes.
- The callback URL is written in normalized form (lower-case host, no default port), as a URL parser prints it: with `//`, and without spaces around it.

The `__Host-` cookie is `Secure`: on `http://localhost` it works only in a browser that accepts secure cookies from localhost.

### The first admin

There is no public admin signup: `POST /api/admin/register` needs an admin token, so a fresh database gets its first
admin from `database/seeders/AdminSeeder.ts`. Set the credentials in the environment or an uncommitted `examples/basic/.env`
(the seeder reads `ADMIN_EMAIL` and `ADMIN_PASSWORD`, it has no hard-coded account) and run it once:

```
ADMIN_EMAIL=admin@example.com
ADMIN_PASSWORD=<a strong password>
```

```
cd examples/basic
bunx sauf db:seed --class AdminSeeder
```

The seeder hashes the password through `Admin.save()` and does nothing when that email already exists. `db:seed`
without `--class` still runs `DatabaseSeeder` (the users/posts seeders) and creates no admin.

`ADMIN_PASSWORD` must be 8 to 128 characters (the register and login bounds). Remove `ADMIN_PASSWORD` from `.env`
after seeding: the account keeps its hash, and nothing else reads the plain value.

Production build and start:
```
cd examples/basic
bun run build          # sauf types:generate && tsc -b ./tsconfig.build.json && sauf build
bun run start          # node ./dist/index.js
bun run saufx -- route:list   # the sauf CLI of the build (node ./dist/cli.js)
```

A controller with constructor dependencies (`GreetingController`, `UserController`) does not work in the production
build yet ([#126](https://github.com/Laratypes/Laratype/issues/126)): its routes that reach it answer 500. `sauf dev` runs them.

Tests, at the repo root (`bun run test --run` runs them with the rest):
```
bunx vitest run --project examples
```

The tests boot the app from sauf's app manifest with every provider of `app/config/providers.ts` (none stubbed), and drive the contracts through `app.request()`, `@laratype/client` and a real socket on port 0. They generate `$types.d.ts` and `$api` first, the same scan `sauf dev` runs. They need neither Google credentials (Google sign-in is skipped outside production, and its tests use an in-process token endpoint and `node:sqlite`) nor MySQL: `DatabaseServiceProvider` logs the connection error and lets the boot finish. The authenticated cases swap the app container's `AuthManager` for one whose `TokenGuard` verifies real JWTs against in-memory provider rows (`__tests__/support/auth.ts`); only the provider's user lookup is in memory. `__tests__/password-login.test.ts` runs the password logins with the guards of `app/config/auth.ts` over `node:sqlite`. A test run writes its log under `examples/basic/storage/logs`, which git ignores.

**Not ported (no v1 API yet):**

- The Google routes run a passport strategy (`Passport.authenticate()`) from a `Middleware` class that answers with `response()` (`app/http/middleware/Middleware.ts`). v1 has no OAuth sign-in API, and a `defineMiddleware()` handler does not receive the response context `Passport.authenticate()` runs with. No issue yet.
- `app/config/config.ts` stays one file that the framework reads with `Config.get()`, and values are read with `Env.get()`: v1 has no typed accessor for the environment. No issue yet.
- The models declare `static fillable`. Typed `fillable` and `hidden` are [#146](https://github.com/Laratypes/Laratype/issues/146).
- `database/` uses `Factory`, `Seeder` and `UseModel`. Their v1 port is [#149](https://github.com/Laratypes/Laratype/issues/149).

`app/routes/console.ts` does not register `auth:publish` (`PublishCommand` of `@laratype/auth`): the example already has its model, `app/models/PersonalAccessToken.ts`, and the manifest refuses a second model of that name. #419 covers the command.

**This example is a demo, not a production-hardened app.** Its `Route.api` routes enforce the contract's auth, authorization policies and query/body schemas, but `/api/users` is an in-memory store and the DB routes need MySQL. `PATCH` and `DELETE /api/users/:id` have no v1 endpoints yet. Don't deploy it.
