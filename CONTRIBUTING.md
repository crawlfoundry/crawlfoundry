# Contributing

## Report a problem

Use the [bug report](.github/ISSUE_TEMPLATE/bug.md) in English or German. For a security issue, follow [SECURITY.md](SECURITY.md) privately.

For the [self-hosted Docker preview](docs/public/installation.md#install-published-images), no source checkout is needed. On the same Docker host, reuse the verified installer command for your installation. Replace the final `install` with `status` and keep the same `--name NAME` if you chose a volume name. Report only the `version` field. The full output includes your installation address. Exit code 2 can mean setup or the first verified backup is still pending.

## Set up the source checkout

Use the repository root, the Node version from `.node-version` and the pinned Corepack version of pnpm on x64 Windows or Linux. No existing database credentials are required. Agents also follow [AGENTS.md](AGENTS.md).

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm exec playwright install chromium firefox webkit
```

On Linux the browsers also need their system libraries.

## Run it locally

`corepack pnpm dev` starts the disposable demo on port 3100, see [the overview](README.md#try-the-demo). `corepack pnpm dev:local` starts a persistent installation on port 3101 for one person. Its database, keys and settings live in `CrawlFoundry/developer` under the local application data directory. Keep that directory private and make your own backup of data you rely on.

- Press Ctrl+C in the terminal running the demo or the persistent installation. `corepack pnpm dev:stop` targets only the persistent installation on port 3101.
- Local automatic backups need PostgreSQL 18 `pg_dump` and `pg_restore`. Setup shows the same backup state as `GET /api/v1/operator/backup` in an operator session. Missing tools mean `unavailable`. Waiting for the first verified backup is normal.
- Agent and backup notices use the operator account language. An account without a saved choice receives both languages in one email.
- After a schema change run `corepack pnpm dev:update` while stopped. It refuses outstanding jobs and copies the database inside the same cluster first. If it is interrupted, run it again.
- The agents of the Action Center run with it. They call models through the account under **Settings → Operator → Providers** and spend real money, but only for a start or schedule somebody confirmed. `CF_AGENT_WORKER=0` leaves them out. The demo has them only with `CF_AGENT_WORKER=1`.

Optional sources are private files in the same directory. Restart after a change.

| File or command                             | Purpose                                                                                                                                                                                                           |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `google.json`                               | Google sign-in with `clientId`, `clientSecret` and a boolean `testing`. Register the callback `http://127.0.0.1:3101/api/v1/google/callback`.                                                                     |
| `google-local.json`                         | Alternative for a client with an HTTPS localhost callback. Holds the paths `env`, `cert`, `key` and `testing`. The environment file supplies the three `GOOGLE_SEARCH_CONSOLE_` values.                           |
| `autocomplete.json`                         | [Keyword suggestions](docs/public/providers.md#keyword-suggestions)                                                                                                                                               |
| `corepack pnpm providers:import`            | Reads provider keys from standard input, see [`tools/provider-import.ts`](tools/provider-import.ts)                                                                                                               |
| `corepack pnpm dev:tracking /path/to/umami` | Start the tracker before the app. Run `corepack pnpm dev:tracking --stop` to stop it.                                                                                                                             |
| `node tools/developer-link.ts`              | Links an existing Umami site. Takes `workspaceId`, `domain`, `id`, `address`, `scriptOrigin` and `token` as JSON on standard input. `--like WORKSPACE_ID` reuses a binding for another site of the same instance. |

Both `dev:tracking` and `test:tracking` take the root of a trusted Umami 3.5.1 checkout. Its standalone production build must contain `.next/standalone/server.js`.

## Checks

After installing the dependencies, run `corepack pnpm verify:local` with Docker (Linux containers) and Gitleaks 8.30.1 on PATH. The container builds from source, so no local build is needed. GitHub runs verification on pull requests to the public repository and on demand. Pushes do not start a run.

| Command                             | Scope                                                                                                                                                  |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm check`                        | Formatting, strict TypeScript, type-aware lint, documentation links, resolved imports, negative compiler, lint and bundler cases                       |
| `pnpm types`                        | Strict TypeScript with the fast `tsc-rs`, also part of `pnpm check`. `pnpm types:reference` repeats the check with the original compiler, as CI does.  |
| `pnpm verify`                       | Fast checks, production web bundle, HTTP and MCP contracts, database and browser suites                                                                |
| `pnpm verify:local`                 | Full verification plus history and source scans, licenses, compiler comparison and all three upgrade suites in an isolated Linux container.            |
| `pnpm test:db`                      | Snapshot drift, migrations, isolated PostgreSQL clusters, contention, termination, authorization and recovery                                          |
| `pnpm test:restore`                 | Rebuild and replay the integration suites on a copy of the previous schema. A separate populated backup checks revoked identities and removed records. |
| Installation tests                  | [Clean installation and proxy upgrades](docs/release.md#local-installation-tests) on a disposable Linux amd64 host with preloaded images.              |
| `pnpm test:tracking /path/to/umami` | Consent, visits, reports and disconnection with a disposable Umami                                                                                     |
| `pnpm measure:types`                | Cold build, label edit and contract edit in a temporary project copy                                                                                   |
| `pnpm test:release`                 | Additional [release gates](docs/release.md). Missing evidence blocks release.                                                                          |

Start with a small test from the repository root. Add `--web` for browser tests so they use the current web build, including on a fresh checkout.

```sh
corepack pnpm test tests/fast/docs.test.ts
corepack pnpm test --web tests/browser/team.test.ts
```

With no file or suite names, `corepack pnpm test --web` runs all suites. Tests that need a database share one server and get their own prepared database on it. `--parallel=n` sets how many processors the run keeps busy. Without it the run uses nine of ten, but no more than about one for each free gigabyte of memory. A file that leaves something open after its last test, reports nothing for three minutes or contains no test fails. A file that fails next to others runs again on its own after all others, and the end of the output shows its first error. On Windows `pnpm test:linux` takes the same arguments and is several times faster. It needs Docker. The demo and the tests ignore external database URLs. Only synthetic fixtures belong in tests.

`node --test tests/db/external-agent-local.ts` checks the agent client against a local model server. It needs `CF_TEST_AGENT_LAB=unmetered-loopback`, `CF_TEST_AGENT_PORT`, `CF_TEST_AGENT_MODEL` and `CF_TEST_AGENT_TOKEN`. Use a dedicated server without billing.

## Add a field to an audit

1. Edit [the audit schema](packages/database/src/audit-schema.ts). Run `pnpm --filter @crawlfoundry/database generate --name describe_change`. Review the SQL and append each new file once to [the migration list](packages/database/src/history.ts). Keep numbered files in Drizzle journal order. Leave existing migrations and their positions unchanged.
2. Follow `warningCount` in [the projection](packages/database/src/audit.ts) and [the contract](packages/contracts/src/audit.ts). Validate the use case, REST output and MCP tool schema. Prove that a private neighbor never crosses those boundaries.
3. Render the field in [the web app](apps/web/src/audit.tsx). Update the English and German messages together. Test missing values, access denial and a delayed response.
4. Run the checks above. Include the user impact, tests and remaining gaps with a change. Obtain explicit review for access, charging, migration or public contract changes. Do not send private logs or third-party data.

## Migrations and new installations

An empty database gets the first 441 steps as one [compact schema](packages/database/migrations/compact/441.sql). The [runner](packages/database/src/migrate.ts) verifies all original digests first and then applies later migrations in the same transaction. Existing installations run only their pending steps. The compact schema stays fixed, so every change is a new migration.

If validation reports drift, compare the package with the signed release. Never edit digests or run the generated SQL by hand. `node tools/generate-compact.ts` compares the committed schema with the history. Only maintainers changing the generator or moving the cut use `--write`. `tests/db/migration-catalog-install.test.ts` proves that both ways lead to the same schema.

## Documentation

- `docs/public` appears on the website, in English and with the same file names in German under `docs/public/de`. Write for people who use or operate Crawl Foundry. Link only within that folder or with a full address. Set only labels of the interface in bold.
- `docs` holds what contributors cannot see in the code, in English. Architecture decisions go to `docs/adr`.
- [`tests/fast/docs.test.ts`](tests/fast/docs.test.ts) checks links, anchors, commands and language pairs.

Report security issues privately as described in [SECURITY.md](SECURITY.md).
