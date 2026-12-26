import type { Sample } from '../displays.ts'
import { frame } from './purchase.ts'

const id = (n: number) => `e2000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const day = (month: number) => new Date(Date.UTC(2026, month - 1, 22, 5, 10)).toISOString()
const at = day(12)
const run = (n: number, more = {}) => ({
  ...{ id: id(n), number: n, at: day(n), pages: 1840 - (12 - n) * 25, pageLimit: 5000 },
  ...{ complete: true, details: 'full', ...more },
})
const now = run(12)
const before = run(11)
const row = (
  rule: string,
  severity: string,
  category: string,
  pages: number,
  change: number | null,
) => ({
  ...{ rule, title: rule.replaceAll('_', ' '), severity, category, pages, change },
  move: change === null ? null : change > 0 ? 'up' : change < 0 ? 'down' : 'same',
  since: day(9),
})
const broken = row('link_broken', 'error', 'links', 38, 12)
const missing = row('http_error', 'error', 'reach', 9, 9)
const double = row('title_duplicate', 'warning', 'meta', 64, -21)
const unsized = row('image_unsized', 'warning', 'images', 212, 0)
const thin = row('content_thin', 'warning', 'content', 27, -4)
const fix = {
  link_broken: 'Das Ziel des Links ändern oder den Link entfernen.',
  http_error: 'Die Seite wiederherstellen oder auf eine passende Seite weiterleiten.',
  title_duplicate: 'Jeder Seite einen eigenen Titel geben, der ihren Inhalt nennt.',
}
const paths = ['/schuhe/trail', '/schuhe/strasse', '/ratgeber/groessen']
const answered = (data: object, more?: object) => ({
  ...frame,
  data,
  ...{ asOf: at, source: 'crawl', ...more },
  link: 'https://app.example/o/nordlicht/w/laufschuhe-profi/audits/12',
})
const rows = (total: number) => ({ page: { next: null, total } })
const overview = 'audit_overview'
const language = 'de'
const health = [64, 66, 65, 71, 74, 73, 78, 81, 79, 84, 86, 82]

export const cases: Record<string, Sample> = {
  ueberblick: {
    tool: overview,
    input: { view: 'summary', language },
    answered: answered({
      ...{ run: now, before },
      score: { value: 82, level: 'fair', before: 86 },
      pages: { checked: 1840, withErrors: 47, withFindings: 391 },
      findings: { errors: 47, warnings: 303, notices: 118 },
      exceptions: { rules: 1, findings: 14 },
      categories: [
        { category: 'images', rules: 2, findings: 212 },
        { category: 'meta', rules: 4, findings: 96 },
        { category: 'links', rules: 5, findings: 71 },
        { category: 'content', rules: 2, findings: 27 },
        { category: 'reach', rules: 1, findings: 9 },
      ],
      ...{
        worse: [
          { ...broken, paths },
          { ...missing, paths },
        ],
        better: [double, thin],
      },
      fixFirst: [
        { ...missing, fix: fix.http_error, paths },
        { ...broken, fix: fix.link_broken, paths },
        { ...double, fix: fix.title_duplicate, paths },
      ],
    }),
  },
  sauber: {
    tool: overview,
    input: { view: 'summary' },
    answered: answered({
      ...{ run: run(12, { complete: false, number: null }), before: null },
      score: { value: 100, level: 'good', before: null },
      pages: { checked: 6, withErrors: 0, withFindings: 0 },
      findings: { errors: 0, warnings: 0, notices: 0 },
      ...{ exceptions: null, categories: [], worse: [], better: [], fixFirst: [] },
    }),
  },
  verlauf: {
    tool: overview,
    input: { view: 'trends', metrics: ['health', 'errors', 'warnings'] },
    answered: answered({
      ...{ metrics: ['health', 'errors', 'warnings'], audits: 12 },
      points: health.map((value, n) => ({
        ...{ id: id(n + 1), number: n + 1, at: day(n + 1) },
        values: { health: value, errors: 180 - n * 12 + (n === 11 ? 21 : 0), warnings: 420 - n * 9 },
      })),
    }),
  },
  audits: {
    tool: overview,
    input: { view: 'runs' },
    answered: answered(
      {
        items: [12, 11, 10].map((n) => ({
          ...run(n),
          ...{ score: health[n - 1], errors: 180 - n * 11, warnings: 420 - n * 9, notices: 118 },
        })),
      },
      { ...rows(12), page: { next: 'cursor-2-abcdef', total: 12 } },
    ),
  },
  laeuft: {
    tool: overview,
    input: { view: 'progress', runId: id(60) },
    answered: answered(
      {
        ...{ runId: id(60), state: 'running', reason: null, auditId: null, pageLimit: 5000 },
        ...{ checked: 1284, queued: 412, errors: 31, failed: 4, pagesPerMinute: 96 },
        ...{ startedAt: at, lastPageAt: at },
      },
      { asOf: null },
    ),
  },
  befunde: {
    tool: 'audit_findings',
    input: { view: 'list', language },
    answered: answered(
      {
        ...{ run: now, before },
        items: [missing, broken, double, unsized, thin].map((entry) => ({ ...entry, excepted: 0 })),
      },
      rows(5),
    ),
  },
  befund: {
    tool: 'audit_findings',
    input: { view: 'rule', rule: 'link_broken', language },
    answered: answered(
      {
        run: now,
        rule: {
          ...{ rule: 'link_broken', title: 'Interne Links auf Fehlerseiten', severity: 'error' },
          category: 'links',
          what: 'Interne Links führen auf Seiten, die mit einem Fehler antworten.',
          why: 'Besucher landen in einer Sackgasse, und Google verliert den Weg zu weiteren Seiten.',
          fix: fix.link_broken,
        },
        items: [
          ['/ratgeber/schuhweite', '/ratgeber/schuhweite-messen', 'Schuhweite richtig messen'],
          ['/laufschuhe/breite-fuesse', '/ratgeber/schuhweite-messen', null],
          ['/marken/nordwind', '/marken/nordwind/herbst-2024/ausverkauf-restposten', 'Restposten'],
        ].map(([path, requested, excerpt], n) => ({
          ...{ id: id(70 + n), path, status: 200, count: 1, from: path, requested, excerpt },
          ...{ placement: 'content', excepted: n === 2 },
        })),
      },
      { page: { next: 'cursor-2-abcdef', total: 38 } },
    ),
  },
  kennzahlen: {
    tool: overview,
    input: { view: 'compare' },
    answered: answered({
      ...{ before, after: now },
      metrics: [
        ['health', 86, 82],
        ['pages', 1815, 1840],
        ['errors', 38, 47],
        ['warnings', 328, 303],
        ['orphans', 12, 12],
        ['structure', null, 71],
      ].map(([metric, from, to]) => ({
        ...{ metric, before: from, after: to },
        difference: from === null ? null : Number(to) - Number(from),
      })),
      ...{ common: null, notCompared: [] },
    }),
  },
  behoben: {
    tool: overview,
    input: { view: 'compare_findings', limit: 100 },
    answered: answered(
      {
        ...{ before, after: now },
        items: [
          { rule: 'title_duplicate', new: 3, fixed: 24, unchanged: 61 },
          { rule: 'link_broken', new: 14, fixed: 2, unchanged: 24 },
          { rule: 'http_error', new: 9, fixed: 0, unchanged: 0 },
          { rule: 'image_unsized', new: 0, fixed: 0, unchanged: 212 },
        ],
      },
      rows(4),
    ),
  },
  seiten: {
    tool: overview,
    input: { view: 'compare_pages' },
    answered: answered(
      {
        ...{ before, after: now },
        items: [
          {
            ...{ id: id(80), path: '/marken/nordwind/herbst-2024', clicks: 12, clicksBefore: 96 },
            ...{ new: ['http_error'], fixed: [], impressions: 410 },
          },
          {
            ...{ id: id(81), path: '/laufschuhe/breite-fuesse', clicks: 1240, clicksBefore: 1105 },
            ...{ new: ['link_broken'], fixed: ['title_duplicate', 'title_long'], impressions: 38_400 },
          },
          {
            ...{ id: id(82), path: '/impressum', clicks: null, clicksBefore: null },
            ...{ new: [], fixed: ['description_missing'], impressions: null },
          },
        ],
      },
      rows(3),
    ),
  },
  text: {
    tool: overview,
    input: { view: 'alerts' },
    answered: answered({
      ...{
        enabled: true,
        recipients: 'managers',
        triggers: ['findings'],
        severity: 'error',
        threshold: 1,
      },
    }),
  },
}
export const answers = ({ view, action }: Record<string, unknown>) => {
  if (action === 'create') return { ...frame, data: { task: id(90), number: 58, status: 'created' } }
  if (action === 'recheck') return { ...frame, data: { runId: id(60), pageLimit: 38 } }
  return Object.values(cases).find(({ input }) => input?.view === view)?.answered ?? {}
}
