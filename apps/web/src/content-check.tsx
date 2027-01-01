import { Field, SourcedValue, Tap } from '@crawlfoundry/ui'
import type { ContentCheck, TextCheck } from '@crawlfoundry/contracts/agent/content'
import { assessText, minimumWords } from '@crawlfoundry/contracts/content-signals'
import { bandOf, useFigures } from './content-parts.tsx'
import { usePage } from './context.ts'
import type { Label } from './messages.ts'

// How a text is built: the rules that need no knowledge of the company. A text is counted in the
// browser, a page brings along what the server saw in its source.
type Found = ReturnType<typeof assessText>
type Row = { label: Label; value: number | null; pass: boolean | null; fix?: Label | undefined }
export type Structure = {
  rows: Row[]
  passed: number
  total: number
  words: number
  // Paragraphs with a number and no link next to it.
  numbers: number[]
  // Only for a text, a page has lost its Markdown.
  found?: Found
}

const pageChecks = {
  title: { label: 'ck_title_missing' },
  description: { label: 'ck_description_missing' },
  heading: { label: 'ck_heading_missing' },
  language: { label: 'ck_language_missing' },
  alt: { label: 'ck_alt_missing' },
  noindex: { label: 'ck_noindex' },
  canonical: { label: 'ck_canonical_missing' },
  sentences: { label: 'ctSentence', fix: 'ctShorten' },
  paragraphs: { label: 'ctParagraph', fix: 'ctSplit' },
  subheadings: { label: 'ctSubheadings', fix: 'ctHeadings' },
  keyword_in_title: { label: 'ctTermTitle', fix: 'ctTitleHint' },
  keyword_in_intro: { label: 'ctTermIntro', fix: 'ctIntroHint' },
  link_texts: { label: 'ctLinkTexts', fix: 'ctAnchorHint' },
} as const satisfies Record<TextCheck['check'], { label: Label; fix?: Label }>

const counted = (rows: Row[]) => ({
  rows,
  passed: rows.filter(({ pass }) => pass).length,
  total: rows.filter(({ pass }) => pass !== null).length,
})
export function textStructure(text: string, title: string, term: string, locale: string): Structure {
  const found = assessText(text, title, term, locale)
  return {
    ...counted(found.checks.map((row) => ({ ...row }))),
    ...{ words: found.count, numbers: found.unlinkedNumbers, found },
  }
}
// The server read the page without a search term, so that one is looked up here.
export function pageStructure(
  { checks, unproven, words, address }: ContentCheck,
  paragraphs: string[],
  term: string,
  locale: string,
): Structure {
  const own = assessText(paragraphs.join('\n\n'), address?.title ?? '', term, locale)
  return {
    ...counted([
      ...checks.map(({ check, passed, value }) => ({ ...pageChecks[check], value, pass: passed })),
      ...own.checks.filter(
        ({ label, pass }) => (label === 'ctTermTitle' || label === 'ctTermIntro') && pass !== null,
      ),
    ]),
    ...{ words, numbers: [...new Set(unproven.map(({ paragraph }) => paragraph))] },
  }
}

export function StructureView({
  structure: { rows, passed, total, words, numbers, found },
  term,
  setTerm,
  title,
  setTitle,
  show,
}: {
  structure: Structure
  term: string
  setTerm: (term: string) => void
  title: string
  // Undefined for a page, which has its own title.
  setTitle: ((title: string) => void) | undefined
  show: (paragraph: number) => void
}) {
  const { t, locale } = usePage()
  const { number } = useFigures()
  const next = rows.find(({ pass }) => pass === false)
  const short = words < minimumWords
  const score = total && !short ? Math.round((passed / total) * 100) : null
  const measures = found && [
    [t('ctSentences'), number(found.sentences)],
    [t('ctLongestSentence'), t('ctLength', { count: found.longestSentence })],
    [t('ctParagraphs'), number(found.paragraphs)],
    [t('ctLongest'), t('ctLength', { count: found.longestParagraph })],
    [
      t('ctShortParagraphs'),
      found.shortParagraphs?.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 0 }) ??
        '–',
    ],
    [t('ctStructure'), number(found.headings)],
    [t('ctLists'), number(found.lists)],
    [t('ctLinkCount'), number(found.links)],
  ]
  return (
    <div className="cm-structure">
      <div className="ct-verdict" role="status">
        {score !== null && (
          <SourcedValue tip={{ title: t('coScoreOf', { score }), rows: [], note: t('ctScoring') }}>
            <b className={'c-' + bandOf(score)}>{score}</b>
          </SourcedValue>
        )}
        <div>
          <strong>{total ? t('ctResult', { passed, total }) : t('ctNoScore')}</strong>
          <small>
            {next?.fix
              ? t(next.fix)
              : t('ctWords', { count: words }) +
                (short ? ' ' + t('ctTooShort', { minimum: minimumWords }) : '')}
          </small>
        </div>
      </div>
      <div className="ct-fields">
        <Field label={t('ctTerm')} type="text" value={term} change={setTerm} maxLength={180} />
        {setTitle && (
          <Field label={t('ctTextTitle')} type="text" value={title} change={setTitle} maxLength={500} />
        )}
      </div>
      <ul className="ct-checks">
        {rows.map(({ label, value, pass, fix }) => (
          <li key={label} title={pass === false && fix ? t(fix) : undefined}>
            <span>
              {t(label)}
              {value !== null && ' · ' + value.toLocaleString(locale, { maximumFractionDigits: 1 })}
            </span>
            <b className={pass === null ? 'sub' : pass ? 'c-good' : 'c-warn'}>
              {t(pass === null ? 'ctUnknown' : pass ? 'ctMet' : 'ctReview')}
            </b>
          </li>
        ))}
        {numbers.length > 0 && (
          <li className="all" title={t('ctNumberNote')}>
            <span>{t('ctNumbers')}</span>
            <span className="cm-places">
              {numbers.slice(0, 12).map((paragraph) => (
                <Tap
                  key={paragraph}
                  aria-label={t('cmParagraph', { number: paragraph })}
                  onClick={() => show(paragraph)}
                >
                  {paragraph}
                </Tap>
              ))}
              {numbers.length > 12 && '…'}
            </span>
          </li>
        )}
      </ul>
      {measures && (
        <dl className="ct-measures">
          {measures.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  )
}
