import { useState, useRef, useLayoutEffect } from 'react'
import { Badge, Button, Dialog, Field, TextArea } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { assessText, minimumWords } from '@crawlfoundry/contracts/content-signals'

function LocalCheck() {
  const { t, locale } = usePage()
  const [title, setTitle] = useState('')
  const [term, setTerm] = useState('')
  const [text, setText] = useState('')
  const [result, setResult] = useState<ReturnType<typeof assessText>>()
  const summary = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (result) summary.current?.focus()
  }, [result])
  if (!result)
    return (
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault()
          if (text.trim()) setResult(assessText(text, title, term, locale))
        }}
      >
        <p>{t('ctPrivate')}</p>
        <Field
          label={t('ctTextTitle')}
          type="text"
          value={title}
          change={setTitle}
          maxLength={500}
          optional
        />
        <Field label={t('ctTerm')} type="text" value={term} change={setTerm} maxLength={180} optional />
        <TextArea
          label={t('ctText')}
          value={text}
          change={setText}
          maxLength={60000}
          rows={8}
          required
        />
        <p className="sub">{t('ctMarkdown')}</p>
        <div className="actions end">
          <Button type="submit" icon="checked" disabled={!text.trim()}>
            {t('ctEvaluate')}
          </Button>
        </div>
      </form>
    )
  const { checks, count, passed, total } = result
  const next = checks.find((check) => check.pass === false)
  const score = total && count >= minimumWords ? Math.round((passed / total) * 100) : null
  return (
    <div className="stack">
      <div ref={summary} tabIndex={-1} role="status" className="stack compact">
        <div className="feature-row">
          {score !== null && <Badge tone={next ? 'amber' : 'teal'}>{score} / 100</Badge>}
          <strong>{total ? t('ctResult', { passed, total }) : t('ctNoScore')}</strong>
        </div>
        <p>
          {t('ctWords', { count })} {count < minimumWords && t('ctTooShort', { minimum: minimumWords })}
        </p>
        {next && <strong>{t(next.fix)}</strong>}
      </div>
      <ul className="ct-checks">
        {checks.map((check) => (
          <li key={check.label}>
            <div className="feature-row split">
              <strong>
                {t(check.label)}
                {check.value !== null &&
                  ' · ' + check.value.toLocaleString(locale, { maximumFractionDigits: 1 })}
              </strong>
              <Badge tone={check.pass === null ? 'neutral' : check.pass ? 'teal' : 'amber'}>
                {t(check.pass === null ? 'ctUnknown' : check.pass ? 'ctMet' : 'ctReview')}
              </Badge>
            </div>
            {check.pass === false && check !== next && <p className="sub">{t(check.fix)}</p>}
          </li>
        ))}
      </ul>
      {result.unlinkedNumbers.length > 0 && (
        <div className="stack compact">
          <strong>{t('ctNumbers')}</strong>
          <p>
            {t('ctNumberPlaces', {
              count: result.unlinkedNumbers.length,
              places:
                result.unlinkedNumbers.slice(0, 12).join(', ') +
                (result.unlinkedNumbers.length > 12 ? ' …' : ''),
            })}
          </p>
          <p className="sub">{t('ctNumberNote')}</p>
        </div>
      )}
      <details className="ct-details">
        <summary>{t('ctDetails')}</summary>
        <dl>
          <dt>{t('ctSentences')}</dt>
          <dd>{result.sentences.toLocaleString(locale)}</dd>
          <dt>{t('ctLongestSentence')}</dt>
          <dd>{t('ctLength', { count: result.longestSentence })}</dd>
          <dt>{t('ctParagraphs')}</dt>
          <dd>{result.paragraphs.toLocaleString(locale)}</dd>
          <dt>{t('ctLongest')}</dt>
          <dd>{t('ctLength', { count: result.longestParagraph })}</dd>
          <dt>{t('ctShortParagraphs')}</dt>
          <dd>{result.shortParagraphs?.toLocaleString(locale, { style: 'percent' }) ?? '–'}</dd>
          <dt>{t('ctStructure')}</dt>
          <dd>{result.headings.toLocaleString(locale)}</dd>
          <dt>{t('ctLists')}</dt>
          <dd>{result.lists.toLocaleString(locale)}</dd>
          {count >= minimumWords && (
            <>
              <dt>{t('ctBreaks')}</dt>
              <dd>{result.breaks?.toLocaleString(locale, { maximumFractionDigits: 1 }) ?? '–'}</dd>
            </>
          )}
          <dt>{t('ctLinkCount')}</dt>
          <dd>{result.links.toLocaleString(locale)}</dd>
        </dl>
      </details>
      <p className="sub">{t('ctScoring')}</p>
      <div className="actions">
        <Button icon="left" onClick={() => setResult(undefined)}>
          {t('ctRecheck')}
        </Button>
      </div>
    </div>
  )
}

// `quiet` while the empty state below carries the page's first step.
export function TextCheck({ quiet = false }: { quiet?: boolean }) {
  const { t } = usePage()
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant={quiet ? 'plain' : 'primary'} icon="checked" onClick={() => setOpen(true)}>
        {t('ctCheck')}
      </Button>
      {open && (
        <Dialog title={t('ctCheck')} close={() => setOpen(false)} closeLabel={t('close')}>
          <LocalCheck />
        </Dialog>
      )}
    </>
  )
}
