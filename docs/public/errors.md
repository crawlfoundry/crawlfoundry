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

`retry` says what to do next. `no`: the same request fails again, change the input or the permission. `now`: nothing happened, repeat it once. `later`: wait `retryAfter` seconds, which the `Retry-After` header repeats. `reload`: read the current state first, then decide. `invalid_request` may list `fields` with the path and the validation code of each invalid input. `conflict` may name a `reason`. `already_sent` means a purchase can no longer be cancelled because the request already reached the supplier. It finishes within seconds and nothing extra is charged. `sale_closed` means the operator does not sell answers of a chosen provider at the moment. Nothing was reserved or charged. Choose another provider or try again later.

A failed MCP tool call returns `isError: true`, the same fields in `structuredContent` and one line of advice. A refused purchase, a short supplier balance or a partial delivery are results of the tool, not errors.

| Code                                                  | Status | Retry  | Meaning                                                                                              |
| ----------------------------------------------------- | ------ | ------ | ---------------------------------------------------------------------------------------------------- |
| <a id="invalid_request"></a>`invalid_request`         | 400    | no     | The input does not match the schema.                                                                 |
| <a id="unauthorized"></a>`unauthorized`               | 401    | no     | Sign in again or use a valid key.                                                                    |
| <a id="forbidden"></a>`forbidden`                     | 403    | no     | The role or key does not permit this action.                                                         |
| <a id="not_found"></a>`not_found`                     | 404    | no     | The target does not exist or is not visible to you. Unknown, foreign and deleted targets look alike. |
| <a id="conflict"></a>`conflict`                       | 409    | reload | The state changed since you read it.                                                                 |
| <a id="duplicate"></a>`duplicate`                     | 409    | no     | A name or entry that must be unique already exists. Choose another.                                  |
| <a id="limit_reached"></a>`limit_reached`             | 409    | no     | A capacity is full: entries, parallel runs or a budget. Remove entries or raise the limit.           |
| <a id="spending_limit"></a>`spending_limit`           | 403    | no     | You may not spend this amount from the organization's balance. An owner or admin can allow it.       |
| <a id="mail_unavailable"></a>`mail_unavailable`       | 409    | no     | This action sends an email, but no mail server is set up.                                            |
| <a id="rate_limited"></a>`rate_limited`               | 429    | later  | Too many requests in a short time. Send the same request after `retryAfter` seconds.                 |
| <a id="quotes_open"></a>`quotes_open`                 | 429    | later  | Too many unconfirmed price quotes are open. They expire within minutes.                              |
| <a id="detail_expired"></a>`detail_expired`           | 410    | no     | The details of this run passed their retention.                                                      |
| <a id="recovery_required"></a>`recovery_required`     | 503    | later  | The installation is locked for recovery or an update.                                                |
| <a id="unavailable"></a>`unavailable`                 | 503    | later  | A service needed for this request is unavailable right now.                                          |
| <a id="service_stopped"></a>`service_stopped`         | 503    | later  | The market service of this installation is not running. The operator starts it with `cf.mjs start`.  |
| <a id="internal_error"></a>`internal_error`           | 500    | now    | A defect. It was logged under the request ID.                                                        |
| <a id="too_large"></a>`too_large`                     | 413    | no     | The request is larger than allowed. Split it.                                                        |
| <a id="unsupported_version"></a>`unsupported_version` | 400    | no     | The client or protocol version is not supported.                                                     |
