# Exporting market data in a signed-in session

[Deutsch](de/market-export.md)

The built-in CSV, copy and report print controls request a fresh workspace decision before releasing data that may come from a purchase. The server checks the [supplier grant](supplier-contract.md) and stored sources. A report or purchased link list is identified by its document and revision. Comparisons check both purchased lists. Keyword exports check the included IDs, even when saved results look like file imports. All batches must pass. If a check fails or the session changes, the app discards the result.

Local backlink imports, free library snapshots and combined rows drawn solely from search and visits need no paid link check. For local ranking maps the server checks the document revision and distinguishes imported examples from paid measurements without a distribution grant. Server-generated CSV files and external report access have their own server checks.

## Scope of the control

The decision applies to a product action. An authorized viewer can still use the browser to copy, print or capture data already displayed. Revocation cannot recall earlier copies. Restrict workspace membership and external access accordingly.
