# Audit a website

Under Pages, search for part of the URL path. Page titles are outside this search. You can paste emoji. If the field contains only invisible characters, enter a visible character or clear the field.

A site audit checks the pages of your website, keeps the evidence for each finding and compares runs. [Getting started](getting-started.md) walks through the first crawl. This page explains the settings and the evaluations.

## Settings of a crawl

Open **Site Audit → New crawl**.

- Choose **Whole website** to follow internal links. You can include subdomains. Choose **Only a part** for a section such as `/blog`. To check a saved copy, choose **Upload HTML files**.
- In the website settings, open **Crawler**. Set **Pages per crawl** to a maximum of 5,000. The operator can approve [up to 10,000 pages](public-https.md#check-5001-to-10000-pages-in-self-hosting) for a site they own.
- If [JavaScript rendering](renderer.md) is available, choose **Change** next to **JavaScript**. **Automatic** starts with a sample. **On every page** runs scripts on every page within the time limit. **Off** checks the original HTML.

For a single approved HTTPS audit without JavaScript, set the page limit to at least two to see **Find pages through**. Choose **Internal links**, **Sitemap only** or **Your own URL list**. For a list, enter **URLs or paths**.

Both discovery modes check the homepage first, even if it is missing from the sitemap. Internal links take priority in link mode. Sitemap mode continues with listed pages even if the homepage returns 401 or 404. Depending on the page limit, the audit reads up to 500 child sitemaps.

Unchecked sitemap targets and unresolved preferred addresses leave the corresponding checks open. A duplicate counts as new or fixed only when the comparison covers all matching pages.

After a restart, the audit reuses saved responses and keeps the remaining wait time for each mode. A dash means the saved run had no wait totals.

The crawler identifies itself, follows robots.txt and slows down when the server asks for it. It only reads. It never submits forms and never signs in.

External link checks also follow the rules and delays of each destination. If the server answers robots.txt with 403, 404 or a similar error, there are no rules and the check runs. Unreadable or truncated rules, an inconclusive address lookup and an unfinished redirect chain leave the destination unverified. A loop and a missing destination are reported separately. Only successful checks can be reused for up to 24 hours within the same workspace and approval. A URL list, a restricted scope or a single page gets a fresh check. Page details show the oldest measurement and times for individual examples.

Page details distinguish restrictions in the page and the server response for all search engines, Googlebot and Bingbot. When several pages with status 200 show the same message, such as “Product not found”, you see the finding `soft_404`. Let the server answer those addresses with 404 or 410. A single such page does not prove a template and stays unchecked. Empty responses (204) appear as pages of their own. They are not errors, but they do not belong in the sitemap. The home page shows examples of redirects ending in an error. A redirect from HTTP to HTTPS must lead to the corresponding checked page. A different mobile host needs a matching link on the desktop page.

Page and file response warnings measure the time to the first response byte. A zero lifetime disables HSTS. The check for protection against embedding reads the complete policy before shortening displayed values.

If you host Crawl Foundry yourself, the service that fetches pages and sitemaps can use up to 512 MiB of memory.

The crawler requests the mobile page first. It also checks a sample of desktop pages and pages that may differ by device. Each request identifies the device and Crawl Foundry, with or without a contact address. Switch between **Mobile** and **Desktop** in the report.

## Interpret text and link findings

Titles and descriptions count in the page head. A run of spaces counts as one character. Hidden main headings are excluded. Article headers count as content. We compare titles, descriptions and main headings by language and separate pages with reciprocal previous and next links. Without a declared main area we compare visible page text. Uncertain word breaks suppress short text warnings.

When a visible heading has no readable text, its name can come from `aria-labelledby` or `aria-label`. References must resolve unambiguously on the page. This also applies to link text and to the view after scripts run. An empty main heading without a name still counts as missing.

An empty page with scripts does not prove that text appears later. Compare word counts before and after loading. A fully loaded view also counts toward document size. We measure page bytes after decompression and before character conversion.

Only paths from the homepage determine click depth. A self link does not lead to another page. Known problems remain visible when link lists are cut. If sources may be missing, for example after 50 query variants of one path, you see a lower bound on known sources. We skip orphan and weak link findings in that case.

## Compare page versions and structured data

The device comparison checks the words in the main text up to 8,192 words per version, even when both word counts match. A single purchase or booking link in the content can matter. A truncated list cannot prove that a link is missing. Structured items are compared by type as well as total. Titles and external canonical addresses are compared before shortening or hiding them.

After JavaScript, the report distinguishes new links from lost links. It reports losses only after the page settles without errors or missing resources. Errors observed before a timeout remain visible. Check blocked files first.

The structured data check reads up to 64 blocks, 128 KiB per block, 256 KiB overall and 8,192 objects or arrays. Skipped blocks remain unchecked. An unreadable block does not prevent checks of independent items without an ID. The check joins local references before looking for missing types and leaves unresolved references open. It checks product offers and ratings, breadcrumb order, venues and business addresses. For recipes and videos it checks image addresses locally. This does not establish whether the image loads.

## Check images, scripts and stylesheets

Image details distinguish direct and possible sources. A broken variant may only affect certain devices. We include fallback images for visitors without scripts in alternative text and size checks. Files with trimmed query parameters stay unchecked, including the bare path when its result would be ambiguous. Files on additional hosts stay unchecked.

New website crawls and new schedules up to 5,000 pages check up to 500 local files by default at no extra charge. You can turn file checks on or off when editing a schedule. Disabled checks stay off until you enable them. For a fixed series that you already approved, start a new series to include files.

The overview counts each file once. It shows how many files were checked and how many were skipped because of a limit, robots.txt, a request to slow down, restricted access or an unreachable site. The audit waits for the requested pause if time allows. Open a page to see the file paths and responses.

A 4xx or 5xx response is an error except for 401, 403, 429 and 503, which leave the file unchecked. A reported transfer size over 1 MB (1,000,000 bytes) triggers a warning. For scripts and stylesheets the check accepts compression. Missing sizes stay unknown. A redirect counts as reachable without checking its destination. A broken file is fixed when it becomes reachable or the page stops using it. Unknown results do not prove a change. Excluding a file from the next crawl does not count as a fix.

Rule set 14 uses the same responses without downloading file contents. For a direct 200 response, open **Images and resources** on the page to see the reported size, file type, cache instructions and time until the response started. Missing or ambiguous measurements stay unknown.

- `asset_empty` means the site reported zero bytes. Upload the complete file or remove the reference.
- `asset_type` means a known type conflicts with how the page uses the file. Check the URL and the type the site sends, especially when it returns a web page in place of an image.
- `asset_cache` means both `Cache-Control` and `Expires` are missing. Set a reuse period or explicitly prevent storage. A rule such as `no-store` already counts as an instruction.
- `asset_slow` means the response took more than 800 ms to begin. Check again and serve a ready-made file if the delay persists.

In REST and MCP, set `assets` to `false` to skip this check. The findings endpoints and `audit_findings` report the four rules above, `asset_broken`, `asset_large`, the counts in `run.assets` and the request limit when enabled. The `resources` section of `page_details` includes `bytes` and `delivery` with the recognized type family (`type`), presence of instructions (`cache`) and response time in milliseconds (`ttfb`) when measured. Comparisons include file findings only if both audits measured files. Earlier scores stay unchanged. If a previously affected file could not be checked, the findings list leaves the change blank. The comparison still shows individual pages with confirmed fixes.

If you include subdomains, findings, page details and selected exports show the subdomain alongside the path. REST and MCP include it in `host`. A page on a subdomain does not inherit measurements from the same path on the main site.

A recheck by rule uses a list of main-site addresses without query parameters. For addresses such as `/shop?page=2`, choose **Internal links** instead. If the selection includes a subdomain, the recheck stops before the price preview. Start a whole-site crawl with subdomains enabled to check those pages again.

## Export links and findings

When a crawl includes subdomains, the link export shows the full source and target addresses, even in a filtered list. A crawl on one domain keeps the shorter paths.

The Markdown report lists each finding, how to fix it and every affected address as plain text without clickable links. You can also [download it via REST or MCP](mcp-audit.md).

## See what a crawl did

Open the crawl under **All jobs**. A template is a group of pages that are built alike. **JavaScript rendering** starts with the templates that need JavaScript, each with a sample page. All templates whose HTML is enough share one line.

The **Crawl log** beside it lists the time, status, response time and size of every page, 20 at a time. Select **Time** to reverse the order. Pages without an answer are under **Unreachable**.

## Repeat crawls and get alerted

Choose **Automate** to repeat a crawl daily, weekly or monthly. Under **Notifications** you decide who is told about completed runs, failures and thresholds, in the app or by email. A threshold can report new errors and warnings or a lower score. Each run is compared with the last run with the same settings, and every change alerts once. The first run has nothing to compare with.

In **Page selection**, choose links and sitemap, sitemap only or your own list. The first two start at the homepage. With a page limit of at least two you can include or exclude up to 20 folders each, one per line. Use paths such as `/shop`, without a trailing slash. Exclusions take priority.

A list checks only the paths you enter, including the homepage only if you enter `/`. Enter up to 200 distinct paths on this website without query strings, one per line. Keep the list within the page limit and leave the folder filters empty. The same choice applies when you run an extra crawl or the latest missed date is caught up. If an older schedule cannot run as saved, edit its page selection before trying again.

## When a crawl stops early

On pages with a lot of text in headings and links, the audit may shorten those texts and continue checking the page.

If the starting page is too large to analyze, simplify it and start the audit again. The crawl skips other pages that are too large and continues with the remaining addresses.

Large audits with many links use less memory. When a crawl can resume after a restart, Crawl Foundry reads saved pages in small batches. The original time limit still applies.

If a crawl loses its worker or reaches its time limit, it can end as **Stopped · partial report**. The report holds the pages saved until then. It counts as different coverage and is not compared with a complete run.

Select **Cancel audit** in a running crawl to stop it yourself. Only the person who started it can do that. Earlier results stay, and no partial report is created. A waiting crawl ends at once. **Reconciling** means that the crawl service may already have accepted the job. It then ends as soon as the service has answered, after 24 hours at the latest. Closing the browser does not stop a crawl.

## Preferred addresses and languages

Site Audit resolves links against the first HTML base address. It compares preferred addresses from the page head and HTTP response. Matching targets count once. Chains and cycles appear only when measured. If fetching would reorder repeated values such as `?sort=b&sort=a`, the target stays unchecked.

Use full addresses for language versions. The audit compares HTML, HTTP and sitemap declarations. A return link needs the language code that the original page uses for itself. The optional `x-default` marks a fallback. Language links alone never trigger requests to another host.

A page can be missing from a sitemap only when its host’s list was read completely. Skipped child files leave coverage open. HTTP and HTTPS entries count separately. A failed connection or an unreadable access policy leaves the page unchecked.

## Tell unchecked from passed

Open **Unchecked** on a page to see why checks are still open. An error page can lack content, an upload can lack response data, or the desktop view may be missing. The start page needs no incoming link. A partial crawl may miss linking pages. Counts marked ≥ are lower bounds. For example, a page with 50,001 images stays in the report with ≥50,000 images.

## Compare two crawls

Like rule set 15, rule set 16 starts a new comparison series. Heading names can also change word counts and comparisons between similar pages. Earlier runs keep their results. If a script error appeared in the first run and the next run skipped loading the page in a browser, the finding stays open. The comparison lists failed checks and sample changes separately. Without page details, the counts remain available but cannot prove a fix.

Open **Comparison**. It shows the last two runs, and you can pick others at the top. You see how many findings are new, fixed and unchanged and which only one run checked. Select a check to see its pages in both runs and the next step. **Link changes** lists new and removed links. Both runs keep the rules they were checked with. A finding counts as fixed only if both runs measured the same page under the same conditions. A different source, page limit or path selection and rules that are newer than the older run show as not comparable.

A saved comparison opens the same run numbers even after they leave the recent list. Totals compare checks both runs share. A new check is marked separately. When the checks change, the Health Score trend marks the change. The difference beside the score counts only checks both runs share. Other figures show a dash in place of a zero, and its tooltip names the reason. The trend shows mobile results even in the desktop view.

**Structured data in both crawls** compares the share of measured pages with JSON-LD. Select a value to see its URLs.

**HTTP status of checked URLs** in the overview counts every page once with its last response. Select 4xx or 5xx to open the matching pages.

## What matters first

The overview lists the findings that weigh most. Errors come before warnings. After that, Google clicks to the affected pages in 30 days count, or the number of pages without Search Console. Beside the list you see the proof, the most important pages and the next step. Open one page or all pages of the finding. **Create task** adds the work to the Action Center if you can create tasks. The list uses stored results and leaves scores unchanged.

Beside the single checks, the audit looks for five connections:

- With Search Console read access, the audit looks at the top quarter of pages with clicks on the main domain. It uses the higher click count from the saved 30-day report and its comparison period, when available. It flags a previously eligible page that now returns 404 or 410, asks to stay out of search or names another preferred page. Only Google can confirm whether the page actually left its index.
- Two pages may compete when they have identical main text and both received impressions. This does not establish that they appeared for the same query.
- A menu lost links to at least two pages in one folder. Their shortest paths from the homepage grew longer or disappeared. Open the source to check its menu.
- In one address pattern, at least three pages and a majority of the same measured pages went from good to poor on the same device. The times are medians for the initial response or the largest visible element.
- Linked pages outside the reach of the homepage form an island. The first example is a suggested entry from the sitemap.

The comparison uses the latest comparable earlier crawl. Incomplete crawls, missing measurements and missing access leave the affected checks open. The single checks stay in the list.

## Accept a finding

Some findings are intended, for example missing descriptions in an archive. Open the finding and select the **Exceptions** icon at the top right. An exception applies to the whole website, a folder or a single page. It needs a reason, shows who added it and can end on a day you choose. Everyone with access to the website sees it.

An exception for the whole website moves the finding out of the list. **Show exceptions** brings it back into view. The score keeps counting the finding, so an exception never makes a website look better than it is.

Findings that you hid in your browser before become exceptions for the whole website the next time someone who may edit the website opens its audit in that browser.

## Find weakly linked pages

Open **Links** and then **Structure**. Each row is a folder and each column the number of clicks from the homepage. Outlines show the last comparable run. Diamonds mark pages with many Google clicks that at most two other pages link to. Select a folder for its next step or a bar for the pages behind it.

Under **Find pages** you can pick **Only one referring page** or **No link from content**. A page that is only reachable through the menu often deserves a link from a related article.

- Each referring page counts once, even with several links to the same target. Links from a page to itself do not count.
- Sitemap addresses without incoming links are listed after a complete crawl with a sitemap and without path limits.
- **Links → Suggest source pages** in the details of a URL looks for pages with related terms that do not link there yet. Check the context before you add a link. The suggestion changes nothing on your website.
- **Most common internal link texts** shows the ten most frequent texts of the current filter with their sources and targets.

The internal authority from 0 to 100 is a percentile within the links of this crawl. Values near 0 belong to the least linked pages. Links in the content count more than links in menu and footer. It is not a search engine metric and ignores links from other websites.

## Compare loading times by URL group

Under **Performance**, the lab updates while measurements are running. Open a page from the lab to see its measurements for the selected device under **Technical**. When a measurement from the last 24 hours is reused, its desktop result comes with it if available. If desktop data is missing, switch to mobile to see those results. A blocking file counts once per page, with its longest delay on that page. Sizes use 1,000 bytes per KB.

Open **Performance**. With connected visitor analytics, **Performance by URL group** groups the pages of the saved report. **Directory** uses the first directory of the address. **URL pattern** combines addresses with the same structure, for example all posts of a blog.

Each group shows how many URLs have a measured P75, how many of them are good, need improvement or are poor, and the lowest and highest value. There is no group average. Only pages among the first 100 entries of the visitor report count. **Reload saved measurements** reads stored values. **Fetch page metrics** queries one URL at a time.

## Real loading times of Chrome users

**Performance** shows how long Chrome users really wait on your website. The values come from Google's public [Chrome UX Report](https://developer.chrome.com/docs/crux) and cost nothing. The operator has to [store a key](providers.md#free-accesses) for it.

- **Fetch values** reads up to 40 weeks. Each week sums up 28 days and counts the value that three of four visits keep to. New figures come once a week.
- After the first fetch, new weeks arrive by themselves every Tuesday, for your website and your confirmed competitors. Single pages, archived websites and competitors without the module Competition are left out. If the source does not answer, Crawl Foundry tries three times within a good hour, and again the next day.
- **Too few visits** means that Google publishes nothing for this address or device. It is never a zero and no verdict on your website.
- Choose **Real visitors** above the values. The three main values show how the visits spread, your place among your confirmed competitors and the lab value of the last crawl beside it. Below stand the course of all websites and the comparison. The dashed lines are the limits of Google.
- The table shows every known page with its place on the scale from good to poor. Search for a part of the address, filter slow pages or sort by a value or by clicks. **Fetch more pages** reads the 25 pages with the most clicks that have no values yet. For selected pages you fetch new values or create a task, up to 25 at once.
- A page opens with its own course beside the whole website and with its lab value.
- Lab, Chrome users and your own visitor measurement measure differently and are never combined. The lab has no value for the reaction to input, because nobody clicks there. iPhones are missing, because Google does not count Chrome on iOS.
- When fetching, Google sees the address, no person and no account.

A [connected program](mcp.md) reads single pages and confirmed competitors too, with `chrome_speed`. `audit_start` with `action: chrome_speed` fetches new values and needs the right `run` in the area Audit. The REST paths under `/api/v1/sites/{siteId}` are `GET /chrome-speed`, `GET /chrome-speed/compare` and `POST /chrome-speed/update`. The view `pages` with `GET /chrome-speed/pages` lists the pages with search, filter and sorting.

## Compare pages with competitors

Loading times of real visitors say how long people wait, not why. Under **Performance** and **Real visitors**, switch the card **Comparison** to **Pages** and choose **Compare pages**. The own crawler reads the start page and up to nine more pages of your website and of every confirmed competitor. It costs nothing and runs only when somebody presses the button.

- Pages you already know from domain data, search results, backlinks and Google clicks come first. If there are fewer than ten, the first links of the start page fill up. Addresses with a question mark are left out.
- For each page it counts the response time, the size of the HTML, the scripts, styles and images named in the HTML, title, description, H1, structured data, images without a text and `noindex`. Files that scripts load later are missing, so their number is not the weight of the page and gets no rating.
- The findings follow the rules of the audit. Errors are poor, warnings medium. The texts of the pages are not saved.
- Choose a website to see all values side by side, with its pages and findings.
- The crawler follows robots.txt and reads one page of a website every five seconds at most. One comparison runs at a time. This comparison and the one with the first ten results together read up to 1,000 pages a day for a website, and a competitor takes part in at most 100 comparisons a day.
- It needs the right to start an audit. If a page could not be read, the reason stands beside it.

It is not an audit: every page is read once without a browser, and your health score stays as it is. Programs start it with `audit_start` and `action: competitor_pages` and read it with `chrome_speed` and `view: competitor_pages`. The REST path is `/site-comparison`, with `POST` and `GET`.
