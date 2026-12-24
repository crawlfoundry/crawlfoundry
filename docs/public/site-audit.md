# Audit a website

A site audit checks the pages of your website, keeps the evidence for each finding and compares runs. [Getting started](getting-started.md) walks through the first crawl. This page explains the settings and the evaluations.

## Settings of a crawl

Open **Site Audit → New crawl**.

- **Mode**: **Crawl website** follows links from the homepage and can use the sitemap. **Sitemap only** checks the addresses in the sitemap. **URL list** checks exactly the addresses you enter.
- **Page limit**: up to 5,000 pages. The operator can approve [up to 10,000 pages](public-https.md#check-5001-to-10000-pages-in-self-hosting) for a site of their own.
- **Render JavaScript** appears when the operator has enabled [JavaScript rendering](renderer.md). **Automatic per template** renders samples and extends them where the content differs. **All pages** renders every page. **Off** reads the original HTML.

The crawler identifies itself, follows robots.txt and slows down when the server asks for it. It only reads. It never submits forms and never signs in.

Every crawl requests the pages as a mobile browser, as Google does. Where the desktop version can differ, it also fetches that. Switch between **Mobile** and **Desktop** in the header of the report.

## Repeat crawls and get alerted

Choose **Automate** to repeat a crawl daily, weekly or monthly. Under **Notifications** you decide who is told about completed runs, failures and thresholds, in the app or by email. A threshold can report new errors and warnings or a lower score. Each run is compared with the last run with the same settings, and every change alerts once. The first run has nothing to compare with.

## When a crawl stops early

If a crawl loses its worker or reaches its time limit, it can end as **Stopped · partial report**. The report holds the pages saved until then. It counts as different coverage and is not compared with a complete run.

Select **Cancel audit** in a running crawl to stop it yourself. Only the person who started it can do that. Earlier results stay, and no partial report is created. A waiting crawl ends at once. **Reconciling** means that the crawl service may already have accepted the job. It then ends as soon as the service has answered, after 24 hours at the latest. Closing the browser does not stop a crawl.

## Compare two crawls

Open **Crawls** and select two runs. Both keep the rules they were checked with. A finding counts as fixed only if both runs measured the same page under the same conditions. A different source, page limit or path selection and rules that are newer than the older run show as not comparable.

**Structured data in both crawls** compares the share of measured pages with JSON-LD. Select a value to see its URLs.

**HTTP status of checked URLs** in the overview counts every page once with its last response. Select 4xx or 5xx to open the matching pages.

## Find weakly linked pages

Open **Links** and then **Click depth**. Under **Internal link strength** you can filter for **Only one referring page** or **No link from content**. A page that is only reachable through the menu often deserves a link from a related article.

- Each referring page counts once, even with several links to the same target. Links from a page to itself do not count.
- Sitemap addresses without incoming links are listed after a complete crawl with a sitemap and without path limits.
- **Links → Suggest source pages** in the details of a URL looks for pages with related terms that do not link there yet. Check the context before you add a link. The suggestion changes nothing on your website.
- **Most common internal link texts** shows the ten most frequent texts of the current filter with their sources and targets.

The internal authority from 0 to 100 is a percentile within the links of this crawl. Values near 0 belong to the least linked pages. Links in the content count more than links in menu and footer. It is not a search engine metric and ignores links from other websites.

## Compare loading times by URL group

Open **Performance**. With connected visitor analytics, **Performance by URL group** groups the pages of the saved report. **Directory** uses the first directory of the address. **URL pattern** combines addresses with the same structure, for example all posts of a blog.

Each group shows how many URLs have a measured P75, how many of them are good, need improvement or are poor, and the lowest and highest value. There is no group average. Only pages among the first 100 entries of the visitor report count. **Reload saved measurements** reads stored values. **Fetch page metrics** queries one URL at a time.
