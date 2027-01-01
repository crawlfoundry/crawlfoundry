import { deliveryPlan, reportAnswers, reportSchedule, shared, released } from './report-access.ts'
import { area, tool } from './registry.ts'
import * as reading from './report-reading.ts'
import { lastReported } from './report-shapes.ts'
import * as sending from './report-sending.ts'
import * as writing from './report-writing.ts'

// Reports for clients. A program chooses chapters, order, look and words. Every figure comes
// from stored data and stays as it was measured.
export const reports = area(
  'reports',
  { de: 'Berichte', en: 'Reports' },
  {
    tools: [
      tool(
        {
          name: 'reports_get',
          title: { de: 'Berichte lesen und vorbereiten', en: 'Read and prepare reports' },
          text: {
            de: 'Alles zum Lesen rund um Kundenberichte. list, templates, recipients: Berichte, Vorlagen und Empfänger mit ihren Kennungen. content, links, deliveries, release: ein Bericht mit Inhalt, öffentlichen Links, Versand und Kundenzugang. answers zeigt Zustimmungen und Fragen ohne Fragetext. template: eine Vorlage. Vor dem Erstellen: preview stellt alle Zahlen eines Zeitraums zusammen, options zeigt, was da ist, brand das Branding. Kostenlos.',
            en: 'Read client reports. list, templates and recipients return IDs. For one reportId, use content, links, deliveries or release. answers lists approvals and questions without question text. template reads one template. Start with preview before reports_save when the report gets your own words: it returns every figure to write about, the branding and the usual recipients. options: what there is in the period. brand: the branding. Without a period they cover the last full month. Free. For a file use exports_create with kind reports.report.',
          },
        },
        {
          view: {
            ...{ list: reading.list, content: reading.content, links: reading.links },
            ...{ deliveries: reading.deliveries, release: reading.release, answers: reportAnswers },
            ...{ templates: reading.templates, template: reading.template },
            ...{ recipients: reading.recipients, options: reading.options },
            ...{ preview: reading.preview, brand: reading.brand },
          },
        },
      ),
      tool(
        {
          name: 'reports_save',
          title: { de: 'Berichte und Vorlagen speichern', en: 'Save reports and templates' },
          text: {
            de: 'Erstellt einen Bericht mit eigenen Texten, ändert einen Entwurf oder kopiert einen Bericht (create, update, copy). Legt Vorlagen an und ändert sie (create_template, update_template) und richtet Logo, Farben und Absender der Berichte ein (brand, reset_brand, suggest_brand). Schlägt Empfänger vor oder entfernt sie. Kostenlos.',
            en: 'create makes a client report from stored data and adds your words: intro is the text at the top, texts holds words for single chapters. You choose chapters and order, never figures. Without a period it covers the last full month. The branding is applied by itself. Read reports_get, view preview, first. update changes a draft, copy starts from an existing report. create_template and update_template: report templates. brand, reset_brand, suggest_brand: logo, colors, font and sender of the reports of a website. Proposes or removes recipients. Free.',
          },
        },
        {
          action: {
            ...{ create: writing.create, update: writing.update, copy: writing.copy },
            create_template: writing.createTemplate,
            update_template: writing.updateTemplate,
            brand: writing.saveBrand,
            reset_brand: writing.resetBrand,
            suggest_brand: writing.suggestBrand,
            propose_recipients: sending.propose,
            remove_recipient: sending.removeRecipient,
          },
        },
      ),
      tool(
        {
          name: 'reports_share',
          title: { de: 'Bericht freigeben', en: 'Share a report' },
          text: {
            de: 'Legt einen öffentlichen Link an oder nimmt den Zugang zu einem Bericht zurück.',
            en: 'Creates a public link to a finished report or takes access back. Create a link only when the user asked for one. To mail a report use reports_send, it makes its own link.',
          },
        },
        {
          action: { link: sending.share, revoke: sending.revoke, end_client: sending.endRelease },
        },
      ),
      tool(
        {
          name: 'reports_send',
          title: { de: 'Bericht senden', en: 'Send a report' },
          text: {
            de: 'Versendet Berichte oder sagt geplante Mails ab. Für freigegebene Empfänger liefert der erste Versandaufruf in confirm einen Code, den du nach dem Ja des Nutzers zurücksendest.',
            en: 'Sends reports or cancels planned mail. For approved recipients the first send call returns a code in confirm, which you send back only after the user agrees.',
          },
        },
        {
          action: {
            send: sending.send,
            editions: sending.editions,
            cancel: sending.cancel,
          },
        },
      ),
    ],
    rest: [
      writing.remove,
      writing.restore,
      reading.file,
      reading.teamList,
      reading.teamTemplates,
      reading.teamTemplate,
      writing.teamCreateTemplate,
      writing.teamUpdateTemplate,
      writing.removeTemplate,
      writing.restoreTemplate,
      deliveryPlan,
      reportSchedule,
      shared,
      released,
    ],
    through: lastReported,
  },
)
