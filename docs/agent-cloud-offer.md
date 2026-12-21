# Order one instruction with Cloud funds

The `maker_instruction` order is disabled by default. It delivers a proposal for human review for exactly one task. It has no schedule and publishes nothing. This feature is API-only. Connect remains disabled.

## Prerequisites

The Cloud installation needs verified funds, an active [seller approval](agent-contract.md) for this site and a tested model account. Only the isolated agent process using database login `cf_agent` can run the order. The current task needs a goal and an active `content_maker` assigned to the exact approved fixed model. Only an active owner with access to every site in the organization can order.

## Review the offer

Call `POST /api/v1/workspaces/{workspaceId}/tasks/{packageId}/cloud-instruction` with the signed-in session, current access stamp and the JSON object `{"quote":true}`. This request reserves no funds and sends no task to the model.

Show the payer, site, task revision, model, USD prices per million input and output tokens, EUR exchange rate, 50% markup, available budget, binding maximum and expiry before asking for a decision. A single call allows up to 1,024 output tokens. Existing proposals can be read without another order. A new offer has `freeReuse` set to zero. The seller limit, task budget and a 500 euro cent ceiling cap the order. The offer lasts at most five minutes.

Also show the goal, acceptance criteria and reviewed originals of the model terms and customer disclosure. Check their SHA-256 digests against `modelHash` and `disclosureHash`. Stop if the documents are missing or the digests differ. Only the goal and acceptance criteria accompany the fixed instruction sent to the model. Remove confidential data from those fields before requesting an offer.

## Confirm once

After explicit consent to payment and model transfer, post the unchanged `proof`, `expiresAt`, `maximumCents`, `modelHash` and `disclosureHash` fields to the same path with `confirmed: true`, `allowModelTransfer: true` and a new UUID as `key`. Reuse the same key and payload after a transmission failure. Both `requested` and `same` acknowledge the request. On conflict, check the task status and outstanding holds first. Never reorder automatically.

The agent rechecks the order and reserves the maximum. Only a saved proposal with a matching original receipt can charge the wallet. The charge is the documented USD amount converted at the approved rate plus markup, rounded up once to whole euro cents. The unused balance is released. Unclear acceptance keeps the hold pending [receipt reconciliation](agent-key.md). The operator covers supplier costs if no proposal is delivered.
