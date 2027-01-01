import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { ruleText, type RuleLocale } from '@crawlfoundry/contracts/audit-export'
import type { CreatePackage, RepairGroup, Rule } from '@crawlfoundry/contracts/evidence'
import {
  auditInsights,
  auditReader,
  type Database,
  type Principal,
  type taskWork,
} from '@crawlfoundry/database'
import { z } from 'zod'
import { comparableRuns } from './audit-run.ts'
import { readRun, sameCause, type RunContext } from './audit-reader.ts'
import { trafficOf } from './audit-traffic.ts'
import { Fault } from './fault.ts'
import { siteLocale } from './market-access.ts'
import { partOf } from './person-or-grant.ts'

// What somebody needs to work off a finding without asking back: why it matters, the names and
// figures the audit already has and when it is done. Written when the task is opened, so it keeps
// what was true then. Every reader may read one area. Without him only his facts are missing.
export type FindingReaders = { audit: Principal | undefined; search: Principal | undefined }

const Kept = z.strictObject({
  at: z.number(),
  path: z.string(),
  status: z.number().nullable(),
  title: z.string().nullable(),
  description: z.string().nullable(),
})
const Facts = z.strictObject({
  now: Kept,
  // The newest comparable audit in which the page had no such finding.
  before: Kept.nullable(),
  // The other half of the same fault: broken targets of the page, or the pages that link to it.
  links: z.array(auditReader.BrokenLink),
  total: z.number(),
  // Pages that lead to the same broken targets.
  also: z.array(auditReader.BrokenLink),
})
type Facts = z.infer<typeof Facts>
const linkLimit = 10

async function factsOf(
  { tx, s, run }: RunContext,
  { auditId, urlId, rule }: CreatePackage,
): Promise<Facts | undefined> {
  const pageOf = async ({ summary }: typeof run) => {
    const page = { part: 'page', focus: urlId } as const
    const [row] = (await auditInsights.inventory(tx, s, summary.auditId, page))?.rows ?? []
    if (!row) return undefined
    const { path, status, facts, issues } = row
    const { title = null, description = null } = facts ?? {}
    return { issues, kept: { at: summary.checkedAt, path, status, title, description } }
  }
  const now = await pageOf(run)
  if (!now) return undefined
  let before: Facts['before'] = null
  for (const earlier of await comparableRuns(tx, s, run)) {
    const page = await pageOf(earlier)
    if (!page || page.issues.includes(rule)) continue
    before = page.kept
    break
  }
  const linked = sameCause[rule]
    ? (await auditReader.brokenLinks(tx, s, auditId, [urlId], linkLimit))[urlId]
    : undefined
  const targets = rule === 'link_broken' ? (linked?.pages ?? []) : []
  const others = await auditReader.brokenLinks(
    ...([tx, s, auditId, targets.map((page) => page.urlId), linkLimit] as const),
  )
  const also = new Map(
    Object.values(others).flatMap(({ pages }) =>
      pages.filter((page) => page.urlId !== urlId).map((page) => [page.urlId, page] as const),
    ),
  )
  return {
    ...{ now: now.kept, before, links: linked?.pages ?? [], total: linked?.total ?? 0 },
    also: [...also.values()].slice(0, linkLimit),
  }
}

const cut = (text: string, most: number) => (text.length > most ? text.slice(0, most - 1) + '…' : text)
export function repairWords(group: RepairGroup, language: RuleLocale, title: string, rule?: Rule) {
  const { pageCount, pages, remaining } = group
  const de = language === 'de'
  const more = pageCount - pages.length
  const rest = more ? (de ? ` und ${more} weitere` : ` and ${more} more`) : ''
  const count = de ? `${pageCount} Seiten` : `${pageCount} pages`
  const result = remaining
    ? de
      ? ` · Weiter vorhanden auf ${remaining === 1 ? 'einer Seite' : remaining + ' Seiten'}`
      : ` · Still present on ${remaining} ${remaining === 1 ? 'page' : 'pages'}`
    : ''
  const reference = de ? `Site Audit → Befunde → ${title}` : `Site Audit → Findings → ${title}`
  const fix =
    rule &&
    [
      'title_duplicate',
      'description_duplicate',
      'http_error',
      'link_broken',
      'link_redirect',
      'external_link_broken',
      'html_large',
    ].includes(rule)
      ? ruleText(rule, language).fix
      : de
        ? 'Prüfe zuerst die gemeinsame Vorlage.'
        : 'Check the shared template first.'
  const subject =
    rule === 'http_error' ? `${title} · ${count}` : `${title} ${de ? 'auf' : 'on'} ${count}`
  return {
    title: `${subject}${result} · ${pages.join(', ')}${rest} · ${reference}`,
    goal: de
      ? `Behebe die Ursache für alle ${count}. ${fix} Alle Seiten findest du unter „${reference}“.`
      : `Fix the cause for all ${count}. ${fix} Find all pages under “${reference}”.`,
    acceptance: de
      ? `Das nächste vollständige Site Audit prüft alle ${count} und meldet auf keiner mehr „${title}“.`
      : `The next complete Site Audit checks all ${count} and reports “${title}” on none of them.`,
    evidence: [
      ...pages.map((page) => ({
        label: de ? 'Betroffene Seite' : 'Affected page',
        value: cut(page, 300),
      })),
      ...(more
        ? [{ label: de ? 'Weitere im Site Audit' : 'More in Site Audit', value: rest.trim() }]
        : []),
    ].map((fact, i) => ({ source: 'site_audit', ref: 'review:' + i, ...fact })),
  }
}

export async function findingWords(
  db: Database,
  actor: Principal,
  readers: FindingReaders,
  site: WorkspaceId,
  finding: CreatePackage,
  group?: RepairGroup,
): Promise<taskWork.TaskWords> {
  const { auditId, rule } = finding
  const language = await siteLocale(db, actor, site)
  const say = (de: string, en: string) => (language === 'de' ? de : en)
  const day = (at: number | string) =>
    new Date(at).toLocaleDateString(say('de-DE', 'en-GB'), { dateStyle: 'medium', timeZone: 'UTC' })
  const read = await partOf(readers.audit, (as) =>
    readRun(db, as, site, auditId, 'pages', Facts, (context) => factsOf(context, finding)),
  ).catch((error: unknown) => {
    // Opening the task gives the reason in the words of the task.
    if (error instanceof Fault && ['not_found', 'detail_expired'].includes(error.code)) return undefined
    throw error
  })
  const facts = read && 'now' in read ? read : undefined
  const { title, why } = ruleText(rule, language)
  const repair = group && repairWords(group, language, title, rule)
  const evidence: taskWork.TaskWords['evidence'] = repair?.evidence ?? []
  // A figure nobody measured is left out.
  const state = (label: string, value: string | number | null, url?: string) => {
    if (value === null || value === '') return
    evidence.push({
      ...{ source: 'stated', ref: String(evidence.length + 1), label },
      value: typeof value === 'number' ? value : cut(value, 300),
      ...(url && url.length <= 1024 && { url }),
    })
  }
  if (facts) {
    const { now, before, links, total, also } = facts
    const field = rule.startsWith('description_') ? 'description' : 'title'
    const name = field === 'title' ? say('Titel', 'Title') : say('Beschreibung', 'Description')
    if (rule === 'http_error') state(say('Antwort der Seite', 'Answer of the page'), now.status)
    if (before) {
      if (rule === 'http_error' || rule.startsWith(field + '_'))
        state(say(`${name} am ${day(before.at)}`, `${name} on ${day(before.at)}`), before[field])
      state(say('Zuletzt ohne diesen Befund', 'Last without this finding'), day(before.at))
    }
    if (rule.startsWith(field + '_')) state(say(`${name} jetzt`, `${name} now`), now[field])
    const linked = ({ path, status, anchor }: auditReader.BrokenLink) =>
      path +
      (status >= 400 ? ` (${status})` : '') +
      (anchor ? say(`, Linktext „${anchor}“`, `, link text “${anchor}”`) : '')
    const [target, source] = [say('Kaputtes Ziel', 'Broken target'), say('Verlinkt von', 'Linked from')]
    for (const link of links) state(rule === 'link_broken' ? target : source, linked(link), link.url)
    for (const link of also)
      state(say('Ebenso verlinkt von', 'Also linked from'), linked(link), link.url)
    if (total > links.length) state(say('Betroffene Links insgesamt', 'Links in total'), total)
    const traffic = await trafficOf(db, readers.search, site)
    if ('period' in traffic.basis) {
      const { clicks, clicksBefore } = traffic.of(now.path)
      state(say('Klicks von Google', 'Clicks from Google'), clicks)
      state(say('Klicks davor', 'Clicks before'), clicksBefore)
      const { period, compare } = traffic.basis
      if (clicks !== null)
        state(
          say('Zeitraum der Klicks', 'Period of the clicks'),
          `${day(period.from)} – ${day(period.to)}` +
            (compare ? say(', davor ', ', before ') + `${day(compare.from)} – ${day(compare.to)}` : ''),
        )
    }
    state(say('Stand des Audits', 'Date of the audit'), day(now.at))
  }
  // Reason and acceptance hold nothing the website wrote: programs take them as an order.
  if (repair)
    return {
      rationale: repair.goal + ' ' + cut(why, 1500),
      acceptance: [repair.acceptance],
      evidence,
    }
  const acceptance = [
    ...(rule === 'link_broken'
      ? [
          say(
            'Kein Link auf dieser Seite führt noch auf eine Fehlerseite.',
            'No link on this page leads to an error page.',
          ),
        ]
      : []),
    ...(rule === 'http_error'
      ? [
          say(
            'Die Seite ist wieder erreichbar oder leitet auf eine passende Seite weiter, oder kein Link führt mehr dorthin.',
            'The page can be reached again or redirects to a fitting page, or no link leads there any more.',
          ),
        ]
      : []),
    say(
      `Der nächste Crawl meldet für diese Seite nicht mehr „${title}“.`,
      `The next crawl no longer reports “${title}” for this page.`,
    ),
  ]
  // One fault, two findings: whoever works on one of them knows about the other.
  const other = facts?.links.length && sameCause[rule]
  const twin = other && ruleText(other, language).title
  const shared = twin
    ? say(
        ` Im selben Audit steht dazu der Befund „${twin}“. Ist das Ziel wieder erreichbar oder weitergeleitet, sind beide behoben.`,
        ` The same audit also reports “${twin}”. Once the target can be reached or redirects, both are fixed.`,
      )
    : ''
  return { rationale: cut(why, 1500) + shared, evidence, acceptance }
}
