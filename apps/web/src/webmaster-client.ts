import { hc } from 'hono/client'
import type { BingApi } from '@crawlfoundry/server/bing'
import type { ChromeSpeedApi } from '@crawlfoundry/server/chrome-speed'
import type { IndexNowApi } from '@crawlfoundry/server/index-now'
import {
  BingConnection,
  BingReport,
  BingRowCourse,
  BingStart,
  type BingCourseQuery,
  type BingLogin,
  type BingReportQuery,
} from '@crawlfoundry/contracts/bing'
import { SiteComparison } from '@crawlfoundry/contracts/site-comparison'
import {
  ChromeSpeed,
  SpeedFetched,
  SpeedPages,
  SpeedPagesQuery,
  speedSpan,
  SpeedTasks,
  SpeedTasksInput,
  type SpeedBatch,
  type SpeedTarget,
} from '@crawlfoundry/contracts/chrome-speed'
import { ChangeReports } from '@crawlfoundry/contracts/change-reports'
import { IndexPing, PingReport } from '@crawlfoundry/contracts/index-ping'
import { read } from './api-response.ts'

// Free services around the own website: Chrome users, IndexNow and Bing.
export function webmasterClient(headers: Record<string, string>, param: { workspaceId: string }) {
  const { 'chrome-speed': speed, 'site-comparison': beside } = hc<ChromeSpeedApi>('/', { headers }).api
    .v1.workspaces[':workspaceId']
  const ping = hc<IndexNowApi>('/', { headers }).api.v1.workspaces[':workspaceId']['index-now']
  const { bing } = hc<BingApi>('/', { headers }).api.v1.workspaces[':workspaceId']
  return {
    chromeSpeed: (query: SpeedTarget, signal: AbortSignal) =>
      read(speed.$get({ param, query }, { init: { signal } }), ChromeSpeed),
    // The website and every confirmed competitor with their course.
    compareChromeSpeed: (signal: AbortSignal) =>
      read(
        speed.compare.$get({ param, query: { weeks: speedSpan } }, { init: { signal } }),
        ChromeSpeed,
      ),
    chromeSpeedPages: (input: SpeedPagesQuery, signal: AbortSignal) => {
      const { page, size, ...filter } = SpeedPagesQuery.parse(input)
      const query = { ...filter, page: String(page), size: String(size) }
      return read(speed.pages.$get({ param, query }, { init: { signal } }), SpeedPages)
    },
    fetchChromeSpeed: (json: SpeedBatch) => read(speed.batch.$post({ param, json }), SpeedFetched),
    speedTasks: (json: SpeedTasksInput) =>
      read(speed.tasks.$post({ param, json: SpeedTasksInput.parse(json) }), SpeedTasks),
    // Pages of the website and of every confirmed competitor, read by the own crawler.
    siteComparison: (signal: AbortSignal) =>
      read(beside.$get({ param }, { init: { signal } }), SiteComparison),
    compareSites: () => read(beside.$post({ param, json: {} }), SiteComparison),
    indexNow: (signal: AbortSignal) => read(ping.$get({ param }, { init: { signal } }), IndexPing),
    checkIndexNow: () => read(ping.check.$post({ param, json: {} }), IndexPing),
    // Tells the search engines behind IndexNow that these pages changed.
    reportPages: (paths: string[]) => read(ping.submit.$post({ param, json: { paths } }), PingReport),
    changeReports: (signal: AbortSignal) =>
      read(ping.changes.$get({ param }, { init: { signal } }), ChangeReports),
    bing: (signal: AbortSignal) => read(bing.$get({ param }, { init: { signal } }), BingConnection),
    // Clicks, impressions and positions of one period, next to those of Search Console.
    bingReport: (json: BingReportQuery, signal: AbortSignal) =>
      read(bing.report.$post({ param, json }, { init: { signal } }), BingReport),
    bingCourse: (json: BingCourseQuery, signal: AbortSignal) =>
      read(bing.course.$post({ param, json }, { init: { signal } }), BingRowCourse),
    connectBing: () => read(bing.connect.$post({ param, json: {} }), BingConnection),
    beginBing: (json: BingLogin) => read(bing.begin.$post({ param, json }), BingStart),
    refreshBing: () => read(bing.refresh.$post({ param, json: {} }), BingConnection),
    disconnectBing: () => read(bing.disconnect.$post({ param, json: {} }), BingConnection),
  }
}
