import { useMemo, useState } from 'react'
import { Button, Field, SourcedValue, StepDialog, TextArea } from '@crawlfoundry/ui'
import { assessText, minimumWords } from '@crawlfoundry/contracts/content-signals'
import { bandOf, useFigures } from './content-parts.tsx'
import { usePage } from './context.ts'

// A draft against the rules that need no website. It never leaves the browser.
function Result({ found }: { found: ReturnType<typeof assessText> }) {
  const { t, locale } = usePage()
  const { number } = useFigures()
  const { checks, count, passed, total, unlinkedNumbers: places } = found
  const next = checks.find((check) => check.pass === false)
  const score = total && count >= minimumWords ? Math.round((passed / total) * 100) : null
  const measures = [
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
  ] as const
  return (
    <>
      <div className="ct-verdict" role="status">
        {score !== null && (
          <SourcedValue tip={{ title: t('coScoreOf', { score }), rows: [], note: t('ctScoring') }}>
            <b className={'c-' + bandOf(score)}>{score}</b>
          </SourcedValue>
        )}
        <div>
          <strong>{total ? t('ctResult', { passed, total }) : t('ctNoScore')}</strong>
          <small>
            {next
              ? t(next.fix)
              : t('ctWords', { count }) +
                (count < minimumWords ? ' ' + t('ctTooShort', { minimum: minimumWords }) : '')}
          </small>
        </div>
      </div>
      <ul className="ct-checks">
        {checks.map(({ label, value, pass, fix }) => (
          <li key={label} title={pass === false ? t(fix) : undefined}>
            <span>
              {t(label)}
              {value !== null && ' · ' + value.toLocaleString(locale, { maximumFractionDigits: 1 })}
            </span>
            <b className={pass === null ? 'sub' : pass ? 'c-good' : 'c-warn'}>
              {t(pass === null ? 'ctUnknown' : pass ? 'ctMet' : 'ctReview')}
            </b>
          </li>
        ))}
        {places.length > 0 && (
          <li className="all" title={t('ctNumberNote')}>
            <span>{t('ctNumbers')}</span>
            <b>
              {t('ctNumberPlaces', {
                count: places.length,
                places: places.slice(0, 12).join(', ') + (places.length > 12 ? ' …' : ''),
              })}
            </b>
          </li>
        )}
      </ul>
      <dl className="ct-measures">
        {measures.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </>
  )
}

function Check({ close }: { close: () => void }) {
  const { t, locale } = usePage()
  const [title, setTitle] = useState('')
  const [term, setTerm] = useState('')
  const [text, setText] = useState('')
  const found = useMemo(
    () => (text.trim() ? assessText(text, title, term, locale) : undefined),
    [text, title, term, locale],
  )
  return (
    <StepDialog
      wide
      title={t('ctCheck')}
      close={close}
      closeLabel={t('close')}
      settled={!(title + term + text).trim()}
      finish={{ label: t('coDone'), run: close }}
      steps={[
        {
          id: 'text',
          label: t('coDraft'),
          ready: !!found,
          content: (
            <>
              <div className="ct-fields">
                <Field
                  label={t('ctTextTitle')}
                  type="text"
                  value={title}
                  change={setTitle}
                  maxLength={500}
                  optional
                />
                <Field
                  label={t('ctTerm')}
                  type="text"
                  value={term}
                  change={setTerm}
                  maxLength={180}
                  optional
                />
              </div>
              <TextArea
                label={t('ctText')}
                value={text}
                change={setText}
                maxLength={60000}
                rows={9}
                required
              />
              <p className="sub">
                {t('ctMarkdown')} {t('ctPrivate')}
              </p>
            </>
          ),
        },
        { id: 'result', label: t('coResult'), content: found && <Result found={found} /> },
      ]}
    />
  )
}

export function TextCheck() {
  const { t } = usePage()
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button
        variant="ghost"
        className="icon-only"
        icon="checked"
        title={t('ctCheck')}
        aria-label={t('ctCheck')}
        onClick={() => setOpen(true)}
      />
      {open && <Check close={() => setOpen(false)} />}
    </>
  )
}
