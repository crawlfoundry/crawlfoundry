# Report changes to search engines

With IndexNow you tell search engines which pages of your website are new, changed or deleted. Bing, Yandex, Seznam, Naver and Yep take part and pass reports on to each other. **Google does not take part.** A report is free and promises neither a visit nor a place in the index.

## Set up

You need an account that may edit and access to the files of your website. The operator does not have to store anything.

1. Open the settings of the website, then **Connections**, and select **Connect** next to IndexNow.
2. Select **Create the key file** and download the file.
3. Put it unchanged into the main folder of your website. It has to be reachable directly at the address shown, without a redirect.
4. Select **Check the file**. If Crawl Foundry finds the file, reports are possible.

The file proves to the search engines that the reports come from you. Leave it in place. The key is no secret, anyone can read the file. It belongs to this website only, and another domain gets a new one.

## Report

Open the **Action Center**, then **Reports**. Every change that went live in the last six weeks takes the same way here: live, reported, at Google, measured. Where something is missing stands the button for it.

- **Report** opens the pages of a change. You can leave out single pages. The button shows the number of pages, for example **Report 3 pages**. It covers all open changes unless you select specific ones. If the key file is still missing, you create it in the same window.
- **Check at Google** asks your connected Search Console whether a page is in the index and when Google last fetched it. If a page is not in the index, you see the reason and the date of the check. Google accepts no reports of single pages, so the check only shows the state and speeds up nothing.
- Google allows 2,000 checks per property within 24 hours. The line below the table names today's use.
- A change has arrived when all its pages are in the index and Google fetched them after the change. Reports and checks from before the change do not count.
- After 14 days a report is no longer needed. The search engines have usually been there by then.

Crawl Foundry reports nothing by itself. A [connected program](mcp.md) with the right `run` in the area Audit can report too. `actions_get` with `view: reports` reads the same table, with `open` only what still waits for a report or for Google.

When a change from the Action Center goes live, use `actions_get` with `view: change` and `taskId` for one change. Use `actions_list` with `view: changes` for the list. Look under `next` for the pages. `report_pages` means that `index_now_submit` can report them, `place_key_file` that the key file is still missing. The suggestion stays for 14 days or until the pages are reported. Only people who may edit and connections with the right `run` in the area Audit see it.

| Tool               | What it does                                                                | Right  | REST under `/api/v1/sites/{siteId}`               |
| ------------------ | --------------------------------------------------------------------------- | ------ | ------------------------------------------------- |
| `index_now`        | `state` shows key file and daily amount, `addresses` the reported addresses | `read` | `GET /index-now`, `GET /index-now/addresses`      |
| `index_now_submit` | `check` looks at the file, `submit` reports changed pages as URLs or paths  | `run`  | `POST /index-now/check`, `POST /index-now/submit` |

- Only pages of the own website go out. One foreign address refuses the whole report.
- 10,000 addresses per website within 24 hours are possible.
- An address that was already reported within the last ten minutes is left out and counted in `skipped`.
- Only people and programs that may report see the address and the content of the key file.

## If something does not work

| `issue`       | Meaning                                          | Next step                                     |
| ------------- | ------------------------------------------------ | --------------------------------------------- |
| `missing`     | There is no file at the address, or it redirects | Put the file into the main folder             |
| `different`   | The file contains something other than the key   | Download it again and replace it              |
| `unreachable` | The website did not answer                       | Check again later                             |
| `refused`     | The search engines refused the key               | Check the file, then report again             |
| `busy`        | Too many reports in a short time                 | Wait and report less often                    |
| `invalid`     | The search engines did not understand the report | Check the addresses                           |
| `unavailable` | The service could not be reached                 | Report again later. The report does not count |
