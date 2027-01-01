# Periods and comparisons

Choose **Period** to compare figures for the same days. The following choices count full days in the app.

| Choice | Days |
| ------ | ---- |
| 7 d    | 7    |
| 1 m    | 30   |
| 3 m    | 90   |
| 6 m    | 180  |
| 12 m   | 365  |
| 16 m   | 480  |

**Rankings** also offers **2 m** (60 days) and **24 m** (730 days). Measurements taken today also appear. Rankings opens with **No comparison**.

- A step always counts fixed days back, never calendar months. Days follow UTC.
- The period ends yesterday, the last complete day. Today appears only in the live figure of the visitor overview and in measurements that are a point in time, such as rankings, local scans, content checks and imports.
- The overview opens with one month. Rankings and the domain overview open with three months. Pages without period figures omit the selector.

In [REST](rest-api.md) and [MCP](mcp.md), `period=1m` counts back one calendar month from the end date. For example, a period ending on 31 March starts on 1 March. To match specific days in the app, pass `from` and `to` instead. For [ranking history](mcp-rankings.md), use dates for 24 months.

## Choose the comparison

Open **Comparison** to see the options. Hover over the icon to check your current choice.

| Choice        | What it compares with                   |
| ------------- | --------------------------------------- |
| Period before | The same number of days directly before |
| Previous year | The same days one year earlier          |
| No comparison | Nothing, you only see the chosen period |

In **Rankings**, **7 d** includes seven full days plus today. **Period before** compares these eight days with the eight days immediately before them.

- The choice applies to the whole page and is part of the address. A bookmark or a shared link opens it again.
- If data of the previous year is missing, the entry is locked and names the month from which it works, as far as that is known.
- You can compare individual Google Search rows with the previous year for periods of up to 90 days. Stored totals support longer comparisons if the data is available.
- Single figures without a previous year show no change. This concerns the rows of the tables, goals and visits from AI assistants.
- Pages without earlier figures do not show the icon.

## When days are missing

- Search Console delivers final figures about three days late. Until then the chart ends earlier and names these days **Not delivered yet**. They never count as zero, and the comparison uses the same number of days.
- Google Analytics counts days in the time zone of its property. A day can therefore be incomplete for a few hours.
- If only a shorter report is stored, you see it as partial coverage while the rest loads. Loading figures from your own sources costs nothing.
- Unique visitors exist only for periods the source has counted itself. They cannot be added up from single days.
