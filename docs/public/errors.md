# Errors

REST and MCP refuse a request with one of the codes below. Branch on `error`, never on `title`. Every response carries `X-Request-Id`. Quote it, or its first eight characters, when you report a problem. Send `Accept: application/problem+json` to receive that media type.

```json
{
  "type": "https://crawlfoundry.com/docs/errors#unavailable",
  "title": "Temporarily unavailable",
  "status": 503,
  "error": "unavailable",
  "requestId": "7f3a9c12-5d0e-4b8a-9a11-2f6c0f1e9b40",
  "retry": "later",
  "retryAfter": 30
}
```

`retry` says what to do next. `no`: the same request fails again, change the input or the permission. `now`: nothing happened, repeat it once. `later`: wait `retryAfter` seconds, which the `Retry-After` header repeats. `reload`: read the current state first, then decide. `invalid_request` may list `fields` with the path and the validation code of each invalid input. For programs on a connection a field may add `allowed`: the values of a choice or the names of the known fields, at most 20. The value you sent is never repeated. With `unavailable`, `fields` names the entry that could not be checked right now. `minimum` and `maximum` name the bound a value misses, with `unit` for `characters`, `entries` or `days`. A required field you left out has the code `required`. A period may answer `after_to`, `in_the_future`, `too_long` or `too_long_ago`. `not_found` for a website lists the websites of the connection under `allowed`, whether or not the one you named exists elsewhere. For an ID in a filter it names the field with the code `unknown`. With the code `ambiguous`, `matches` names the IDs a phrase could mean. Repeat the request with one of them. `conflict` and `detail_expired` may name a `reason`. `already_sent` means a purchase can no longer be cancelled because the request already reached the supplier. It finishes within seconds and nothing extra is charged. `sale_closed` means the operator does not sell answers of a chosen provider at the moment. Nothing was reserved or charged. Choose another provider or try again later. `needs_purchase` means this crawl costs money, so nothing was started. Ask for its preview and confirm that.

Purchases and schedules of programs name these reasons. In none of these cases was anything charged:

| `reason`             | What happened                                                               | What helps                                                                                       |
| -------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `preview_expired`    | The price of the preview is no longer valid. Comes with `detail_expired`    | Ask for a new preview and confirm it                                                             |
| `preview_outdated`   | The price or what it covers changed since the preview                       | For AI questions, `newMaximumCents` shows the higher price. Ask for a new preview and confirm it |
| `already_bought`     | The same was bought since the preview or is on its way                      | Look at the runs. A new preview shows what is still missing                                      |
| `insufficient_funds` | The balance no longer covers it. Comes with `limit_reached`                 | Top up the balance. A new preview names what is missing                                          |
| `paused`             | The schedule is paused, no run started                                      | Resume the schedule first                                                                        |
| `ended`              | The schedule ended, no run started                                          | Set it up again with a new end                                                                   |
| `already_running`    | A run of this schedule is still under way, no other one started             | Wait for this run                                                                                |
| `changed_since`      | Somebody changed the schedule after the version you sent, nothing was saved | Read the schedule again and send its new version                                                 |

`forbidden` and `limit_reached` may name `watching` when a program changes watched keywords or questions. `by: "schedule"` with the name of the `schedule`: a running paid schedule measures them at every run, so the change also needs the right to buy. With `limit_reached`, `room` says how many more its confirmed limit per run covers. `by: "campaign"`: an approved campaign still measures them. Nothing was changed.

`not_shared` with `report_private` means that purchased figures in the report cannot be shared by link or email. Custom text may also contain purchased figures. Check the client agreement for all relevant data in the reporting period and make sure each recipient has client access to the website.

`not_shared` with the `reason` `consent_missing` means that nobody has allowed programs to use bought data on this installation yet. Its administrator does it under **Settings** → **Operator** → **Providers** in the window of DataForSEO, with the box [Connected programs may read purchased data and buy more](providers.md#connected-programs). Nothing was charged. Send the request again afterwards. If `fields` names `supplier`, it is about SE Ranking, which has the same box in its own window.

A failed MCP tool call returns `isError: true`, the same fields in `structuredContent` and one line of advice. A refused purchase, a short supplier balance or a partial delivery are results of the tool, not errors.

Public crawls reject reserved names such as `example.com`, `.test`, `.invalid`, `.example` and `.localhost` with `invalid_request` and `retry: no`. The field `domain` carries `host_is_not_a_public_domain`. Choose a public domain or import an export. Explicit previews and samples still work.

Automatic backups report two distinct reasons in System, the operator notice and the backup log (`backup.verification_failed`).

- `check_start` means verification could not start. Download the app image again or update it.
- `restore` means the archive could not be restored or verified. Keep the last verified copy and back up again.

| Code                                                  | Status | Retry  | Meaning                                                                                                                                                                                                                                                   |
| ----------------------------------------------------- | ------ | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| <a id="invalid_request"></a>`invalid_request`         | 400    | no     | The input does not match the schema.                                                                                                                                                                                                                      |
| <a id="unauthorized"></a>`unauthorized`               | 401    | no     | Sign in again or use a valid key.                                                                                                                                                                                                                         |
| <a id="forbidden"></a>`forbidden`                     | 403    | no     | The role or key does not permit this action.                                                                                                                                                                                                              |
| <a id="not_found"></a>`not_found`                     | 404    | no     | The target does not exist or is not visible to you. Unknown, foreign and deleted targets look alike.                                                                                                                                                      |
| <a id="conflict"></a>`conflict`                       | 409    | reload | The state changed since you read it.                                                                                                                                                                                                                      |
| <a id="duplicate"></a>`duplicate`                     | 409    | no     | A name or entry that must be unique already exists. Choose another. New AI questions are named by their ID in `fields`.                                                                                                                                   |
| <a id="limit_reached"></a>`limit_reached`             | 409    | no     | A capacity is full: entries, parallel runs or a budget. Remove entries or raise the limit.                                                                                                                                                                |
| <a id="spending_limit"></a>`spending_limit`           | 403    | no     | You may not spend this amount from the organization's balance. An owner or admin can allow it.                                                                                                                                                            |
| <a id="not_shared"></a>`not_shared`                   | 403    | no     | The data exists, but bought data may not leave the app through this key. See it in the app.                                                                                                                                                               |
| <a id="mail_unavailable"></a>`mail_unavailable`       | 409    | no     | This action sends an email, but no mail server is set up.                                                                                                                                                                                                 |
| <a id="rate_limited"></a>`rate_limited`               | 429    | later  | Too many requests in a short time. Send the same request after `retryAfter` seconds.                                                                                                                                                                      |
| <a id="quotes_open"></a>`quotes_open`                 | 429    | later  | Too many unconfirmed price quotes are open. They expire within minutes.                                                                                                                                                                                   |
| <a id="detail_expired"></a>`detail_expired`           | 410    | no     | It is no longer kept or its time is up: details of an audit or older values, a price preview, a request for approval. Ask for a new preview or start again.                                                                                               |
| <a id="recovery_required"></a>`recovery_required`     | 503    | later  | The installation is locked for recovery or an update.                                                                                                                                                                                                     |
| <a id="unavailable"></a>`unavailable`                 | 503    | later  | A service needed for this request is unavailable right now.                                                                                                                                                                                               |
| <a id="not_configured"></a>`not_configured`           | 409    | no     | No source for this data is set up here, or it is switched off. The operator does it under **Settings** → **Operator** → **Providers**. With `fields`, only this value is missing here, such as `pdf` without a print service. `allowed` names the others. |
| <a id="service_stopped"></a>`service_stopped`         | 503    | later  | The market service of this installation is not running. The operator starts it with `cf.mjs start`.                                                                                                                                                       |
| <a id="internal_error"></a>`internal_error`           | 500    | now    | A defect. It was logged under the request ID.                                                                                                                                                                                                             |
| <a id="too_large"></a>`too_large`                     | 413    | no     | The request is larger than allowed. Split it.                                                                                                                                                                                                             |
| <a id="unsupported_version"></a>`unsupported_version` | 400    | no     | The client or protocol version is not supported.                                                                                                                                                                                                          |
