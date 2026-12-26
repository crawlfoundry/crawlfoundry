import { useMemo, useState } from 'react'
import { KeywordRow } from '@crawlfoundry/contracts/keywords'
import type { PdfStyle } from '@crawlfoundry/contracts/organization'
import { neutralBrand } from '@crawlfoundry/contracts/shared-reports'
import { Button, ChoiceCard, Notice } from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { ExportDocument } from './export-document.tsx'
import { keywordArea } from './export-keywords.ts'
import { toEntry, type Entry } from './keyword-library-data.ts'
import type { Locale } from './messages.ts'
import type { OrganizationPage } from './organization-context.ts'
import { SettingsSection } from './site-settings-form.tsx'

const domain = 'garten.example'
const observedAt = Date.UTC(2026, 11, 1, 12)
// Invented keywords of two topics: phrase, monthly searches, difficulty, position.
type Sample = [phrase: string, volume: number, difficulty: number, position: number | null]
const samples: Record<Locale, Record<string, Sample[]>> = {
  de: {
    Gartenhaus: [
      ['gartenhaus kaufen', 27100, 62, 4],
      ['gartenhaus holz', 14800, 48, 7],
      ['gartenhaus klein', 6600, 31, 2],
      ['gartenhaus aufbauen', 2400, 22, 12],
      ['gartenhaus fundament', 1900, 18, null],
    ],
    Hochbeet: [
      ['hochbeet bauen', 18100, 41, 5],
      ['hochbeet befüllen', 12100, 27, 9],
      ['hochbeet holz', 5400, 35, 18],
      ['hochbeet balkon', 2900, 24, 6],
      ['hochbeet folie', 1300, 15, null],
    ],
  },
  en: {
    'Garden shed': [
      ['garden shed', 27100, 62, 4],
      ['wooden garden shed', 14800, 48, 7],
      ['small garden shed', 6600, 31, 2],
      ['build a garden shed', 2400, 22, 12],
      ['garden shed base', 1900, 18, null],
    ],
    'Raised bed': [
      ['build a raised bed', 18100, 41, 5],
      ['fill a raised bed', 12100, 27, 9],
      ['wooden raised bed', 5400, 35, 18],
      ['raised bed balcony', 2900, 24, 6],
      ['raised bed liner', 1300, 15, null],
    ],
  },
}

function sampleRows(locale: Locale): Entry[] {
  return Object.entries(samples[locale]).flatMap(([topic, rows], group) =>
    rows.map(([phrase, volume, difficulty, position], index) => {
      const stored = { source: 'provider', observedAt }
      const row = KeywordRow.parse({
        id: `00000000-0000-4000-8000-0000000000${group}${index}`,
        phrase,
        topic,
        tracked: true,
        engine: 'google',
        market: locale === 'de' ? 'DE' : 'GB',
        language: locale,
        device: 'mobile',
        location: null,
        lists: [],
        tags: [],
        source: 'csv',
        createdAt: observedAt,
        updatedAt: observedAt,
        version: 1,
        previous: null,
        metrics: {
          ...stored,
          kind: 'metrics',
          costCents: null,
          value: {
            volume,
            difficulty,
            competition: null,
            cpc: null,
            intent: index % 2 ? 'informational' : 'commercial',
            trend: [],
          },
        },
        position: {
          ...stored,
          depth: 100,
          absolute: position,
          organic: position,
          url: position === null ? null : `https://${domain}/${group ? 'beet' : 'haus'}/`,
        },
      })
      return toEntry(row)
    }),
  )
}

const choices = [
  { style: 1, title: 'orgPdfList', note: 'orgPdfListNote' },
  { style: 2, title: 'orgPdfSlides', note: 'orgPdfSlidesNote' },
  { style: 3, title: 'orgPdfReport', note: 'orgPdfReportNote' },
] as const
export const pdfStyleName = (value: string) =>
  choices.find((choice) => String(choice.style) === value)?.title

// Owners and administrators choose how the customer PDFs of the organization look.
// Each card shows the real first page, made from sample rows.
export function ExportStyle({ page, current }: { page: OrganizationPage; current: PdfStyle }) {
  const { t, locale, change } = page
  const { name } = page.view.organization
  const [draft, setDraft] = useState<PdfStyle>()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<ReturnType<typeof errorLabel> | 'orgSaved'>()
  const content = useMemo(
    () => keywordArea({ t, locale, domain }).content(sampleRows(locale), 100),
    [t, locale],
  )
  const chosen = draft ?? current
  async function save() {
    setBusy(true)
    setMessage(undefined)
    try {
      await change({ action: 'pdfStyle', style: chosen })
      setDraft(undefined)
      setMessage('orgSaved')
    } catch (error) {
      setMessage(errorLabel(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <SettingsSection title={t('orgPdfStyle')} subtitle={t('orgPdfStyleHint')}>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (!busy && chosen !== current) save().catch(page.feed.fail)
        }}
      >
        <fieldset className="pdf-styles" disabled={busy}>
          <legend className="sr">{t('orgPdfStyle')}</legend>
          {choices.map(({ style, title, note }) => (
            <div key={style} className="pdf-style">
              <div className="pdf-sample" aria-hidden="true" inert>
                <div>
                  <ExportDocument
                    content={content}
                    kind="customer"
                    look={style}
                    brand={neutralBrand(name)}
                    domain={domain}
                    locale={locale}
                    t={t}
                  />
                </div>
              </div>
              <ChoiceCard
                name="pdf-style"
                title={t(title)}
                description={t(note)}
                checked={chosen === style}
                change={() => {
                  setMessage(undefined)
                  setDraft(style)
                }}
              />
            </div>
          ))}
        </fieldset>
        {message && message !== 'orgSaved' && (
          <div className="site-setting-note">
            <Notice alert title={t(message)} />
          </div>
        )}
        <footer className="site-setting-foot">
          <span className="sub" role="status">
            {message === 'orgSaved' && t(message)}
          </span>
          <Button type="submit" variant="primary" disabled={busy || chosen === current}>
            {t(busy ? 'ssSaving' : 'save')}
          </Button>
        </footer>
      </form>
    </SettingsSection>
  )
}
