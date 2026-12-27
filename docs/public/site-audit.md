# Audit a website

A site audit checks the pages of your website, keeps the evidence for each finding and compares runs. [Getting started](getting-started.md) walks through the first crawl. This page explains the settings and the evaluations.

## Settings of a crawl

Open **Site Audit → New crawl**.

- **Mode**: **Crawl website** follows links from the homepage and can use the sitemap. **Sitemap only** checks the addresses in the sitemap. **URL list** checks exactly the addresses you enter.
- **Page limit**: up to 5,000 pages. The operator can approve [up to 10,000 pages](public-https.md#check-5001-to-10000-pages-in-self-hosting) for a site of their own.
- **Render JavaScript** appears when [JavaScript rendering](renderer.md) is available. You can still crawl HTML without it. **Automatic per template** renders samples and extends them where the content differs. **All pages** renders every page. **Off** reads the original HTML.

The crawler identifies itself, follows robots.txt and slows down when the server asks for it. It only reads. It never submits forms and never signs in.

The crawler requests the mobile page first. It also checks a sample of desktop pages and pages that may differ by device. Each request identifies the device and Crawl Foundry, with or without a contact address. Switch between **Mobile** and **Desktop** in the report header.

## Repeat crawls and get alerted

Choose **Automate** to repeat a crawl daily, weekly or monthly. Under **Notifications** you decide who is told about completed runs, failures and thresholds, in the app or by email. A threshold can report new errors and warnings or a lower score. Each run is compared with the last run with the same settings, and every change alerts once. The first run has nothing to compare with.

## When a crawl stops early

If a crawl loses its worker or reaches its time limit, it can end as **Stopped · partial report**. The report holds the pages saved until then. It counts as different coverage and is not compared with a complete run.

Select **Cancel audit** in a running crawl to stop it yourself. Only the person who started it can do that. Earlier results stay, and no partial report is created. A waiting crawl ends at once. **Reconciling** means that the crawl service may already have accepted the job. It then ends as soon as the service has answered, after 24 hours at the latest. Closing the browser does not stop a crawl.

## Compare two crawls

Open **Crawls** and select two runs. Both keep the rules they were checked with. A finding counts as fixed only if both runs measured the same page under the same conditions. A different source, page limit or path selection and rules that are newer than the older run show as not comparable.

A saved comparison opens the same run numbers even after they leave the recent list. Totals compare checks both runs share. A new check is marked separately. When the checks change, the Health Score trend marks the change and omits the difference. The trend shows mobile results even in the desktop view.

**Structured data in both crawls** compares the share of measured pages with JSON-LD. Select a value to see its URLs.

**HTTP status of checked URLs** in the overview counts every page once with its last response. Select 4xx or 5xx to open the matching pages.

## Accept a finding

Some findings are intended, for example missing descriptions in an archive. Open the finding and select **Exceptions**. An exception applies to the whole website, a folder or a single page. It needs a reason, shows who added it and can end on a day you choose. Everyone with access to the website sees it.

An exception for the whole website moves the finding out of the list. **Show exceptions** brings it back into view. The score keeps counting the finding, so an exception never makes a website look better than it is.

Findings that you hid in your browser before become exceptions for the whole website the next time someone who may edit the website opens its audit in that browser.

## Find weakly linked pages

Open **Links** and then **Click depth**. Under **Internal link strength** you can filter for **Only one referring page** or **No link from content**. A page that is only reachable through the menu often deserves a link from a related article.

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
