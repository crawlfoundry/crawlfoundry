# 0018: Answers from the apps are ordered together

Status: Accepted

## Context

An AI answer through an interface arrives within one request. Answers from the ChatGPT and Gemini apps are ordered at the supplier of the market data and arrive minutes or hours later. One order holds up to 100 questions, is paid when it is accepted and has no price cap. Sending it again after a broken connection would buy everything twice. This adds to [0016](0016-wallet-purchases.md).

## Decision

- Only runs over many questions ask the apps. The market worker orders and fetches, the server never does. Single questions and the prompt explorer keep their immediate answers.
- An order (`jobs.visibility_dispatch`) and its questions (`jobs.visibility_task`) are stored before the request. The ID of the answer is the tag at the supplier. An order is sent exactly once. Without a readable and matching receipt it is unclear and only searched for among the finished tasks.
- The operator's budget gets one entry per order, rounded once, and not one per question. The wallet reserves for the run as before.
- The product is `visibility_app`. A sale needs an agreement for exactly the account that sends. A schedule stores the hash of that account with the approval. Another account sends nothing until a member confirms again.
- Before an order the worker reads price and balance of the account for free. A price that is missing or different stops the order, not the run. Each app of a run has its own waiting time (`jobs.visibility_app_wait`), so an app that cannot be bought neither holds up the other one nor takes the place of other runs.
- Waiting questions follow the current exchange rate. If they no longer fit the approved maximum, they end at once and are not asked.
- The server keeps all deadlines, so they also hold without a worker. Unsent questions end after six hours, sent ones are unresolved after twelve, and the money is released 24 hours after sending. Finished answers are fetched for 30 days.

## Consequences

- An unclear order can cost the operator money without an answer. It never costs anybody twice. The spending report shows it as unclear, also when its answers were found later without an amount.
- An answer without a text is paid, because the order was.
- The price list entry and the repeated fields of the receipt are taken from the public documentation. The first real order has to confirm them. Until then an unexpected form stops the order or makes it unclear.
