# Displays and guides in the chat

Some connected programs can show charts, tables and buttons alongside a text answer. The same connection provides guides for agents. Both work without extra setup.

## Compact displays in the app

The [website chat](chat.md#check-a-figure) uses compact versions of the twelve displays with a chart and up to five rows. Only connected programs show the paid schedule display. Check the date and source below the chart. If it is empty, check the period, filters and access.

On keyword and search result cards, a dash means the value is unknown. Screen readers announce “unknown”.

On a rankings card, **Show in table** applies the suggested filter to the open rankings view of the same website. Other filters stay in place. The card cannot open links, change data or make a purchase. The actions below apply to connected programs.

## Displays

| Display                   | What it shows                                                                                           | What you can do in it                                           |
| ------------------------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Purchase                  | Items, what is there for free, highest price, balance and budget                                        | Buy for the amount on the button, or not                        |
| Schedule that costs money | What is measured and when, the most per run, per month and until the end, what was chosen automatically | Set it up for the amount on the button, or not                  |
| Overview                  | The key figures of a website by area and what was bought already                                        | Change the period                                               |
| Keywords                  | Keywords with search volume, difficulty and position, distributions and topics                          | Sort, set status, put into a list, get figures, delete          |
| Rankings                  | Course, gains and losses, single keywords, own pages that compete                                       | Change period and figure, open a keyword, measure again         |
| Local rankings            | A map with the position at every point and who is ahead there                                           | Switch between position and change, open a point, measure again |
| AI visibility             | Questions against assistants, share of mentions, answers and sources                                    | Filter for gaps, create a task, ask the questions again         |
| Page                      | Everything known about one page                                                                         | Load more parts, create a task, check the page again            |
| Website audit             | Health score, what moved it, findings and pages                                                         | Open a finding, create a task, check pages again                |
| Result of a task          | What an agent hands in, with the text before and after                                                  | Send it back with an instruction. You approve it in the app     |
| Report                    | The report as it would be created, in three looks and your agency's colors                              | Choose chapters and look, save it as a draft                    |
| Domain                    | Traffic, keywords and links per month with the year before                                              | Change the figure, see what was lost in a month                 |
| Search results            | A saved result page, its history and your page beside the first ten results                             | Compare for free, look at outlines, create a task               |

### Where they work

You can interact with displays if your program supports MCP Apps. Otherwise, you receive the same information as text.

### What a display may do

- A display has no rights of its own and no access data. Every button asks the program to call a tool, with the rights of the connection. Without the right the button does not appear.
- A purchase only happens with the button that names the amount, and only for the preview you see. Budget and approval apply as always. Some programs pass on a press without asking again.
- **Measure again** first shows items, highest price and balance. Nothing is measured before you confirm the amount. What is still fresh is not bought a second time. Local rankings can be measured again this way for a saved grid.
- A display loads nothing from other addresses and connects to nothing. Text from websites, searches and AI answers always appears as text, never as part of the page.
- Reports are saved as drafts. No display sends mail or publishes anything.

With the address `?tools=compact` only the tools loaded at once come with a display.

## Guides

A guide leads an agent through a job: which tools in which order, what costs money and when it asks a person. What is true about SEO is in the built-in knowledge, the guides point there. They belong to Crawl Foundry and carry its license AGPL-3.0.

| Guide                           | Job                                         |
| ------------------------------- | ------------------------------------------- |
| `crawlfoundry-keyword-research` | From an idea to a saved keyword list        |
| `crawlfoundry-competitor-gap`   | Find and close gaps to competitors          |
| `crawlfoundry-page-update`      | Improve one page                            |
| `crawlfoundry-audit`            | Work through the audit                      |
| `crawlfoundry-traffic-drop`     | Explain a drop with evidence                |
| `crawlfoundry-monthly-report`   | Prepare the monthly report as a draft       |
| `crawlfoundry-link-gap`         | Find links and win back lost ones           |
| `crawlfoundry-ai-visibility`    | Be named by AI assistants                   |
| `crawlfoundry-tasks`            | Work through the tasks of the Action Center |

Ask for the job in your own words, such as "Prepare the monthly report for November".

### Three ways to a guide

1. **With the connection.** Programs that can read skills from a connection get the guides from your installation automatically.
2. **From the knowledge.** Every program can read them with the tool `seo_knowledge`, view `skill`. Ask the agent for the guide by its name.
3. **As a plugin**, for programs that only know installed skills. It contains the guides, the connection stays a step of its own.

```bash
claude plugin marketplace add crawlfoundry/crawlfoundry
claude plugin install crawlfoundry@crawlfoundry

codex plugin marketplace add crawlfoundry/crawlfoundry
```

For other programs copy the folders from `packages/knowledge/plugin/skills` into their skills folder. Use only one way per program, otherwise it lists every guide twice.
