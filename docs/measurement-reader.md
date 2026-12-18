# Share saved website metrics

[Deutsch](de/messwerte-lesen.md) · [Operator guide](installation.md)

An organization owner can give a named client four independent read permissions. Pick the website, copy its workspace ID from **Settings → General → Current selection** and open **Settings → Access**. Choose REST or MCP, enter the exact client name and check only the metrics it needs. Review the website, organization and permissions before you confirm.

The new key also reads audits and work packages. [Imported rankings and backlinks](market-reader.md) have a separate checkbox. Existing keys keep their original permissions. Each key works for one website, interface and client until it is revoked or reaches its chosen end date. Store it in the client's protected credential store. Send `Authorization: Bearer <key>` and `X-Crawl-Client: <client>` to the displayed address. Use the same name in the MCP handshake. Keep the key out of URLs and chat.

## Read a period

Use GET under `/api/v1/workspaces/{workspaceId}`. For Streamable HTTP, connect to `/mcp`, discover the available tools and pass `workspaceId` and numeric `span` on each call.

| REST example                       | MCP tool             | Permission     | Result                                                               |
| ---------------------------------- | -------------------- | -------------- | -------------------------------------------------------------------- |
| `/measurements/search?span=7`      | `search_days`        | `googleSearch` | Clicks, impressions, CTR (%) and average position                    |
| `/measurements/visitors?span=30`   | `visitor_days`       | `monitoring`   | Visitors, visits, page views, bounce rate (%) and duration (seconds) |
| `/measurements/visibility?span=90` | `visibility_summary` | `visibility`   | Saved answers, distinct questions and answers citing this website    |
| `/measurements/content?span=60`    | `content_summary`    | `content`      | Saved reviews and distinct pages reviewed                            |

The keys `7`, `30`, `60`, `90`, `180`, `365` and `480` each stand for that many days, never calendar months (see [Periods](periods.md)). Each window ends on the last reported date or, for document counts, today. For example, `30` ending on 31 March includes 2–31 March. The reader rejects `28`, custom dates, filters and refresh requests.

Example arguments for `search_days` follow. Replace the workspace ID with the selected website's ID.

```json
{ "workspaceId": "36bdc871-635c-4c72-85e9-bfa066ddc885", "span": 7 }
```

Daily results show the newest 31 dates first. Pass `nextCursor` as `cursor` on the same tool with the same key, workspace and span. Stop at `null`. If the report changes, restart without a cursor. The totals cover the entire period, including dates on other pages.

## Check coverage

- Compare `period`, `calendar`, `availableFrom`, `fetchedAt`, `observedDays` and `expectedDays`. Every report ends yesterday in UTC, the last complete day. Search Console uses Pacific dates and delivers final days about three days late: those days are listed without values and `observedDays` stays below `expectedDays`. Traffic keeps the source's dates. A report saved by an earlier version may still end partway through its last day: check `partialFinalDay` and `measuredThrough`. All timestamps are Unix milliseconds.
- A zero is a measured value. A missing or duplicate day has `values: null`. A `partial` report can still have a direct total. `stale` warns of old data or a failed update. Check `nextAction` in the website interface before drawing conclusions.
- `totalsBasis: report` identifies an exact saved total. `complete_days` uses all daily rows with impression-weighted positions and visit-weighted rates and durations. Unique visitors stay unknown on these shorter cuts. Never add daily unique visitors. `unavailable` means the saved values cannot establish the total.
- Visibility counts use observation time through `asOf` (UTC). Each answer citing the website or a subdomain counts once. With `citationMatch: stored_host`, the stored host must match the domain or a subdomain, ignoring case. Alternate domain spellings and explicit ports can cause missed matches. Brand mentions are outside this metric.
- Content counts use the last edit of each current review. Zero means no matching saved records.

The reader shares no search terms, individual visits, prompts, answer text, drafts or credentials through these tools. Each call costs zero cents and uses local records only. A client cannot refresh sources, start jobs or publish. New records can appear during the key's lifetime. Daily permissions require a saved report for the current connection and stop working when that connection is replaced. Disabling a module blocks its data.

Revoke the key under **Settings → Access**. Revocation blocks the next call, including a continuation. A client can retain earlier copies. REST returns 400 for an invalid cursor or span, 401 for a revoked or invalid key, 403 for a missing permission, 404 for another workspace and 409 for a concurrent change. Never switch websites automatically.

The [schemas](../packages/contracts/src/measurement-reader.ts) and [client tests](../tests/contracts/measurement-reader.test.ts) cover REST and the TypeScript MCP client over local Streamable HTTP with profiles `2025-11-25` and `2026-07-28`. Run `node --test --test-concurrency=1 tests/contracts/measurement-reader.test.ts tests/db/measurement-reader.test.ts` with dependencies installed. The tests use disposable PostgreSQL databases and synthetic provider responses.
