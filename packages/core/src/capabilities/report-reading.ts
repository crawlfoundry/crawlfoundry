import { createHash } from 'node:crypto'
import { instant } from '@crawlfoundry/contracts/agent/common'
import { FileReady } from '@crawlfoundry/contracts/agent/items'
import {
  Brand,
  Deliveries,
  FileInput,
  Links,
  Nothing,
  Options,
  OptionsInput,
  Preview,
  PreviewInput,
  Recipients,
  RecipientsInput,
  Release,
  ReportContent,
  ReportInput,
  ReportOnly,
  Reports,
  ReportsInput,
  sample,
  TeamReports,
  TemplateDetail,
  TemplateOnly,
  Templates,
  TemplatesInput,
} from '@crawlfoundry/contracts/agent/reports'
import { OrganizationId } from '@crawlfoundry/contracts/access'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  effectiveBrand,
  type BrandState,
  type PublicLinkInfo,
  type ReportDirectoryQuery,
  type ReportEntry,
  type ReportRecipients,
  type ReportTemplate,
} from '@crawlfoundry/contracts/shared-reports'
import { Fault, reportDelivery, reportLinks, reports, reportTemplates, sharedReports } from '../index.ts'
import { wrong } from './execute.ts'
import { asFile } from './items.ts'
import { ordered, slice } from './paging.ts'
import { capability, isConnection, type Call, type Reach } from './registry.ts'
import {
  around,
  open,
  page as link,
  requestOf,
  sectionsOf,
  spanOf,
  stepsOf,
  emptyChapters,
  gapsOf,
  withheldSections,
} from './report-shapes.ts'

export const team = ({ connection }: Pick<Call<Reach>, 'connection'>) =>
  OrganizationId.parse(connection.organizationId)

const rowOf = ({
  id,
  title,
  draft,
  period,
  theme,
  language,
  version,
  updatedAt,
  schedule,
}: ReportEntry) => ({
  ...{ id, title, period, theme, language, version },
  state: draft ? ('draft' as const) : ('finished' as const),
  updatedAt: instant(updatedAt),
  schedule: schedule && {
    ...schedule,
    nextAt: schedule.nextAt === null ? null : instant(schedule.nextAt),
  },
})
type Filter = {
  state?: 'draft' | 'finished' | undefined
  search?: string | undefined
  theme?: ReportEntry['theme'] | undefined
  scheduled?: boolean | undefined
  from?: string | undefined
  to?: string | undefined
}
function directory<R extends Reach>(
  call: Call<R>,
  { state, search: text, ...filter }: Filter,
  site?: ReportDirectoryQuery['site'],
) {
  const { after, limit } = call.page
  ordered(filter.from, filter.to)
  if (after !== null && !/^\d{1,15}\.[0-9a-f-]{36}$/.test(after)) throw wrong('cursor', 'invalid_value')
  return reportTemplates.directory(call.db, call.actor, team(call), {
    ...filter,
    text,
    limit,
    ...(site && { site }),
    ...(state && { draft: state === 'draft' }),
    ...(after !== null && { cursor: after }),
  })
}

export const list = capability({
  id: 'reports.list',
  right: 'read',
  paged: true,
  title: { de: 'Berichte auflisten', en: 'List reports' },
  text: {
    de: 'Listet die Berichte der Website, die neuesten zuerst, mit Zeitplan, letztem Versand und erstem Öffnen.',
    en: 'the reports of the website, last changed first, with schedule, last mail and first opening.',
  },
  input: ReportsInput,
  output: Reports,
  untrusted: ['items.title'],
  rest: { method: 'GET', path: '/reports' },
  example: { state: 'finished' },
  run: async (call, filter) => {
    const { items, nextCursor } = await directory(call, filter, call.site.id)
    const activity = new Map<
      string,
      Awaited<ReturnType<typeof reportDelivery.activity>>['items'][number]
    >()
    for (let i = 0; call.actor.kind !== 'chat' && i < items.length; i += 25) {
      const ids = items.slice(i, i + 25).map(({ id }) => id)
      const part = await reportDelivery.activity(call.db, call.actor, call.site.id, { ids })
      for (const entry of part.items) activity.set(entry.id, entry)
    }
    return {
      data: {
        items: items.map((entry) => {
          const { sentAt, firstViewedAt, links = 0, recipients = [] } = activity.get(entry.id) ?? {}
          return {
            ...rowOf(entry),
            sentAt: sentAt ? instant(sentAt) : null,
            recipients: recipients.length,
            openedAt: firstViewedAt ? instant(firstViewedAt) : null,
            openLinks: links,
          }
        }),
      },
      source: 'entered',
      asOf: items[0]?.updatedAt ?? null,
      next: nextCursor,
      link,
    }
  },
})
export const teamList = capability({
  id: 'reports.team_list',
  right: 'read',
  reach: 'organization',
  paged: true,
  title: { de: 'Berichte aller Websites', en: 'Reports of all websites' },
  text: {
    de: 'Listet die Berichte aller Websites dieser Verbindung.',
    en: 'Lists the reports of all websites of this connection.',
  },
  input: ReportsInput,
  output: TeamReports,
  untrusted: ['items.title'],
  rest: { method: 'GET', path: '/reports' },
  example: {},
  run: async (call, filter) => {
    const { items, nextCursor } = await directory(call, filter)
    return {
      data: {
        items: items.map((entry) => ({
          ...rowOf(entry),
          siteId: entry.workspaceId,
          domain: entry.domain,
        })),
      },
      source: 'entered',
      asOf: items[0]?.updatedAt ?? null,
      next: nextCursor,
    }
  },
})

// Search queries, page titles and words of others stand in every part of a report.
const words = ['title', 'sections']
export const content = capability({
  id: 'reports.content',
  right: 'read',
  title: { de: 'Bericht lesen', en: 'Read a report' },
  text: {
    de: 'Liest einen Bericht mit Texten und Kennzahlen je Abschnitt. rows liefert Tabellenzeilen, only einzelne Kapitel.',
    en: 'the report with the words and figures of each section. rows adds lines of the tables, only limits the chapters.',
  },
  input: ReportInput,
  output: ReportContent,
  untrusted: [...words, 'intro', 'agency'],
  rest: { method: 'GET', path: '/reports/{reportId}' },
  example: { reportId: sample.report, rows: 5 },
  run: async (call, { reportId, ...view }) => {
    const { body, link: path, ...report } = await open(call, reportId)
    const sections = sectionsOf(body.sections, view)
    return {
      data: {
        id: report.id,
        title: report.title,
        state: body.draft ? ('draft' as const) : ('finished' as const),
        version: report.version,
        theme: body.theme ?? 'seo',
        depth: body.depth ?? 'full',
        layout: body.layout ?? 'letter',
        language: body.language ?? 'de',
        intro: body.intro,
        agency: body.brand?.agency ?? null,
        logo: Boolean(body.brand?.logoLight),
        primary: body.brand?.primary ?? null,
        accent: body.brand?.accent ?? null,
        font: body.brand?.font ?? null,
        updatedAt: instant(report.updatedAt),
        sections,
      },
      period: { period: body.period },
      asOf: report.updatedAt,
      source: 'mixed',
      missing: withheldSections(sections),
      link: path,
    }
  },
})

export const linkState = ({ revokedAt, expiresAt }: PublicLinkInfo) =>
  revokedAt !== null
    ? ('revoked' as const)
    : expiresAt !== null && expiresAt <= Date.now()
      ? ('expired' as const)
      : ('open' as const)
const when = (time: number | null) => (time === null ? null : instant(time))
export const links = capability({
  id: 'reports.links',
  right: 'read',
  title: { de: 'Links eines Berichts', en: 'Links of a report' },
  text: {
    de: 'Zeigt die Links eines Berichts mit Ablauf und Aufrufen, nie die Adressen.',
    en: 'its public links with expiry and views, never their addresses.',
  },
  input: ReportOnly,
  output: Links,
  rest: { method: 'GET', path: '/reports/{reportId}/links' },
  example: { reportId: sample.report },
  run: async (call, { reportId }) => {
    const { items } = await reportLinks.listLinks(
      call.db,
      call.actor,
      call.site.id,
      DocumentId.parse(reportId),
    )
    return {
      data: {
        items: items.map((entry) => ({
          id: entry.id,
          state: linkState(entry),
          createdAt: instant(entry.createdAt),
          expiresAt: when(entry.expiresAt),
          views: entry.views,
          firstViewedAt: when(entry.firstViewedAt),
          lastViewedAt: when(entry.lastViewedAt),
          password: entry.password,
        })),
      },
      link,
    }
  },
})
export const deliveries = capability({
  id: 'reports.deliveries',
  right: 'read',
  title: { de: 'Versand eines Berichts', en: 'Mails of a report' },
  text: {
    de: 'Zeigt gesendete und geplante Mails je Empfänger und wer neue Ausgaben bekommt.',
    en: 'its sent and planned mails for each recipient, and who gets new editions.',
  },
  input: ReportOnly,
  output: Deliveries,
  untrusted: ['items.note', 'editions.note'],
  rest: { method: 'GET', path: '/reports/{reportId}/deliveries' },
  example: { reportId: sample.report },
  run: async ({ db, actor, site }, { reportId }) => {
    const id = DocumentId.parse(reportId)
    const { way, items } = await reportDelivery.deliveries(db, actor, site.id, id)
    const { recipients, note, waiting, pdf } = await reportDelivery.plan(db, actor, site.id, id)
    return {
      data: {
        way,
        items: items.map((entry) => ({ ...entry, at: instant(entry.at) })),
        editions: { recipients, note, waiting, pdf },
      },
      asOf: items[0]?.at ?? null,
      link,
    }
  },
})
export const release = capability({
  id: 'reports.release',
  right: 'read',
  title: { de: 'Kundenzugang eines Berichts', en: 'Client access to a report' },
  text: {
    de: 'Zeigt, ob der Kunde den Bericht in seinem Zugang sieht. Freigeben kann ihn nur ein Mensch unter link.',
    en: 'whether the client sees it in their own account. Only a person can release it, at link.',
  },
  input: ReportOnly,
  output: Release,
  rest: { method: 'GET', path: '/reports/{reportId}/release' },
  example: { reportId: sample.report },
  run: async (call, { reportId }) => {
    const { link: path, id } = await open(call, reportId)
    return {
      data: releaseOf(await sharedReports.state(call.db, call.actor, call.site.id, id)),
      link: path,
    }
  },
})
type Released = Awaited<ReturnType<typeof sharedReports.state>>
export const releaseOf = ({ releasedAt, recipients, eligible }: Released) => ({
  released: releasedAt !== null,
  releasedAt: when(releasedAt),
  accounts: recipients,
  possible: eligible,
})

export const templateRow = ({ id, name, version, updatedAt, mine, settings }: ReportTemplate) => ({
  ...{ id, name, version, mine },
  updatedAt: instant(updatedAt),
  ...settings,
})
export const templateDetail = (template: ReportTemplate) => ({
  ...templateRow(template),
  ...(template.intro !== undefined && { intro: template.intro }),
  ...(template.texts && { texts: template.texts }),
})
async function templateList<R extends Reach>(
  call: Call<R>,
  { search }: { search?: string | undefined },
) {
  const { items } = await reportTemplates.templates(call.db, call.actor, team(call))
  const wanted = search?.toLowerCase()
  const { items: rows, ...rest } = slice(
    call.page,
    items.filter(({ name }) => !wanted || name.toLowerCase().includes(wanted)),
  )
  return { ...rest, data: { items: rows.map(templateRow) }, source: 'entered' as const }
}
export async function findTemplate<R extends Reach>(call: Call<R>, id: string) {
  const { items } = await reportTemplates.templates(
    call.db,
    isConnection(call.actor) ? { ...call.actor, right: 'read' } : call.actor,
    team(call),
  )
  const template = items.find((entry) => entry.id === id.toLowerCase())
  if (!template) throw new Fault('not_found')
  return template
}
const listText = {
  title: { de: 'Berichtsvorlagen auflisten', en: 'List report templates' },
  text: {
    de: 'Listet die Berichtsvorlagen der Organisation.',
    en: 'the templates of the organization, for templateId.',
  },
  input: TemplatesInput,
  output: Templates,
  untrusted: ['items.name'],
  example: {},
}
export const templates = capability({
  ...listText,
  id: 'reports.templates',
  right: 'read',
  paged: true,
  rest: { method: 'GET', path: '/report-templates' },
  run: async (call, filter) => ({ ...(await templateList(call, filter)), link }),
})
export const teamTemplates = capability({
  ...listText,
  id: 'reports.team_templates',
  right: 'read',
  reach: 'organization',
  paged: true,
  rest: { method: 'GET', path: '/report-templates' },
  run: templateList,
})
const readText = {
  title: { de: 'Berichtsvorlage lesen', en: 'Read a report template' },
  text: {
    de: 'Liest eine Vorlage mit Kapiteln, Aussehen und festen Texten.',
    en: 'one template with its chapters, look and words. Takes templateId.',
  },
  input: TemplateOnly,
  output: TemplateDetail,
  untrusted: ['name', 'intro', 'texts'],
  rest: { method: 'GET' as const, path: '/report-templates/{templateId}' },
  example: { templateId: sample.template },
}
export const template = capability({
  ...readText,
  id: 'reports.template',
  right: 'read',
  run: async (call, { templateId }) => ({
    data: templateDetail(await findTemplate(call, templateId)),
    link,
  }),
})
export const teamTemplate = capability({
  ...readText,
  id: 'reports.team_template',
  right: 'read',
  reach: 'organization',
  run: async (call, { templateId }) => ({ data: templateDetail(await findTemplate(call, templateId)) }),
})

// An address has no ID of its own. This one stays the same and shows nothing in an address line.
export const recipientKey = (address: string) =>
  createHash('sha256').update(address.toLowerCase()).digest('hex').slice(0, 20)
export const recipientRow = (entry: ReportRecipients['items'][number]) => ({
  id: recipientKey(entry.address),
  address: entry.address,
  state: entry.state,
  addedAt: instant(entry.at),
  connection: entry.connection,
  lastSentAt: when(entry.lastSentAt),
  ...(entry.connect && { connect: entry.connect }),
})
export const recipients = capability({
  id: 'reports.recipients',
  right: 'read',
  paged: true,
  title: { de: 'Empfänger auflisten', en: 'List recipients' },
  text: {
    de: 'Listet die Adressen, die Berichte dieser Website bekommen dürfen oder auf einen Menschen warten.',
    en: 'the addresses that may get reports of this website or wait for a person.',
  },
  input: RecipientsInput,
  output: Recipients,
  // A program names itself when it connects.
  untrusted: ['items.connection'],
  rest: { method: 'GET', path: '/report-recipients' },
  example: {},
  run: async ({ db, actor, site, page }, { search }) => {
    const { way, items } = await reportDelivery.recipients(db, actor, site.id)
    const wanted = search?.toLowerCase()
    const { items: rows, ...rest } = slice(
      page,
      items.filter(({ address }) => !wanted || address.toLowerCase().includes(wanted)),
    )
    return { ...rest, data: { way, items: rows.map(recipientRow) }, source: 'entered', link }
  },
})

export function brandOf(state: BrandState) {
  const record = effectiveBrand(state)
  if (!record) return { from: null, brand: null }
  const { logoLight, logoDark, ...look } = record.brand
  return {
    from: state.site ? ('website' as const) : ('organization' as const),
    brand: {
      ...look,
      logo: logoLight !== null,
      logoForDark: logoDark !== null,
      senderName: record.senderName,
      replyTo: record.replyTo,
    },
  }
}
export const brand = capability({
  id: 'reports.brand',
  right: 'read',
  title: { de: 'Branding lesen', en: 'Read the branding' },
  text: {
    de: 'Zeigt Agentur, Farben, Schrift, Absender und ob ein Logo vorhanden ist.',
    en: 'agency, colors, font, sender and whether there is a logo.',
  },
  input: Nothing,
  output: Brand,
  untrusted: ['brand'],
  rest: { method: 'GET', path: '/report-brand' },
  example: {},
  run: async ({ db, actor, site }) => {
    const state = await reportDelivery.brand(db, actor, site.id)
    const asOf = effectiveBrand(state)?.updatedAt ?? null
    return { data: brandOf(state), source: 'entered', asOf, link }
  },
})
export const options = capability({
  id: 'reports.options',
  right: 'read',
  title: { de: 'Möglichkeiten für einen Bericht', en: 'What a report can show' },
  text: {
    de: 'Zeigt, welche Kapitel im Zeitraum Daten haben, was den leeren fehlt, dazu Vorlagen, Branding und übliche Empfänger.',
    en: 'which chapters have data in the period, what brings the empty ones, templates, branding and the usual recipients.',
  },
  input: OptionsInput,
  output: Options,
  untrusted: ['templates.name', 'brand.agency'],
  rest: { method: 'GET', path: '/reports/options' },
  example: { period: '1m' },
  run: async (call, value) => {
    const { db, actor, site } = call
    const period = spanOf(call, value)
    const { sources, defaults, withheld } = await reports.options(db, actor, site.id, { period })
    const { items } = await reportTemplates.templates(db, actor, team(call))
    const { theme, depth, layout, language, compare } = defaults
    return {
      data: {
        sources: sources.map(({ source, measured, chapters, missing }) => ({
          ...{ source, measured, chapters },
          empty: missing.map(({ chapter }) => chapter),
        })),
        steps: sources.flatMap(({ next }) => next ?? []),
        usual: { theme, depth, layout, language, compare },
        templates: items.slice(0, 50).map(({ id, name }) => ({ id, name })),
        ...(await around(call)),
      },
      period: { period },
      source: 'mixed',
      missing: emptyChapters(
        withheld,
        sources.flatMap((entry) => entry.missing),
      ),
      link,
    }
  },
})
export const preview = capability({
  id: 'reports.preview',
  right: 'read',
  title: { de: 'Bericht vorab ansehen', en: 'Preview a report' },
  text: {
    de: 'Stellt einen Bericht mit deiner Auswahl und deinen Texten zusammen, ohne ihn zu speichern.',
    en: 'the report as reports_save would create it, with your choices and words. Saves nothing.',
  },
  input: PreviewInput,
  output: Preview,
  untrusted: [...words, 'brand.agency'],
  rest: { method: 'POST', path: '/reports/preview' },
  example: { period: '1m', chapters: ['summary', 'rankShare'], rows: 5 },
  run: async (call, { only, rows = 3, charts, ...value }) => {
    const request = requestOf(call, value)
    const { title, body, compare, missing, withheld, gaps } = await reports.preview(
      call.db,
      call.actor,
      call.site.id,
      request,
    )
    return {
      data: {
        title,
        sections: sectionsOf(body?.sections ?? [], { only, rows, charts }),
        steps: stepsOf(missing, body?.sections),
        ...(await around(call)),
      },
      period: { period: request.period, compare },
      source: 'mixed',
      missing: emptyChapters(withheld, missing, gapsOf(gaps)),
      link,
    }
  },
})

export const file = capability({
  id: 'reports.export',
  right: 'read',
  title: { de: 'Bericht als Datei', en: 'Report as a file' },
  text: {
    de: 'Schreibt einen fertigen Bericht als PDF, Webseite oder Tabelle und nennt den Link. Gekaufte Daten, die die Anwendung nicht verlassen dürfen, fehlen darin.',
    en: 'Writes a finished report as PDF, web page or table and names its link. Purchased data that may not leave the application is left out.',
  },
  input: FileInput,
  output: FileReady,
  rest: { method: 'GET', path: '/reports/{reportId}/export' },
  example: { reportId: sample.report, format: 'html' },
  run: async (call, { reportId, format = 'pdf' }) => {
    const { id, body, link: path } = await open(call, reportId)
    if (body.draft) throw wrong('reportId', 'still_a_draft')
    return {
      data: await asFile(call, 'reports.report', format, { id }),
      period: { period: body.period },
      missing: withheldSections(sectionsOf(body.sections, {})),
      link: path,
    }
  },
})
