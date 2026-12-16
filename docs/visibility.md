# Local AI visibility measurements

[Deutsch](de/ki-sichtbarkeit.md) · [Local development](../README.md)

Existing prompts, manually recorded answers and the visibility report work without a model. Model requests are disabled by default. Choose a locally hosted, free model that runs offline and accepts the chat completions format. Keep it on loopback and prevent it from forwarding prompts or starting paid tools. The application cannot verify how an operator's own model server handles its requests.

For persistent local development, place a private `visibility.json` beside the `postgres` directory in `%LOCALAPPDATA%\CrawlFoundry\developer` on Windows or `~/.local/share/CrawlFoundry/developer` on other systems. Use the exact model identifier returned by the service and its loopback port. An example configuration follows.

```json
{ "local": true, "maximumCents": 0, "model": "local-qa:1", "port": 11434 }
```

Restart with `corepack pnpm dev:local`. For an independently operated application process, set `CF_VISIBILITY_LOCAL` to the same JSON. In a container the endpoint must share the application's loopback network. No model is included in the standard installation. Remove the configuration and restart to disable requests. Pause schedules first if you intend to withdraw approval permanently.

## Record an answer

1. In **AI visibility → Prompt Explorer**, save a question and choose a site. You can also open a saved prompt directly. An owner, administrator or site manager can approve requests.
2. Select **Ask the model**. Check the question, market, language, model and €0.00 limit. Only confirmation starts the request. The brand stays in the application unless included in the question.
3. For recurring measurements, track the prompt, then choose **Schedule requests**. Confirm a daily or weekly interval and 1–30 requests. The first runs after one full interval. Closing the browser keeps the schedule active. **Pause schedule** also blocks publication of an in-flight answer. Changing the prompt, role, access or module policy can require new consent. A restored installation needs new approval.
4. Open **Recent requests** to check failed attempts. In a multi-day trend select a UTC measurement date and open a model in the history. Check the original answer, its timestamp, reported citations and other sources. Neither URL contents nor model claims have been independently verified.

## Limits and endpoint

Each attempt reserves one slot before sending. The rolling 24-hour limit is ten attempts per site and 100 per installation, including failed attempts. Only one request runs at a time. Missed intervals collapse to one due request. An ambiguous attempt is never automatically repeated. The history includes only completed answers, so a failed request cannot lower a mention rate. Removing an answer preserves the usage count. The attempt ledger stores no prompt text, answer body or source URLs.

The fixed endpoint is `POST http://127.0.0.1:<port>/v1/chat/completions`. It must support one non-streamed response, `max_tokens: 512`, and return the configured model, a single assistant message and `finish_reason: "stop"` within 30 seconds. Limit the response to 256 KiB. No credentials, redirects or tool calls are supported. Optional structured `message.annotations` entries of type `url_citation` require a URL and valid start and end offsets. Optional top-level `sources` lists additional public URLs. Each list may contain up to 50 HTTP or HTTPS URLs without credentials, custom ports, queries or fragments. A URL in the generated text alone contributes to neither list.
