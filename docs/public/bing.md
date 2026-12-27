# Connect Bing Webmaster Tools

Crawl Foundry reads clicks, impressions, search queries, pages, index and links of your website at Bing. The figures stand beside Search Console in **Overview → Search**. They are never added to Google and are not search volume.

## Before you start

- Your website is verified in [Bing Webmaster Tools](https://www.bing.com/webmasters).
- The operator has [set up Bing once](#for-operators). Otherwise the window says **Bing is still locked** and names the address to send to the operator. The operator sets up the access in the same window and then goes on with the website.
- You may manage the connections of the website.

## Connect

1. Open the settings of the website, then **Connections**, and select **Connect Bing**.
2. Select **Sign in at Bing** and sign in with the Microsoft account in which the website is verified.
3. When you return, the window says whether Bing knows your website in this account, and fetches the first values.

Crawl Foundry asks for read access only. If you share the sign-in with the managers of the organization, they connect further websites of the same account without a new sign-in.

You can also start in **Overview → Search**: **Connect Bing** stands there beside Google, and you return to the same place after the sign-in.

Afterwards new figures arrive once a day by themselves. **Fetch values** reads them right away, once a minute at most.

## Read Google and Bing together

**Overview → Search** shows both sources at once.

- Each source has its own four figures and its own chart. Choose clicks, impressions, CTR or position in either of them, and both charts follow.
- The table names clicks, change and position at Google and at Bing for each query and page. **Lead at Bing** counts how many places further ahead you stand at Bing.
- **Ahead at Bing**, **Ahead at Google** and **Not reported by Google** narrow the table. A row counts as ahead from more than one place of difference.
- A click on a row opens the course at both sources beside each other.
- Below the table stand the pages in the index, the links and the errors Bing met.

Google counts by day, Bing names queries and pages by week. So Bing uses the whole weeks closest to the chosen period. The table footer shows whole weeks through the last reported day. Google does not report every query. Pairs of a query and its page, countries and devices come from Google only.

If only Bing is connected, its figures stand alone. The export contains the figures of both sources in separate columns.

## When no new values arrive

The row of the connection names the reason and the next step. Stored values stay readable.

- **The sign-in at Bing is no longer valid**: Select **Sign in again**. The automatic fetch waits until then. The new sign-in counts for every website that reads with it.
- **Bing did not answer** or **takes no further requests**: Crawl Foundry tries three times within a good hour, and again the next day.
- **Bing refused the access of this installation**: Only the operator can fix that.

Archived websites and websites without the module Search Console are left out. The fetch goes on within an hour after you bring them back.

## What is stored

| Data                   | Pace at Bing | Stored                                                                 |
| ---------------------- | ------------ | ---------------------------------------------------------------------- |
| Clicks and impressions | daily        | 16 months                                                              |
| Index and crawling     | daily        | 16 months                                                              |
| Queries and pages      | weekly       | 16 months, up to 1,000 rows with the most clicks per week and kind     |
| Links                  | ongoing      | Latest state, linking pages only for the ten pages with the most links |

Addresses with credentials and addresses of other websites are dropped. **Disconnect source** deletes every value from Bing for good. If no other website uses the sign-in, it is deleted too. You can also revoke the access in your Microsoft account.

## Read with programs

A [connected program](mcp.md) needs rights in the area Search Console. Only a person can connect Bing, in the app.

| Tool                | What it does                                                                                                                                                     | Right    | REST under `/api/v1/sites/{siteId}`                                                    |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------- |
| `bing_performance`  | `summary` clicks, index and connection, also `queries`, `pages`, `links`. `compare` sets queries or pages beside Google, `course` reads one of them week by week | `read`   | `GET /search-console/bing`, also `/queries`, `/pages`, `/links`, `/compare`, `/course` |
| `search_sync`       | Fetches new values, `action: bing`                                                                                                                               | `run`    | `POST /search-console/bing/runs`                                                       |
| `search_disconnect` | Disconnects Bing and deletes the values, `action: bing`                                                                                                          | `delete` | `DELETE /search-console/bing`                                                          |

If the sign-in ended, `connection.state` says `sign_in` and `missing` names the values with the reason `not_connected`, even when older ones are still there.

Every answer names `bing` as its source, `compare` names both. Periods count back in whole weeks from the newest state, because Bing delivers queries and pages by week.

## For operators

The access is free and covers all websites of the installation.

1. Under **Settings → Operator → Providers** choose **Set up** at Bing. The window opens the page **OAuth Client** at Bing. Read the terms of Microsoft there before you accept them.
2. Enter the name and the return address the window offers to copy. It is `https://YOUR-ADDRESS/api/v1/bing/callback`.
3. Copy the client ID and secret back into the window and sign in once yourself. That proves the access.

Before saving a new secret, Crawl Foundry asks Bing to check it against the client ID for free. A rejection, an unclear reply or an outage leaves the existing sign-in unchanged. If sign-in fails, follow the instructions shown when you return. The first successful sign-in confirms the saved version, even if the website is missing. Saving again resets this check. If Bing refuses it later, you receive one mail a day. If you remove it, stored values stay readable and new requests end. Microsoft describes the flow in [OAuth for Bing Webmaster](https://learn.microsoft.com/en-us/bingwebmaster/oauth2).
