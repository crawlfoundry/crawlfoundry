# Contributing

[Deutsch](docs/de/mitwirken.md)

Follow [the setup guide](README.md) first. Use the repository root and the pinned Corepack version of pnpm. No existing database credentials are required.

| Command              | Scope                                                                                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm check`         | Formatting, strict TypeScript, type-aware lint, resolved imports, negative compiler, lint and bundler cases                                            |
| `pnpm verify`        | Fast checks, production web bundle, HTTP and MCP contracts, database and browser suites                                                                |
| `pnpm test:db`       | Snapshot drift, migrations, isolated PostgreSQL clusters, contention, termination, authorization and recovery                                          |
| `pnpm test:restore`  | Rebuild and replay the integration suites on a copy of the previous schema. A separate populated backup checks revoked identities and removed records. |
| `pnpm measure:types` | Cold build, label edit and contract edit in a temporary project copy                                                                                   |
| `pnpm test:release`  | Additional release gates. Missing evidence blocks release.                                                                                             |

## Add a field to an audit

1. Edit [the audit schema](packages/database/src/audit-schema.ts). Run `pnpm --filter @crawlfoundry/database generate --name describe_change`. Review the SQL and append each new file once to [the migration list](packages/database/src/history.ts). Keep numbered files in Drizzle journal order. Leave existing migrations and their positions unchanged.
2. Follow `warningCount` in [the projection](packages/database/src/audit.ts) and [the contract](packages/contracts/src/audit.ts). Validate the use case, REST output and MCP tool schema. Prove that a private neighbor never crosses those boundaries.
3. Render the field in [the web app](apps/web/src/audit.tsx). Update the English and German messages together. Test missing values, access denial and a delayed response.
4. Run the commands above. Include the user impact, tests and remaining gaps with a change. Obtain explicit review for access, charging, migration or public contract changes. Do not send private logs or third-party data.

Only synthetic fixtures belong in tests. Report security issues privately as described in [SECURITY.md](SECURITY.md).

## Local builds and signed releases

For a personal installation see [the operator guide](docs/installation.md). `pnpm test:install:fresh` exercises a clean Linux installation. `pnpm test:install:browser` adds an upgrade behind both proxies. These checks use disposable data.

`pnpm package` creates a local source distribution. For verification set `CF_RELEASE_PUBLIC_KEY` to an independently obtained Ed25519 public key file and `CF_RELEASE_EVIDENCE` to a separate directory with the exact bytes of `release.json`, its detached `release.sig`, `measurements.jsonl` and detached `app.sig`, `worker.sig`, `browser.sig`. See [the record and image payloads](deploy/attestation.ts) and [the checkout checks](tools/release.ts). The bundle hash covers the contents of `dist`. Keep proofs outside it. Run `pnpm test:release` against the clean commit and preloaded images. Verify the package independently before executing its CLI. Supply both variables at install, restore and update to select signed digests. Never set them on the running services. Missing inputs block release. A local build cannot establish release provenance.
