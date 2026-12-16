# Cancel an audit

[Deutsch](de/pruefung-abbrechen.md)

In **Site Audit**, open the current run. For an older run, open it under **Jobs**. Choose **Cancel audit**, check the website and organization, then confirm. **Keep running** and Escape close the dialog without sending a request.

Only the person who started the run can cancel it. They must still have the same permission to start audits for that website. Read-only access, API keys and MCP grants cannot cancel a run.

| What you see                    | What happens next                                                                                                                                                                 |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Queued**                      | Cancellation releases the reservation and the parallel slot immediately. A later delivery cannot start that run.                                                                  |
| **Cancellation requested**      | The worker stops requesting pages and closes the current attempt. An HTTP audit already sent still counts towards the daily job limit.                                            |
| **Reconciling**                 | A request may have been accepted. The worker checks its status without sending the request again. The reservation stays in place until confirmation or the 24-hour deadline.      |
| **Cancelled**                   | Earlier results and work packages remain available. No partial result is published. Start a new audit with a fresh confirmation. For a recheck, reopen the original work package. |
| **Closed without confirmation** | The reservation was released after 24 hours. A late receipt is retained for review and cannot automatically charge the customer or publish a result.                              |

An interrupted worker leaves a different record, **Failed** with reason `interrupted`. Closing the browser alone never cancels an audit.

## Browser request

Send `POST /api/v1/workspaces/{workspaceId}/operations/{operationId}/cancel` with the current same-origin session, `X-Crawl-Session`, `X-Crawl-Access` and JSON `{"confirmed":true}`. The server returns the current operation with `200`. The operation ID identifies the cancellation. Retrying after a lost response cannot cancel a subsequent run or release a reservation twice. A run that already finished before cancellation returns `409`. Read the current result again.

The operation, dashboard and job history expose `canCancel` and `cancelRequested`. Check the status as well. A request can still be reconciling. A new audit requires a new start key.
