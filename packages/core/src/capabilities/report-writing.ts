import { randomUUID } from 'node:crypto'
import { Deleted, Restored } from '@crawlfoundry/contracts/agent/items'
import { instant } from '@crawlfoundry/contracts/agent/common'
import {
  Brand,
  BrandInput,
  ChangedReport,
  CopyInput,
  CreateInput,
  CreateTemplateInput,
  Nothing,
  ReportOnly,
  sample,
  SavedReport,
  SuggestInput,
  Suggestion,
  TemplateDetail,
  TemplateOnly,
  UpdateInput,
  UpdateTemplateInput,
} from '@crawlfoundry/contracts/agent/reports'
import {
  contrastOnWhite,
  DocumentId,
  ReportBrand,
  textContrast,
  type ReportChapter,
} from '@crawlfoundry/contracts/documents'
import {
  defaultReportSettings,
  effectiveBrand,
  neutralBrand,
  ReportSettings,
  TemplateId,
  UpdateReport,
  type BrandState,
  type ReportText,
} from '@crawlfoundry/contracts/shared-reports'
import {
  agentContext,
  Fault,
  reportBrand,
  reportDelivery,
  reports,
  reportTemplates,
  trashService,
} from '../index.ts'
import type { z } from 'zod'
import { wrong } from './execute.ts'
import { fromTrash, toTrash } from './items.ts'
import { capability, type Call, type Reach } from './registry.ts'
import { brandOf, findTemplate, team, templateDetail } from './report-reading.ts'
import {
  by,
  chosen,
  named,
  open,
  outlineOf,
  page as link,
  requestOf,
  stepsOf,
  valid,
  emptyChapters,
  gapsOf,
} from './report-shapes.ts'

// What a change answers: the report with the places of its sections, not its figures.
async function saved(call: Call, id: string, texts: readonly ReportText[] = []) {
  const { body, link: path, title, version, updatedAt } = await open(call, id)
  const sections = outlineOf(body.sections)
  return {
    data: {
      ...{ id, title, version, sections },
      state: body.draft ? ('draft' as const) : ('finished' as const),
      unusedTexts: unused(sections, texts),
    },
    period: { period: body.period },
    asOf: updatedAt,
    link: path,
  }
}
const unused = (sections: { chapter: ReportChapter | null }[], texts: readonly ReportText[]) =>
  texts.map(({ chapter }) => chapter).filter((name) => !sections.some(({ chapter }) => chapter === name))

export const create = capability({
  id: 'reports.create',
  right: 'write',
  additive: true,
  title: { de: 'Bericht erstellen', en: 'Create a report' },
  text: {
    de: 'Erstellt einen Bericht aus gespeicherten Daten mit deiner Auswahl und deinen Texten. Kauft nichts.',
    en: 'creates a report from stored data with your choices and words. Buys nothing.',
  },
  input: CreateInput,
  output: SavedReport,
  untrusted: ['title', 'sections.heading'],
  rest: { method: 'POST', path: '/reports' },
  example: {
    period: '1m',
    chapters: ['summary', 'rankShare'],
    intro: 'Mehr Suchbegriffe stehen auf der ersten Seite.',
    draft: true,
  },
  run: async (call, { draft = false, ...value }) => {
    const id = DocumentId.parse(randomUUID())
    const { report, missing, withheld, gaps } = await reports.write(call.db, call.actor, call.site.id, {
      ...requestOf(call, value),
      id,
      draft,
    })
    if (!report) {
      const others = missing.some(({ chapter }) => chapter !== 'summary')
      if (withheld?.some(({ reason }) => reason === 'not_shared') && !others)
        throw new Fault('not_shared')
      throw wrong('chapters', 'no_data_in_this_period')
    }
    const { data, ...rest } = await saved(call, id, value.texts)
    return {
      ...rest,
      data: { ...data, steps: stepsOf(missing, data.sections) },
      missing: emptyChapters(withheld, missing, gapsOf(gaps)),
    }
  },
})

type Edit = NonNullable<UpdateReport['sections']>[number]
function sectionEdits(list: NonNullable<z.output<typeof UpdateInput>['sections']>): Edit[] {
  return list.map(({ from, heading, text, next }, i): Edit => {
    if (from !== undefined) return { from, ...named({ heading, text, next }) }
    if (heading === undefined || text === undefined)
      throw wrong(`sections.${i}`, 'heading_and_text_required')
    return { heading, text, ...(next !== undefined && { next }) }
  })
}
export const update = capability({
  id: 'reports.update',
  right: 'write',
  title: { de: 'Bericht ändern', en: 'Change a report' },
  text: {
    de: 'Ändert Texte, Reihenfolge und Layout eines Entwurfs oder schließt ihn ab. Die Zahlen bleiben, wie sie gemessen wurden.',
    en: 'changes words, order and layout of a draft or finishes it. Its figures stay as measured. Needs reportId and version.',
  },
  input: UpdateInput,
  output: ChangedReport,
  untrusted: ['title', 'sections.heading'],
  rest: { method: 'PATCH', path: '/reports/{reportId}' },
  example: {
    reportId: sample.draft,
    version: 0,
    texts: [{ chapter: 'summary', text: 'Der Oktober war der beste Monat des Jahres.' }],
  },
  run: async (call, { reportId, version, texts, sections, finish, ...rest }) => {
    if (texts && sections) throw wrong('texts', 'put_them_into_sections')
    const { id, body } = await open(call, reportId)
    if (!body.draft) throw wrong('reportId', 'finished_make_a_copy')
    // Words for a chapter go to its first section, the others stay as they are.
    const edits =
      texts &&
      body.sections.map(({ chapter }, from): Edit => {
        const first = body.sections.findIndex((section) => section.chapter === chapter) === from
        const own = first ? texts.find((entry) => entry.chapter === chapter) : undefined
        return { from, ...named({ heading: own?.heading, text: own?.text, next: own?.next }) }
      })
    const list = sections ? sectionEdits(sections) : edits
    if (list?.some((edit) => 'from' in edit && edit.from >= body.sections.length))
      throw wrong('sections', 'unknown_index')
    await reports.update(
      call.db,
      call.actor,
      call.site.id,
      valid(UpdateReport, {
        ...{ id, version, ...named(rest) },
        ...(list && { sections: list }),
        ...(finish !== undefined && { draft: !finish }),
      }),
    )
    return saved(call, id, texts)
  },
})
export const copy = capability({
  id: 'reports.copy',
  right: 'write',
  additive: true,
  title: { de: 'Bericht kopieren', en: 'Copy a report' },
  text: {
    de: 'Legt eine Kopie als Entwurf an, auch von einem fertigen Bericht.',
    en: 'copies a report as a draft, also a finished one, to change it.',
  },
  input: CopyInput,
  output: ChangedReport,
  untrusted: ['title', 'sections.heading'],
  rest: { method: 'POST', path: '/reports/{reportId}/copies' },
  example: { reportId: sample.report, title: 'Kopie zum Ändern' },
  run: async (call, { reportId, title }) => {
    const id = DocumentId.parse(randomUUID())
    await open(call, reportId)
    await reports.copy(call.db, call.actor, call.site.id, {
      ...{ id, from: DocumentId.parse(reportId) },
      ...(title !== undefined && { title }),
    })
    return saved(call, id)
  },
})
export const remove = capability({
  id: 'reports.delete',
  right: 'delete',
  title: { de: 'Bericht löschen', en: 'Delete a report' },
  text: {
    de: 'Legt einen Bericht für 30 Tage in den Papierkorb. Seine Links öffnen dann nichts mehr.',
    en: 'Moves a report to the trash for 30 days. Its links then open nothing.',
  },
  input: ReportOnly,
  output: Deleted,
  untrusted: ['label'],
  rest: { method: 'DELETE', path: '/reports/{reportId}' },
  example: { reportId: sample.spare },
  run: async (call, { reportId }) => ({ data: await toTrash(call, 'reports.report', reportId), link }),
})
export const restore = capability({
  id: 'reports.restore',
  right: 'write',
  title: { de: 'Bericht zurückholen', en: 'Restore a report' },
  text: { de: 'Holt einen Bericht aus dem Papierkorb.', en: 'Brings a report back from the trash.' },
  input: ReportOnly,
  output: Restored,
  untrusted: ['label'],
  rest: { method: 'POST', path: '/reports/{reportId}/restore' },
  example: { reportId: sample.trashed },
  run: async (call, { reportId }) => ({ data: await fromTrash(call, 'reports.report', reportId), link }),
})

// Templates belong to the organization. The paths of a website lead to the same ones, so a tool
// needs only one website for everything.
type TemplateFields = Omit<z.output<typeof CreateTemplateInput>, 'reportId'>
type Changes = { [K in keyof TemplateFields]?: TemplateFields[K] | undefined }
async function addTemplate<R extends Reach>(
  call: Call<R>,
  { name, intro, texts, ...choices }: TemplateFields,
  usual: ReportSettings,
) {
  const template = await reportTemplates.saveTemplate(call.db, call.actor, team(call), {
    ...{ id: TemplateId.parse(randomUUID()), version: null, name },
    settings: ReportSettings.parse({ ...usual, ...chosen(choices) }),
    ...named({ intro, texts }),
  })
  return templateDetail(template)
}
async function changeTemplate<R extends Reach>(
  call: Call<R>,
  {
    templateId,
    version,
    name,
    intro,
    texts,
    ...choices
  }: Changes & { templateId: string; version: number },
) {
  const { id, ...before } = await findTemplate(call, templateId)
  const template = await reportTemplates.saveTemplate(call.db, call.actor, team(call), {
    ...{ id, version, name: name ?? before.name },
    settings: ReportSettings.parse({ ...before.settings, ...chosen(choices) }),
    ...named({ intro: intro ?? before.intro, texts: texts ?? before.texts }),
  })
  return templateDetail(template)
}
export const createTemplate = capability({
  id: 'reports.create_template',
  right: 'write',
  additive: true,
  title: { de: 'Berichtsvorlage anlegen', en: 'Create a report template' },
  text: {
    de: 'Legt eine Vorlage an, auf Wunsch aus einem Bericht. Sie gilt für alle Websites der Organisation.',
    en: 'creates a template for all websites of the organization, from a report with reportId.',
  },
  input: CreateTemplateInput,
  output: TemplateDetail,
  untrusted: ['name', 'intro', 'texts'],
  rest: { method: 'POST', path: '/report-templates' },
  example: { name: 'Monatsbericht kurz', depth: 'changes', chapters: ['summary', 'search', 'movers'] },
  run: async (call, { reportId, name, ...changes }) => {
    const { db, actor, site } = call
    if (!reportId) {
      const usual = await reports.usualSettings(db, by(call, 'read'), site.id)
      return { data: await addTemplate(call, { name, ...changes }, usual), link }
    }
    const { id } = await open(call, reportId)
    const template = await reportTemplates.templateFromReport(db, actor, site.id, {
      ...{ id: TemplateId.parse(randomUUID()), name, report: id },
    })
    if (!Object.values(changes).some((entry) => entry !== undefined))
      return { data: templateDetail(template), link }
    const { id: templateId, version } = template
    return { data: await changeTemplate(call, { ...changes, templateId, version }), link }
  },
})
export const updateTemplate = capability({
  id: 'reports.update_template',
  right: 'write',
  title: { de: 'Berichtsvorlage ändern', en: 'Change a report template' },
  text: {
    de: 'Ändert die genannten Felder einer Vorlage, die diese Verbindung angelegt hat (mine). Fertige Berichte bleiben, wie sie sind.',
    en: 'changes the fields you name of a template this connection created (mine). Needs templateId and version. Existing reports stay as they are.',
  },
  input: UpdateTemplateInput,
  output: TemplateDetail,
  untrusted: ['name', 'intro', 'texts'],
  rest: { method: 'PATCH', path: '/report-templates/{templateId}' },
  example: { templateId: sample.template, version: 1, layout: 'ledger' },
  run: async (call, value) => ({ data: await changeTemplate(call, value), link }),
})
const organization = 'organization' as const
export const teamCreateTemplate = capability({
  id: 'reports.team_create_template',
  right: 'write',
  reach: organization,
  additive: true,
  title: createTemplate.title,
  text: {
    de: 'Legt eine Vorlage für alle Websites der Organisation an.',
    en: 'Creates a template for all websites of the organization.',
  },
  input: CreateTemplateInput.omit({ reportId: true }),
  output: TemplateDetail,
  untrusted: ['name', 'intro', 'texts'],
  rest: { method: 'POST', path: '/report-templates' },
  example: { name: 'Quartalsbericht', language: 'de', theme: 'work' },
  run: async (call, value) => ({
    data: await addTemplate(call, value, defaultReportSettings(value.language ?? 'de')),
  }),
})
export const teamUpdateTemplate = capability({
  id: 'reports.team_update_template',
  right: 'write',
  reach: organization,
  title: updateTemplate.title,
  text: {
    de: 'Ändert die genannten Felder einer Vorlage, die diese Verbindung angelegt hat (mine).',
    en: 'Changes the named fields of a template this connection created (mine).',
  },
  input: UpdateTemplateInput,
  output: TemplateDetail,
  untrusted: ['name', 'intro', 'texts'],
  rest: { method: 'PATCH', path: '/report-templates/{templateId}' },
  example: { templateId: sample.otherTemplate, version: 1, name: 'Quartal' },
  run: async (call, value) => ({ data: await changeTemplate(call, value) }),
})
const kind = 'reports.template'
export const removeTemplate = capability({
  id: 'reports.team_delete_template',
  right: 'delete',
  reach: organization,
  title: { de: 'Berichtsvorlage löschen', en: 'Delete a report template' },
  text: {
    de: 'Legt eine Vorlage, die diese Verbindung angelegt hat, für 30 Tage in den Papierkorb. Berichte daraus bleiben.',
    en: 'Moves a template this connection created to the trash for 30 days. Reports made from it stay.',
  },
  input: TemplateOnly,
  output: Deleted,
  untrusted: ['label'],
  rest: { method: 'DELETE', path: '/report-templates/{templateId}' },
  example: { templateId: sample.spareTemplate },
  run: async (call, { templateId }) => {
    const trash = trashService(call.db).organization
    const [entry] = await trash.put(call.actor, team(call), { kind, items: [templateId] })
    if (!entry) throw new Fault('not_found')
    const { id: trashId, item: id, label, expiresAt } = entry
    return { data: { id, trashId, kind, label, restorableUntil: instant(expiresAt) } }
  },
})
export const restoreTemplate = capability({
  id: 'reports.team_restore_template',
  right: 'write',
  reach: organization,
  title: { de: 'Berichtsvorlage zurückholen', en: 'Restore a report template' },
  text: {
    de: 'Holt eine Vorlage aus dem Papierkorb, die diese Verbindung angelegt und selbst gelöscht hat.',
    en: 'Brings back a template this connection created and deleted itself.',
  },
  input: TemplateOnly,
  output: Restored,
  untrusted: ['label'],
  rest: { method: 'POST', path: '/report-templates/{templateId}/restore' },
  example: { templateId: sample.trashedTemplate },
  run: async (call, { templateId }) => {
    const trash = trashService(call.db).organization
    // The trash of the organization holds at most the 500 templates it may have.
    const { items } = await trash.list(call.actor, team(call), { kinds: [kind], limit: 200 })
    const entry = items.find(({ item }) => item === templateId.toLowerCase())
    if (!entry) throw new Fault('not_found')
    await trash.restore(call.actor, team(call), { ids: [entry.id] })
    return { data: { id: entry.item, kind, label: entry.label } }
  },
})

// Branding of one website. A connection never changes the default of the organization, because
// it applies to clients the connection does not reach.
async function keepBrand(
  call: Call,
  state: BrandState,
  changes: Partial<ReportBrand>,
  sender: { senderName?: string | null | undefined; replyTo?: string | null | undefined } = {},
) {
  const { db, actor, site } = call
  const before = effectiveBrand(state)
  const base =
    before?.brand ??
    neutralBrand(
      changes.agency ?? (await agentContext.connectionWebsites(db, by(call, 'read'))).organization.name,
    )
  const brand = { ...base, ...changes }
  if (contrastOnWhite(brand.primary) < textContrast) throw wrong('primary', 'too_light_on_white')
  const { senderName = before?.senderName ?? null, replyTo = before?.replyTo ?? null } = sender
  return reportDelivery.saveBrand(db, actor, site.id, {
    ...{ scope: 'site', version: state.site?.version ?? 0 },
    ...{ brand: valid(ReportBrand, brand), senderName, replyTo },
  })
}
export const saveBrand = capability({
  id: 'reports.save_brand',
  right: 'write',
  title: { de: 'Branding ändern', en: 'Change the branding' },
  text: {
    de: 'Ändert Agentur, Farben, Schrift, Logo oder Absender für die Berichte dieser Website. Nicht genannte Felder bleiben.',
    en: 'changes agency, colors, font, logo or sender for the reports of this website. Fields you leave out stay.',
  },
  input: BrandInput,
  output: Brand,
  untrusted: ['brand'],
  rest: { method: 'PATCH', path: '/report-brand' },
  example: { agency: 'Muster Agentur', primary: '#1f4e5f' },
  run: async (call, { senderName, replyTo, ...changes }) => {
    const state = await reportDelivery.brand(call.db, by(call, 'read'), call.site.id)
    return {
      data: brandOf(await keepBrand(call, state, named(changes), { senderName, replyTo })),
      link,
    }
  },
})
export const resetBrand = capability({
  id: 'reports.reset_brand',
  right: 'write',
  title: { de: 'Branding zurücksetzen', en: 'Reset the branding' },
  text: {
    de: 'Entfernt das eigene Branding der Website. Dann gilt wieder das der Organisation.',
    en: 'removes the branding of this website, so the one of the organization applies again.',
  },
  input: Nothing,
  output: Brand,
  untrusted: ['brand'],
  rest: { method: 'DELETE', path: '/report-brand' },
  example: {},
  run: async (call) => {
    const { db, actor, site } = call
    const state = await reportDelivery.brand(db, by(call, 'read'), site.id)
    if (!state.site) return { data: brandOf(state), link }
    const after = await reportDelivery.saveBrand(db, actor, site.id, {
      ...{ scope: 'site', version: state.site.version, brand: null, senderName: null, replyTo: null },
    })
    return { data: brandOf(after), link }
  },
})
export const suggestBrand = capability({
  id: 'reports.suggest_brand',
  right: 'write',
  outward: true,
  title: { de: 'Branding vorschlagen', en: 'Suggest a branding' },
  text: {
    de: 'Liest Farben, Schrift und Logo von der Startseite der Website. save übernimmt sie.',
    en: 'reads colors, font and logo from the start page of the website. save takes them over.',
  },
  input: SuggestInput,
  output: Suggestion,
  // A redirect of the read website chooses the path.
  untrusted: ['url'],
  rest: { method: 'POST', path: '/report-brand/suggestions' },
  example: {},
  run: async (call, { save = false }) => {
    const { url, reached, ...hints } = await reportBrand.suggestBrand(call.db, call.actor, call.site.id)
    const { primary, accent, font, logoLight } = hints
    const found = Object.fromEntries(
      Object.entries(hints).filter(([, value]) => value !== null),
    ) as Partial<ReportBrand>
    const take = save && Object.keys(found).length > 0
    if (take) {
      const state = await reportDelivery.brand(call.db, by(call, 'read'), call.site.id)
      await keepBrand(call, state, found)
    }
    return {
      data: { url, reached, found: { primary, accent, font, logo: logoLight !== null }, saved: take },
      source: 'crawl',
      link,
    }
  },
})
