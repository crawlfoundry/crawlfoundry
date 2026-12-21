# Database installation and upgrades

[Deutsch](de/datenbankstart.md)

Use the normal [installer](installation.md). Keep the original numbered history and all SQL files in the release. On an empty database the [runner](../packages/database/src/migrate.ts) verifies the first 327 names and SHA-256 digests in order, validates the [generated schema](../packages/database/migrations/compact/327.sql), builds the final application objects and records each original digest. It sets the installation identity, access policy and initial price time locally. The pinned pg-boss version creates its own schema and queues. The generated SQL supplies their application permissions.

The application schema, seed rows, history and later migrations share a single transaction. A failed initial install can leave the queue schema and an empty history table. Correct the cause and retry with the same verified release. If validation reports drift, stop and check the package against the signed release. Preserve the installation and its backup. Never edit checksums or run the generated SQL manually.

Installations with any recorded step continue through their pending migrations. Recovery keeps the existing quarantine and epoch rotation. For a change after step 327, append a migration to [history.ts](../packages/database/src/history.ts) and follow [Contributing](../CONTRIBUTING.md). The compact schema stays fixed.

The packaged operator checks the entire ordered migration plan, including steps after 327. Missing, changed or unexpected files in its migrations directory stop validation. With empty history it also checks ownership and grants on the history table, rejects unrelated schemas and refuses queues with outstanding jobs or unknown names. Preserve any unexpected database for inspection. Use a separate empty database for a new installation.

## Reproduce the comparison

Run from the checkout with the pinned Node version and dependencies. These commands create disposable PostgreSQL 18 clusters on loopback.

```sh
node tools/generate-compact.ts
node --test --test-concurrency=1 tests/db/migration-catalog-install.test.ts tests/db/restore.test.ts tests/fast/release.test.ts
node --test --test-concurrency=1 tests/db/packaged-operator.test.ts tests/fast/archive.test.ts tests/fast/backup-streams.test.ts
node tools/measure-install-template.ts --tables
```

The first command rebuilds the schema from the historical chain in memory and checks it against the committed file. The tests compare the catalog, including owners, grants, policies and triggers, and all initial table and sequence contents at 327 and after subsequent upgrades. They check installation-specific epochs and times separately. The last command also compares four login roles across independent clusters. Its archive is a local rehearsal fixture.

The operator test builds the command from the server entry point and uses the migration files prepared for Docker. It redirects the database port and name to a disposable local cluster. It checks package tampering, backup metadata and restore quarantine on a PostgreSQL copy. The archive and stream tests run separately. A full restore from a dump in Docker still requires a deployment rehearsal.

The measurement lists every object checked for initial data, including empty tables defined directly in SQL. It reports database size in bytes and elapsed time for one compact installation and a two-step historical installation (first migration, then upgrade). These observations vary with the host and include queue initialization.

Only maintainers changing the generator need `node tools/generate-compact.ts --write`. Review the generated diff and the digest in [compact.ts](../packages/database/src/compact.ts) together. The schema contains final definitions, including changes made dynamically by the old migrations. An `@body` reference identifies an unchanged function body by one-based migration number, zero-based offset and length in UTF-16 code units after LF normalization. This keeps the original SQL as the source for those bodies. The runner resolves references only after verifying the schema and the entire prefix.
