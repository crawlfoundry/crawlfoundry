# Export data and pass it on

Keywords, rankings and backlinks can be exported as a client PDF, a one-page summary, an Excel file, a CSV file or a table for the clipboard. Choose **Export**. To export specific rows, select them first.

## Create an export

Choose the selection, the current page or all results. Pages without a table export all rows. In the domain overview you find **Export** in the keyword window, for example for one page or the keyword gap. With a folder or page selected, the export holds only its rows and names the part and the excerpt.

- PDF. The print window of the browser opens, choose saving as PDF there. The document carries the branding of your reports or the name of the organization. With more than 500 rows it lists the first 100 unless you choose more. Figures and charts always use all chosen rows.
- Excel and clipboard use the language of the app. Text that a spreadsheet could read as a formula stays text.
- CSV files keep fixed column names, codes and UTC times.
- When viewing links, referring domains or anchor texts from the second source, choose **Export** to save a CSV of all matching saved rows in the current order. This includes pages you have not opened. No new data is bought. If a backlink list changes during export, reload it and try again.
- In **Backlinks** → **Chances** you save the shown list as CSV: missing domains with their filter, lost domains or your own pages.
- Exports of the keyword database leave out columns without any value. They add one column with the searches of each of the last twelve months.

A document from a selection, a page or a filtered table calls itself an excerpt. If the provider knows more rows than were bought, the document names the full number. Owners and administrators choose the style under **Settings** → **Organization** → **Exports**: **Work list**, **Presentation** or **Report**.

## Who may pass on bought data

Before every export the server checks whether the data may leave the app. If one part is not permitted, no file is created. Your own imports, free link lists and values from Search Console and website analytics need no approval.

In a self-hosted installation, a signed-in person may export data that was bought with the operator's own account. For access through the API or MCP the administrator confirms once that the contract with the provider allows it, with a [box in the window of the provider](providers.md#connected-programs). For reuse in another website and for data of a hosted service, the operator needs an approval that matches the agreement with the provider.

Data bought through [Connect](connect.md#programs-reports-and-exports) needs no approval of your own. Crawl Foundry states what its agreement allows, and your installation follows that.

Whoever sees data can also copy it from the browser. Withdrawing an approval does not bring back copies. Limit membership and shared reports accordingly.

Answers from the ChatGPT and Gemini apps are bought data as well and follow the same rules.

## Record an approval as operator

Check first that the written agreement with the provider covers the use. The command only stores a fingerprint of the file. It cannot judge the agreement.

```sh
node dist/cf.mjs approve-supplier --home DIR --receipt AGREEMENT_FILE --confirm < scope.json
node dist/cf.mjs revoke-supplier --home DIR --grant APPROVAL_ID --confirm
```

The first command returns the ID and the expiry. `scope.json` contains all of these fields.

| Field                           | Value                                                                                                                                    |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `epoch`, `mode`                 | ID and operating mode of the installation, `selfhost` in your own operation                                                              |
| `organizationId`, `workspaceId` | Organization and website the data comes from                                                                                             |
| `supplier`, `accountHash`       | `dataforseo` and the 64-character account fingerprint of the original order, in the field `scope_key`                                    |
| `product`                       | Exact product, for example `domainSnapshot`, `marketLinks`, `keywordMetrics` or `organic`                                                |
| `channel`                       | `api`, `mcp`, `report`, `export`, `reuse` or `app`                                                                                       |
| `recipient`                     | For `api` and `mcp` the access key, for `report` and `export` the client, for `reuse` the target website, for `app` the original website |
| `reference`                     | UUID you give the agreement                                                                                                              |
| `expiresAt`                     | End in UTC milliseconds, at most 24 hours ahead                                                                                          |

`organic` covers the result pages of saved keywords, looked-up result pages and their course over twelve months.

An approval is never extended automatically and gives nobody access or the right to buy. After a restore it no longer applies.
