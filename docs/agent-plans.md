# Recheck a work package with an agent

[Deutsch](de/agent-plans.md)

Open **Action Center → Agents** for the selected website. The cards use saved work packages. The technical agent proposes a change based on the audit rule. The search analysis agent uses the selected page, query and measurement period. Both follow built-in rules. No model or CMS connection is required. Opening a card never starts a job or changes your website.

## Review the next step

1. Create a work package from a finding in **Site audit** or from a loss in Google Search. Open the corresponding card under **Agents** and choose **Open work package**.
2. A site manager can assign the work and approve the implementation. Reassigning it clears that approval. Only the assignee can mark assigned work as applied. Editors can also handle unassigned audit findings directly.
3. Make the change on your website. Choose **Mark as applied** or decline the suggestion. Approval and confirmation alone provide no evidence that the problem is fixed.

## Authorize one check

- **Technical finding.** Choose **Start recheck**. Check the target, rule, page limit and cost. For an HTML export, select the revised files with the original path and coverage. Choose **Approve once**. Public HTTPS checks require their own current site authorization. A new attempt needs a new confirmation. Inspect the last run before retrying an interrupted check.
- **Search performance.** Choose **Recheck search performance** and confirm the page, period and metric. This compares saved readings without contacting Google. A later period of equal length must contain a matching row. If it is missing, the check stays pending. An improvement does not explain what caused it.

## Review the result

Follow the last run back to the work package to compare the original evidence with the latest observation. A missing page or a change in coverage cannot prove a fix. An HTML export can only confirm the contents of the supplied files.

With editing access and the reports module enabled, choose **Open recheck in a report** on a package with a comparable result. The preview covers this package alone and follows the selected date range. It omits raw evidence, task identifiers and team names. Saving a draft and sharing a report are separate actions. Example data never enters the report.
