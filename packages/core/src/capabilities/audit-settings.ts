import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { PerformanceSettingsInput } from '@crawlfoundry/contracts/audit-performance'
import { readRun } from '../audit-reader.ts'
import { auditPerformance } from '../index.ts'
import { OperationId } from '@crawlfoundry/contracts/access'
import {
  Alerts,
  AlertsInput,
  CancelInput,
  Cancelled,
  Exception,
  ExceptionChange,
  ExceptionInput,
  ExceptionOnly,
  Exceptions,
  ExceptionsInput,
  ExportInput,
  ImportInput,
  NoInput,
  Preview,
  PreviewInput,
  Profile,
  ProfileChange,
  ProfileInput,
  ProfileOnly,
  ProfileRemoved,
  Profiles,
  RecheckInput,
  RecheckPreviewInput,
  sample,
  Settings,
  SettingsInput,
  Started,
  StartInput,
  type CrawlOptions,
  type RecheckOptions,
} from '@crawlfoundry/contracts/agent/audit-api'
import { AuditRef } from '@crawlfoundry/contracts/agent/audit'
import { Deleted, FileReady, Restored } from '@crawlfoundry/contracts/agent/items'
import { CrawlList, SiteCrawl, SiteImport } from '@crawlfoundry/contracts/audit'
import {
  AuditAlertRule,
  AuditProfile,
  ExceptionId,
  isActive,
  SaveException,
  type AuditException,
} from '@crawlfoundry/contracts/audit-preferences'
import {
  auditExceptions,
  auditFindingPages,
  cancelAudit,
  changeAuditException,
  changeAuditPreferences,
  changeCrawlSettings,
  crawlPreview,
  crawlSettings,
  Fault,
  getAuditPreferences,
  importSite,
  placeOf,
  saveAuditExceptions,
  startSiteCrawl,
} from '../index.ts'
import { paths, ruleOf, time } from './audit-parts.ts'
import { speedUpdate } from './chrome-speed.ts'
import { comparisonStart } from './site-comparison.ts'
import { wrong } from './execute.ts'
import { asFile, fromTrash, toTrash } from './items.ts'
import { slice } from './paging.ts'
import { purchaseService, capability, tool, type Answer, type Call } from './registry.ts'
import { nameOf } from './websites.ts'

// Starting a crawl and everything a person sets for the Site Audit.
const read = { right: 'read' } as const
const write = { right: 'write' } as const
const start = { right: 'run', additive: true } as const

// The crawl that a preview prices and a start runs: the saved settings and what was named.
type Plan = z.input<typeof SiteCrawl>
async function planned(call: Call, options: CrawlOptions): Promise<Plan> {
  const { source = 'links', subdomains, ...choice } = options
  const saved = await crawlSettings(call.db, call.actor, call.site.id)
  const {
    pageLimit = saved.pageLimit,
    rendering = saved.rendering,
    maxDepth = saved.maxDepth ?? undefined,
    exclude = saved.exclude,
    include,
  } = choice
  const scope = { maxDepth, include, ...(exclude.length && { exclude }) }
  return {
    ...{ pageLimit, rendering },
    ...(choice.assets !== undefined && { assets: choice.assets }),
    ...((maxDepth || include || exclude.length > 0) && { scope }),
    ...(source === 'sitemap' && { crawl: source }),
    ...(subdomains && { subdomains }),
  }
}
const mostRechecked = 500
async function rechecked(call: Call, { auditId, rule, urls }: RecheckOptions): Promise<Plan> {
  const { db, actor, site } = call
  if (!rule === !urls) throw wrong('urls', 'rule_or_urls')
  let found: string[]
  if (rule) {
    const query = { audit: auditId, rule: ruleOf(rule), limit: mostRechecked }
    const { items } = await auditFindingPages(db, actor, site.id, query)
    // List crawls can only recheck the main site.
    if (items.some((item) => item.host)) throw wrong('rule', 'other_website')
    found = items.map(({ path }) => path)
    if (found.some((path) => !CrawlList.element.safeParse(path).success))
      throw wrong('rule', 'use_link_crawl')
  } else {
    if (auditId !== undefined)
      await readRun(db, actor, site.id, auditId, 'figures', z.literal(true), () =>
        Promise.resolve(true as const),
      )
    found = (urls ?? []).map((url) => {
      const place = placeOf(url, site.domain)
      if (!place || place.host || place.paths[0] === undefined) throw wrong('urls', 'other_website')
      return place.paths[0]
    })
  }
  const pages = [...new Set(found)]
  if (!pages.length) throw new Fault('not_found')
  return { pageLimit: pages.length, crawl: 'list', urls: pages }
}
function valid(input: Plan) {
  const plan = SiteCrawl.safeParse(input)
  if (!plan.success) throw wrong(String(plan.error.issues[0]?.path[0] ?? ''), 'invalid_value')
  return plan.data
}

// Free where our own crawler has no price. Elsewhere the same answer holds the price that
// purchases_confirm takes, for connections that may buy crawls.
async function priced(call: Call, input: Plan): Promise<Answer<z.output<typeof Preview>>> {
  const plan = valid(input)
  const { db, actor, site, purchases } = call
  const { origin, online, maximumCents, ...size } = await crawlPreview(db, actor, site.id, plan)
  const ready = online && origin !== null
  const buyer = maximumCents ? call.as('audit', 'buy') : undefined
  const purchase =
    buyer && ready
      ? await purchaseService(purchases).preview({ actor: buyer, site: site.id }, 'audit.crawl', plan)
      : null
  return {
    data: {
      ...size,
      ...{ ready, free: !maximumCents, maximumCents: maximumCents ?? 0, purchase },
      notReady: ready ? null : origin === null ? 'no_address' : 'crawler_offline',
      startIn:
        maximumCents && buyer ? 'purchase' : !maximumCents && call.as('audit', 'run') ? 'here' : 'app',
    },
    link: paths.audit,
  }
}
const preview = capability({
  id: 'audit.preview',
  ...read,
  title: { de: 'Crawl vorab ansehen', en: 'Preview a crawl' },
  text: {
    de: 'Umfang und Höchstpreis eines Crawls, ohne ihn zu starten.',
    en: 'Size and highest price of a crawl without starting it.',
  },
  input: PreviewInput,
  output: Preview,
  untrusted: ['purchase.omitted.phrases'],
  rest: { method: 'POST', path: '/audits/preview' },
  example: { pageLimit: 100 },
  run: async (call, options) => priced(call, await planned(call, options)),
})
const previewRecheck = capability({
  id: 'audit.recheck_preview',
  ...read,
  title: { de: 'Nachprüfung vorab ansehen', en: 'Preview a recheck' },
  text: {
    de: 'Zeigt Umfang und Höchstpreis. Für Adressen wie /shop?page=2 wählst du die Prüfung über interne Links.',
    en: 'Shows the size and maximum price. For addresses like /shop?page=2, choose a crawl via internal links.',
  },
  input: RecheckPreviewInput,
  output: Preview,
  untrusted: ['purchase.omitted.phrases'],
  rest: { method: 'POST', path: '/audits/{auditId}/rechecks/preview' },
  example: { auditId: sample.audit, urls: ['/'] },
  run: async (call, options) => priced(call, await rechecked(call, options)),
})
export const auditPreviewTool = tool(
  {
    name: 'audit_preview',
    title: { de: 'Site Audit vorab ansehen', en: 'Preview a Site Audit' },
    text: {
      de: 'Zeigt vor dem Start, wie viele Seiten ein Crawl oder eine Nachprüfung erfasst, ob der Crawler bereit ist und was es höchstens kostet. startIn sagt, wie es weitergeht: here kostenlos mit audit_start, purchase mit purchases_confirm und purchase.previewId, app durch einen Menschen in der App. Startet und kauft nichts.',
      en: 'Shows before the start how many pages a crawl or a recheck covers, whether the crawler is ready and the highest price. startIn says how to go on: here is free with audit_start, purchase means purchases_confirm with purchase.previewId within five minutes, app means a person starts it in the app. Starts and buys nothing.',
    },
  },
  { view: { crawl: preview, recheck: previewRecheck } },
)

// Only what is free. A crawl with a price answers conflict with reason needs_purchase.
async function begin(call: Call, input: Plan, requestId: string | undefined) {
  const plan = valid({ ...input, priceVersion: null })
  const { db, actor, site } = call
  const { operationId } = await startSiteCrawl(
    ...([db, actor, site.id, requestId ?? randomUUID(), plan] as const),
  )
  return { data: { runId: operationId, pageLimit: plan.pageLimit }, link: paths.audit }
}
const crawl = capability({
  id: 'audit.start',
  ...start,
  title: { de: 'Site Audit starten', en: 'Start a Site Audit' },
  text: {
    de: 'Prüft die Website neu, mit den gespeicherten Einstellungen oder eigenen Grenzen.',
    en: 'Checks the website again, with the saved settings or own limits.',
  },
  input: StartInput,
  output: Started,
  rest: { method: 'POST', path: '/audits/runs', status: 202 },
  example: { pageLimit: 25, requestId: sample.run },
  run: async (call, { requestId, ...options }) => begin(call, await planned(call, options), requestId),
})
const recheck = capability({
  id: 'audit.recheck',
  ...start,
  title: { de: 'Seiten nachprüfen', en: 'Check pages again' },
  text: {
    de: 'Prüft genannte Seiten oder die Seiten eines Befunds erneut. Für Adressen wie /shop?page=2 wählst du die Prüfung über interne Links.',
    en: 'Rechecks named pages or the pages of a finding. For addresses like /shop?page=2, choose a crawl via internal links.',
  },
  input: RecheckInput,
  output: Started,
  rest: { method: 'POST', path: '/audits/{auditId}/rechecks', status: 202 },
  example: { auditId: sample.audit, urls: ['/'], requestId: sample.recheck },
  run: async (call, { requestId, ...options }) => begin(call, await rechecked(call, options), requestId),
})
export const auditStartTool = tool(
  {
    name: 'audit_start',
    title: { de: 'Audit und Ladezeiten starten', en: 'Start an audit or fetch loading times' },
    text: {
      de: 'Startet einen kostenlosen Crawl der Website oder prüft Seiten nach. Das dauert je nach Größe Minuten. Läuft schon einer, kommt conflict. Hat der Crawl einen Preis, startet nichts und reason ist needs_purchase: dann audit_preview und purchases_confirm. Danach audit_overview mit view progress und der runId, fertige Audits stehen in view runs. Abbrechen mit runs_cancel. chrome_speed crawlt nichts, es holt die Ladezeiten echter Chrome-Nutzer, die danach chrome_speed zeigt. competitor_pages liest wenige Seiten der Website und ihrer Wettbewerber, das Ergebnis zeigt chrome_speed mit view competitor_pages.',
      en: 'Starts a free crawl of the website or checks pages again. It takes minutes, depending on the size. conflict means one is running already. If the crawl has a price, nothing starts and reason is needs_purchase: use audit_preview and purchases_confirm instead. Then use audit_overview with view progress and the runId, finished audits are in view runs. runs_cancel stops it. chrome_speed crawls nothing, it fetches the loading times of real Chrome users that the tool chrome_speed then shows. competitor_pages reads a few pages of the website and its competitors, chrome_speed with view competitor_pages shows the result.',
    },
  },
  { action: { crawl, recheck, chrome_speed: speedUpdate, competitor_pages: comparisonStart } },
)
const upload = capability({
  id: 'audit.import',
  ...start,
  title: { de: 'HTML-Dateien prüfen', en: 'Check HTML files' },
  text: {
    de: 'Prüft bis zu 25 eigene HTML-Dateien einer Website, die nicht öffentlich ist. Nutze dafür eine eigene Website, die du unter Organisation anlegst. Je Anfrage höchstens 1 MB.',
    en: 'Checks up to 25 own HTML files of a website that is not public. Use a separate site created under Organization. At most 1 MB per request.',
  },
  input: ImportInput,
  output: Started,
  rest: { method: 'POST', path: '/audits/imports', status: 202 },
  example: {
    files: [{ path: '/', html: '<!doctype html><title>Garten</title><h1>Garten</h1>' }],
    requestId: sample.import,
  },
  async run({ db, actor, site }, { files, part, requestId }) {
    const input = SiteImport.safeParse({
      ...{ mode: 'export', pageLimit: files.length, files },
      ...(part && { subset: true }),
    })
    if (!input.success) throw wrong('files', 'invalid_value')
    const { operationId } = await importSite(
      ...([db, actor, site.id, requestId ?? randomUUID(), input.data] as const),
    )
    return { data: { runId: operationId, pageLimit: files.length }, link: paths.audit }
  },
})
const cancel = capability({
  id: 'audit.cancel',
  right: 'run',
  title: { de: 'Crawl abbrechen', en: 'Stop a crawl' },
  text: {
    de: 'Bricht einen laufenden oder wartenden Crawl ab. Das kostet nichts.',
    en: 'Stops a running or waiting crawl. It costs nothing.',
  },
  input: CancelInput,
  output: Cancelled,
  rest: { method: 'POST', path: '/audits/{runId}/cancel' },
  example: { runId: sample.run },
  async run({ db, actor, site }, { runId }) {
    const id = OperationId.parse(runId)
    const { status } = await cancelAudit(db, actor, site.id, id, { confirmed: true })
    return { data: { runId, stopping: status !== 'cancelled' }, link: paths.audit }
  },
})

// Settings
const settings = capability({
  id: 'audit.settings',
  ...read,
  title: { de: 'Crawl-Einstellungen', en: 'Crawl settings' },
  text: {
    de: 'Womit neue Audits dieser Website beginnen.',
    en: 'What new audits of this website start with.',
  },
  input: NoInput,
  output: Settings,
  rest: { method: 'GET', path: '/audit-settings' },
  untrusted: ['exclude'],
  example: {},
  run: async ({ db, actor, site }) => ({ data: await crawlSettings(db, actor, site.id) }),
})
const saveSettings = capability({
  id: 'audit.settings_save',
  ...write,
  idempotent: true,
  title: { de: 'Crawl-Einstellungen ändern', en: 'Change crawl settings' },
  text: {
    de: 'Umfang, Skripte, Klicktiefe, ausgeschlossene Ordner und Laborseiten. Nur genannte Werte ändern sich.',
    en: 'Size, scripts, click depth, excluded folders and lab pages. Only named values change.',
  },
  input: SettingsInput,
  output: Settings,
  rest: { method: 'PATCH', path: '/audit-settings' },
  untrusted: ['exclude'],
  example: { maxDepth: 6 },
  run: async ({ db, actor, site }, change) => ({
    data: await changeCrawlSettings(db, actor, site.id, change),
  }),
})

const profileText = ['name', 'include', 'exclude']
const profileOf = ({
  name,
  pageLimit,
  scope = {},
  sitemap,
  render,
}: AuditProfile): z.infer<typeof Profile> => ({
  ...{ id: name, name, pageLimit, sitemap: sitemap ?? false, render: render ?? false },
  ...{ maxDepth: scope.maxDepth ?? null, include: scope.include ?? [], exclude: scope.exclude ?? [] },
})
const preferences = async ({ db, actor, site }: Call) => {
  const { settings } = await getAuditPreferences(db, actor, site.id)
  if (!settings) throw new Fault('forbidden')
  return settings
}
const named = (name: string) => {
  const wanted = name.normalize().toLowerCase()
  return (profile: AuditProfile) => profile.name.normalize().toLowerCase() === wanted
}
const profiles = capability({
  id: 'audit.profiles',
  ...read,
  title: { de: 'Crawl-Profile', en: 'Crawl profiles' },
  text: {
    de: 'Gespeicherte Vorlagen für Crawls, höchstens fünf.',
    en: 'Saved templates for crawls, five at most.',
  },
  input: NoInput,
  output: Profiles,
  rest: { method: 'GET', path: '/audit-profiles' },
  untrusted: profileText.map((name) => 'items.' + name),
  example: {},
  run: async (call) => ({
    data: { items: (await preferences(call)).profiles.map(profileOf) },
  }),
})
// Undefined keeps the saved value. A profile leaves out what is switched off.
function changed(saved: AuditProfile, change: Omit<z.infer<typeof ProfileChange>, 'profileId'>) {
  const old = profileOf(saved)
  const { name = old.name, pageLimit = old.pageLimit, maxDepth = old.maxDepth } = change
  const { include = old.include, exclude = old.exclude } = change
  const { sitemap = old.sitemap, render = old.render } = change
  const scope = {
    ...(maxDepth && { maxDepth }),
    ...(include.length && { include }),
    ...(exclude.length && { exclude }),
  }
  const profile = AuditProfile.safeParse({
    ...{ name, pageLimit },
    ...(Object.keys(scope).length && { scope }),
    ...(sitemap && { sitemap }),
    ...(render && { render }),
  })
  if (!profile.success) throw wrong(String(profile.error.issues[0]?.path.at(-1) ?? ''), 'invalid_value')
  return profile.data
}
const mostProfiles = 5
const addProfile = capability({
  id: 'audit.profile_add',
  ...write,
  additive: true,
  title: { de: 'Crawl-Profil anlegen', en: 'Add a crawl profile' },
  text: {
    de: 'Speichert eine Vorlage für Crawls unter einem Namen. Ohne Umfang gilt die Einstellung der Website.',
    en: 'Saves a template for crawls under a name. The setting of the website counts without a size.',
  },
  input: ProfileInput,
  output: Profile,
  rest: { method: 'POST', path: '/audit-profiles' },
  untrusted: profileText,
  example: { name: 'Nur Ratgeber', pageLimit: 200, include: ['/ratgeber'] },
  async run({ db, actor, site }, input) {
    const { pageLimit } = await crawlSettings(db, actor, site.id)
    const profile = changed({ name: input.name, pageLimit }, input)
    await changeAuditPreferences(db, actor, site.id, (saved) => {
      if (saved.profiles.some(named(profile.name))) throw new Fault('conflict')
      if (saved.profiles.length >= mostProfiles) throw new Fault('limit_reached')
      return { ...saved, profiles: [...saved.profiles, profile] }
    })
    return { data: profileOf(profile) }
  },
})
const editProfile = capability({
  id: 'audit.profile_change',
  ...write,
  idempotent: true,
  title: { de: 'Crawl-Profil ändern', en: 'Change a crawl profile' },
  text: {
    de: 'Ändert nur genannte Werte. Der Name ist die Kennung. Nutze nach dem Umbenennen den neuen Namen.',
    en: 'Changes only the named values. The name is the ID. After renaming, use the new name.',
  },
  input: ProfileChange,
  output: Profile,
  rest: { method: 'PATCH', path: '/audit-profiles/{profileId}' },
  untrusted: profileText,
  example: { profileId: sample.profile, pageLimit: 300 },
  async run({ db, actor, site }, { profileId, ...change }) {
    let result: AuditProfile | undefined
    await changeAuditPreferences(db, actor, site.id, (saved) => {
      const index = saved.profiles.findIndex(named(profileId))
      const current = saved.profiles[index]
      if (!current) throw new Fault('not_found')
      const profile = changed(current, change)
      result = profile
      const others = saved.profiles.filter((_, at) => at !== index)
      if (others.some(named(profile.name))) throw new Fault('conflict')
      return { ...saved, profiles: saved.profiles.with(index, profile) }
    })
    if (!result) throw new Error('A profile was not changed')
    return { data: profileOf(result) }
  },
})
const dropProfile = capability({
  id: 'audit.profile_delete',
  right: 'delete',
  title: { de: 'Crawl-Profil löschen', en: 'Delete a crawl profile' },
  text: {
    de: 'Entfernt die Vorlage endgültig. Audits bleiben.',
    en: 'Removes the template for good. Audits stay.',
  },
  input: ProfileOnly,
  output: ProfileRemoved,
  rest: { method: 'DELETE', path: '/audit-profiles/{profileId}' },
  example: { profileId: sample.profile },
  async run({ db, actor, site }, { profileId }) {
    await changeAuditPreferences(db, actor, site.id, (saved) => {
      const profiles = saved.profiles.filter((profile) => !named(profileId)(profile))
      if (profiles.length === saved.profiles.length) throw new Fault('not_found')
      return { ...saved, profiles }
    })
    return { data: { id: profileId } }
  },
})
const alerts = capability({
  id: 'audit.alerts',
  ...read,
  title: { de: 'Audit-Hinweise', en: 'Audit alerts' },
  text: {
    de: 'Wann und an wen Hinweise zu Audits gehen.',
    en: 'When and to whom notices about audits go.',
  },
  input: NoInput,
  output: Alerts,
  rest: { method: 'GET', path: '/audit-alerts' },
  example: {},
  run: async (call) => ({ data: (await preferences(call)).alerts }),
})
const saveAlerts = capability({
  id: 'audit.alerts_save',
  ...write,
  idempotent: true,
  title: { de: 'Audit-Hinweise ändern', en: 'Change audit alerts' },
  text: {
    de: 'Auslöser, Schwelle und Empfängergruppe. Nur genannte Werte ändern sich.',
    en: 'Triggers, threshold and group of recipients. Only named values change.',
  },
  input: AlertsInput,
  output: Alerts,
  rest: { method: 'PATCH', path: '/audit-alerts' },
  example: { threshold: 10 },
  async run({ db, actor, site }, change) {
    const { alerts } = await changeAuditPreferences(db, actor, site.id, (saved) => {
      const alerts = AuditAlertRule.safeParse({ ...saved.alerts, ...change })
      if (!alerts.success) throw wrong('triggers', 'invalid_value')
      return { ...saved, alerts: alerts.data }
    })
    return { data: alerts }
  },
})

// Exceptions
const exceptionOf = ({ exceptionId, ...entry }: AuditException): z.infer<typeof Exception> => ({
  id: exceptionId,
  rule: entry.rule,
  scope: entry.scope,
  path: entry.path,
  reason: entry.reason,
  expiresAt: time(entry.expiresAt),
  active: isActive(entry, Date.now()),
  createdBy: nameOf(entry.createdBy),
  createdAt: new Date(entry.createdAt).toISOString(),
})
async function oneException({ db, actor, site }: Call, id: string | undefined) {
  const { exceptions } = await auditExceptions(db, actor, site.id)
  const entry = exceptions.find(({ exceptionId }) => exceptionId === id)
  if (!entry) throw new Fault('not_found')
  return { data: exceptionOf(entry), link: paths.auditRun(null, 'findings', entry.rule) }
}
// Until the end of the named day.
const endOf = (day: string) => {
  const end = Date.parse(day + 'T23:59:59.999Z')
  if (end <= Date.now()) throw wrong('until', 'in_the_past')
  return end
}
const exceptionText = ['path', 'reason', 'createdBy']
export const exceptionsView = capability({
  id: 'audit.exceptions',
  own: ['strategist', 'watcher', 'technical_maker'],
  ...read,
  paged: true,
  title: { de: 'Ausnahmen auflisten', en: 'List exceptions' },
  text: {
    de: 'Bewusst angenommene Befunde mit Grund und Ablauf. Sie zählen weiter im Score.',
    en: 'Findings accepted on purpose, with reason and end. They still count in the score.',
  },
  input: ExceptionsInput,
  output: Exceptions,
  rest: { method: 'GET', path: '/audit-exceptions' },
  untrusted: exceptionText.map((name) => 'items.' + name),
  example: { active: true },
  async run({ db, actor, site, page }, { rule, active }) {
    const { exceptions } = await auditExceptions(db, actor, site.id, {
      ...(rule !== undefined && { rule: ruleOf(rule) }),
      active,
    })
    const { items, ...rest } = slice(page, exceptions.map(exceptionOf))
    return { data: { items }, ...rest, source: 'entered', link: paths.auditRun(null, 'findings') }
  },
})
const exception = capability({
  id: 'audit.exception',
  own: ['strategist', 'watcher', 'technical_maker'],
  ...read,
  title: { de: 'Eine Ausnahme lesen', en: 'Read one exception' },
  text: { de: 'Eine Ausnahme mit Grund und Urheber.', en: 'One exception with reason and author.' },
  input: ExceptionOnly,
  output: Exception,
  rest: { method: 'GET', path: '/audit-exceptions/{exceptionId}' },
  untrusted: exceptionText,
  example: { exceptionId: sample.exception },
  run: (call, { exceptionId }) => oneException(call, exceptionId),
})
const addException = capability({
  id: 'audit.exception_add',
  ...write,
  title: { de: 'Befund annehmen', en: 'Accept a finding' },
  text: {
    de: 'Nimmt eine Regel für die Website, einen Ordner oder eine Seite an. Dieselbe Stelle noch einmal ersetzt Grund und Ablauf.',
    en: 'Accepts a rule for the website, a folder or a page. The same place again replaces reason and end.',
  },
  input: ExceptionInput,
  output: Exception,
  rest: { method: 'POST', path: '/audit-exceptions' },
  untrusted: exceptionText,
  example: { rule: 'title_short', scope: 'site', reason: 'Kurze Titel sind gewollt.' },
  async run(call, { rule, scope, path, reason, until }) {
    const place = path === undefined ? undefined : placeOf(path, call.site.domain)
    if (path !== undefined && (!place || place.host)) throw wrong('path', 'other_website')
    const entry = SaveException.safeParse({
      ...{ rule: ruleOf(rule), scope, reason, path: place?.paths[0] },
      ...(until && { expiresAt: endOf(until) }),
    })
    if (!entry.success) throw wrong('path', 'does_not_match_scope')
    const { ids } = await saveAuditExceptions(call.db, call.actor, call.site.id, {
      exceptions: [entry.data],
    })
    return oneException(call, ids[0])
  },
})
const editException = capability({
  id: 'audit.exception_change',
  ...write,
  idempotent: true,
  title: { de: 'Ausnahme ändern', en: 'Change an exception' },
  text: { de: 'Ändert Grund oder letzten Tag.', en: 'Changes the reason or the last day.' },
  input: ExceptionChange,
  output: Exception,
  rest: { method: 'PATCH', path: '/audit-exceptions/{exceptionId}' },
  untrusted: exceptionText,
  example: { exceptionId: sample.exception, until: null },
  async run(call, { exceptionId, reason, until }) {
    if (reason === undefined && until === undefined) throw wrong('reason', 'reason_or_until')
    await changeAuditException(call.db, call.actor, call.site.id, ExceptionId.parse(exceptionId), {
      reason,
      ...(until !== undefined && { expiresAt: until ? endOf(until) : null }),
    })
    return oneException(call, exceptionId)
  },
})
const kind = 'audit.exception'
const dropException = capability({
  id: 'audit.exception_delete',
  right: 'delete',
  title: { de: 'Ausnahme löschen', en: 'Delete an exception' },
  text: { de: 'Legt sie in den Papierkorb.', en: 'Moves it to the trash.' },
  input: ExceptionOnly,
  output: Deleted,
  rest: { method: 'DELETE', path: '/audit-exceptions/{exceptionId}' },
  untrusted: ['label'],
  example: { exceptionId: sample.exception },
  run: async (call, { exceptionId }) => ({ data: await toTrash(call, kind, exceptionId) }),
})
const restoreException = capability({
  id: 'audit.exception_restore',
  ...write,
  additive: true,
  title: { de: 'Ausnahme zurückholen', en: 'Restore an exception' },
  text: { de: 'Holt sie aus dem Papierkorb.', en: 'Takes it out of the trash.' },
  input: ExceptionOnly,
  output: Restored,
  rest: { method: 'POST', path: '/audit-exceptions/{exceptionId}/restore' },
  untrusted: ['label'],
  example: { exceptionId: sample.exception },
  run: async (call, { exceptionId }) => ({ data: await fromTrash(call, kind, exceptionId) }),
})
const lab = capability({
  id: 'audit.lab',
  right: 'read',
  title: { de: 'Seitenzahl für den Geschwindigkeitstest', en: 'Page count for the speed test' },
  text: { de: 'Wie viele Seiten werden gemessen?', en: 'Number of pages measured in a crawl.' },
  input: NoInput,
  output: PerformanceSettingsInput,
  rest: { method: 'GET', path: '/audit-settings/performance' },
  example: {},
  async run({ db, actor, site }) {
    const { labPages } = await auditPerformance.getPerformanceSettings(db, actor, site.id)
    return { data: { labPages } }
  },
})
const setLab = capability({
  id: 'audit.lab_save',
  right: 'write',
  title: { de: 'Seitenzahl für den Geschwindigkeitstest ändern', en: 'Set the speed test page count' },
  text: {
    de: 'Lege die Seitenzahl für künftige Prüfungen fest.',
    en: 'Set the page count for future crawls.',
  },
  input: PerformanceSettingsInput,
  output: PerformanceSettingsInput,
  rest: { method: 'PUT', path: '/audit-settings/performance' },
  example: { labPages: 10 },
  async run({ db, actor, site }, input) {
    const { labPages } = await auditPerformance.setPerformanceSettings(db, actor, site.id, input)
    return { data: { labPages } }
  },
})

export const auditSettingsTool = tool(
  {
    name: 'audit_settings_save',
    title: { de: 'Site Audit einstellen', en: 'Set up the Site Audit' },
    text: {
      de: 'Ändert, womit neue Audits beginnen, Crawl-Profile, Hinweise und angenommene Befunde. Nichts davon startet einen Crawl oder kostet etwas. Regelmäßige Audits richtet schedules_save ein.',
      en: 'Changes what new audits start with, crawl profiles, alerts and accepted findings. None of it starts a crawl or costs anything. schedules_save sets up regular audits.',
    },
  },
  {
    action: {
      settings: saveSettings,
      lab: setLab,
      profile: addProfile,
      profile_change: editProfile,
      alerts: saveAlerts,
      exception: addException,
      exception_change: editException,
    },
  },
)
export const settingsViews = { settings, profiles, alerts, lab }

const file = capability({
  id: 'audit.export',
  ...read,
  title: { de: 'Audit als Datei', en: 'Audit as a file' },
  text: {
    de: 'Befunde, Seiten oder Links als CSV, Excel oder JSON. Den Bericht zu den Befunden erhältst du auch als Markdown.',
    en: 'Findings, pages or links as CSV, Excel or JSON. Use markdown for the findings report.',
  },
  input: ExportInput,
  output: FileReady,
  rest: { method: 'GET', path: '/audits/{auditId}/export' },
  example: { auditId: sample.audit, type: 'pages' },
  async run(call, { auditId, type = 'findings', format, rule }) {
    if (rule !== undefined && type !== 'findings') throw wrong('rule', 'only_for_findings')
    return {
      data: await asFile(call, 'audit.' + type, format, {
        audit: AuditRef.parse(auditId),
        ...(rule !== undefined && { rule: ruleOf(rule) }),
      }),
    }
  },
})
export const crawlRest = [
  ...[upload, cancel, exception, file],
  ...[dropProfile, dropException, restoreException],
]
