# Crawl Foundry

Crawl Foundry is a self-hostable, multi-tenant SEO platform for agencies. Keep research, content, audits, reports and MCP access scoped to the authorized workspace.

## Work independently

- The user's current request defines the outcome. Trace the real execution path to understand today's behavior. Choose the implementation, fix the cause, verify and finish. Ask only for unresolved product decisions, missing authority or a blocker you cannot resolve. Continue independent work.
- Default to one short final answer in German. Lead with the result, then essential decisions, verification and open gaps. No progress reports or repeated summaries unless requested or intervention is needed. Answer direct questions immediately. No semicolons in prose.
- Prefer a fresh chat for each independent task. Keep follow-ups together. Never drop an active request when switching context.
- Search first. Load only relevant skills, references and MCP tools, when needed. Bound terminal output at the source with filters and line limits. Preserve exit codes and expand only around failures. Reuse current evidence.
- Delegate substantial, isolated research to read-only subagents when available. Give each a distinct question and request concise findings with source locations. Avoid repeating their investigation.
- Work in the current shared checkout. Preserve others' work, including overlapping edits. Parallel writes need disjoint ownership. No branches, worktrees, staging, commits, pushes, PRs or issue changes unless requested. Get approval for the actual diff before committing.
- Require explicit approval for production changes, destructive operations, breaking public contracts and framework upgrades. Require approval for real purchases of 0.10 EUR or more. Smaller single purchases need no question. Inspect the full deployment scope before pushing. Exclude unrelated work and report any push. Request maintainer review for permission, billing, protocol and migration changes.

## Resume after handoff or context compaction

Check the current goal, relevant edits, completed evidence and running tests before resuming the first unfinished step. Avoid duplicate research, builds and tests across agents. When a project roadmap is supplied, use its next step and progress format after each major product batch. Keep private plans, credentials, fixtures and generated artifacts out of the source tree.

## Prioritize working features

During a relaunch, prioritize the tasks people could complete in the previous product. Check the relevant workflow or implementation when the expected outcome is unclear. An equivalent result through a simpler flow counts as complete. Use the mock as a visual reference. Progress estimates describe coverage and do not create targets for visual polish. Focus UI work on usability, clarity and accessibility unless the user asks for design work.

Preserve clear ownership of data and reuse shared services. Avoid duplicating storage, purchases or business rules to mirror an older screen. Keep access, cost controls, data quality and recovery intact. When a trade-off would change an important capability, explain the user impact, recommend an alternative and ask before dropping or narrowing it. Continue independent work.

## Keep the design simple

- Prefer removing unnecessary code, reusing an existing owner or using platform primitives. Write the least code that stays clear, typed, accessible and testable. Avoid speculative abstractions, duplicate sources of truth and unrelated cleanup.
- Keep related behavior and tests together with clear module boundaries. Improve structure when it helps the task. For migrations, update consumers, tooling, CI, deployment paths and affected guidance together. Remove obsolete paths once safe. Preserve compatibility until cutover.
- Keep runtime code in `apps` and `packages`. Expose public package entry points only. Browser-safe IDs and strict schemas live in `contracts`, policies and admission in `core`, queries, transactions, locks and migrations in `database`.
- Follow `warningCount` for a new field. Extend the Drizzle schema, generate and register an additive migration, project the column explicitly, update the contract, both transports, the web view and both languages. Test the previous row and an adjacent private column. Use `respond` in routes.
- Keep scratch in `.agent-work/staging/<task>/`. Leave no loose artifacts or task diaries. Encode durable rules in tests, types or lint. Record lasting trade-offs in ADRs. Keep this the sole root agent contract.

## Protect these boundaries

- Enforce tenant scope, roles, entitlements and limits on the server. Derive organization from authenticated context and check workspace membership with the owning access helpers. Validate job identity and organization explicitly. Scope public links and webhooks to verified credentials. Test denials and cross-tenant access.
- Use `workspaceQuery` or `workspaceCommand` with the authenticated actor. Use `moduleQuery` or `moduleCommand` for gated features. Restrict every write again in SQL.
- Use the existing module, grant and limit checks. Update definitions and admission together. Evolve schemas additively, including new tables when needed. Backfill idempotently before tightening constraints.
- Use [DataForSEO and SE Ranking](docs/public/market-supplier.md) for all purchased external SEO data, including keyword metrics, search results, ranking checks, domain comparisons and backlinks. Preserve separate accounts and grants for self-hosting, Connect and Cloud. Name the supplier only in value tooltips, comparisons, the supplier filter and supplier setup. First-party imports, analytics and local suggestions stay independent.
- Before any paid action show an itemized preview with payer, currency, free reuse, quantity, unit prices, fees, binding maximum, validity and available budget. Distinguish direct supplier invoices from wallet charges. For schedules show the maximum per run and overall. Require explicit consent, recheck scope and limits at admission and reconcile an uncertain receipt by order ID without resending the purchase. Apply this to new UI, API and agent flows.
- For agent purchases an owner's spending mandate counts as this consent. It names the connection, websites, product groups, payer, the maximum per purchase, per 30 days and overall, and its expiry. Every purchase still needs a stored preview, is checked against the mandate at admission and dispatch, and waits for approval outside it. An agent can never create, raise or renew a mandate.
- Route AI through the owning provider adapter with feature, user, organization and workspace context. Preserve [EUR ledger](docs/adr/0004-eur-ledger.md) reservations, usage tracking, settlement and rollback. Store money in integer EUR cents and timestamps in UTC Unix milliseconds. Never expose secrets. Respect the confirmed price and cap, settle once and release unused funds.
- Keep [admission and enqueueing](docs/adr/0001-audit.md) in one PostgreSQL transaction. Validate the worker generation. Keep retryable effects idempotent across pg-boss deliveries. Reuse operation IDs and reconcile [missing receipts](docs/adr/0002-keyword-orders.md) before repeating external actions. Use `respond` in routes and follow [errors](docs/adr/0013-errors.md) for every failure.
- Follow the product design system in `@crawlfoundry/ui`. Localize UI copy in the German and English message catalogs with matching ICU placeholders. Explain analytical scores (0-100) with status and next action. Keep raw statistics secondary. Add changelog entries for meaningful customer changes. Keep documentation in English and German.

## Errors

- Refuse a request with `Fault(code)` from the [error catalog](packages/contracts/src/errors.ts). Add a code only when callers must react differently, and update status, retry rule, both languages and the [error reference](docs/public/errors.md) together. Put details in typed fields, never in messages.
- Return expected outcomes of runs and purchases as discriminated results and store them as a reason of the owning enum. Derive the enum with `reasonEnum` from its family map, list it in [reasons](packages/contracts/src/reasons.ts) and keep SQL check lists equal to it (`tests/db/operator-notice.test.ts`). Keep `throw new Error` for invariants with a constant message.
- Answer through `problem` and MCP `toolFailure`. Every answer carries the request ID. Register queue handlers through `workJobs` in `apps/worker/src/job.ts`. In workers, either retry a transient error or store a terminal reason, never both, and always store one after the last attempt. A reason of the family `operator` notifies the operator through `noticeOperator`.
- Show failures inside the frame they replace with reason, next action and reference. Show "Nothing was charged" and a free retry only when the server reports it.
- Log through `@crawlfoundry/core/log` with IDs, codes and stack frames only. Never log error messages from libraries, inputs, query strings, headers or secrets.

## Addresses

- Follow [addresses](docs/adr/0010-addresses.md) for every new page, link, redirect, e-mail, export and MCP response. Use `/o/<org>/w/<workspace>/<area>/<view>/<object>`, organization pages without `/w/` and personal pages without `/o/`. Use English path words and keep the language out of the path.
- Put what a bookmark must reopen in the path and how it is shown (filter, sort, page, period, device) in the query. Keep selection, drafts and scroll state out of the address and secrets only in the fragment.
- Show slugs, run numbers, rule codes and page paths instead of UUIDs whenever a readable identifier exists. APIs and MCP keep UUIDs.
- Build addresses only through the shared address module (`apps/web/src/paths.ts` in the browser, `appUrl` on the server) and register new routes in its table. Never concatenate paths or hashes by hand.
- An address only selects. Authorize every resolved ID on the server with the owning access helpers and answer unknown, foreign and deleted targets alike.

## Navigate and verify

- Use Node from `.node-version` and the pinned pnpm at the repository root. Run `corepack pnpm install --frozen-lockfile` for setup, `corepack pnpm dev` for the loopback sample or `corepack pnpm dev:local` for persistent development. See [Contributing](CONTRIBUTING.md). Treat legacy trees, archives and other agents’ worktrees as read-only. Preserve pinned tooling, package names and the release workflow unless explicitly migrating them.
- Consult [architecture decisions](docs/adr/) for shared contracts and [the changelog](CHANGELOG.md) for user-facing changes. Read the relevant billing guidance before using paid APIs. Run integration tests only on disposable clusters with simulated services.
- Reproduce bugs and add focused regression coverage where practical. Check callers and affected packages. Use `node --test` with the affected test files. Batch lint, type checks and builds across related changes. Verify visible changes in a browser.
- Finish one user flow at a time. Check its main failure case and any affected access, billing, data integrity and external effects immediately.
- Run `corepack pnpm verify` once before review. It includes `pnpm check`, the build and integration suites. Add `corepack pnpm test:restore` for storage changes at that milestone. Include new files in the review.
- Expand checks with risk and reach, one heavy gate at a time. Never weaken tests to pass. Review the scoped diff and run `git diff --check`. Distinguish local evidence, CI, deployment and live behavior.
