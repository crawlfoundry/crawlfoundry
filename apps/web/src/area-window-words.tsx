import { useEffect, useState } from 'react'
import { Button, Field, Icon, Segments, Select } from '@crawlfoundry/ui'
import {
  areaMaxKeywords,
  type LocalSuggestionQuery,
  type LocalSurface,
} from '@crawlfoundry/contracts/documents'
import { normalize } from '@crawlfoundry/contracts/keywords'
import { addWords } from './area-data.ts'
import type { PlanDraft } from './area-draft.ts'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { cut } from './export-values.ts'
import { useSiteQuery } from './feature-state.tsx'

type Source = NonNullable<LocalSuggestionQuery['source']>
const pageSize = 8

const refusals = {
  operator: 'arOperator',
  invalid: 'lrBadWord',
  full: 'lrFull',
} as const

export function WordsStep({
  draft,
  surface,
  text,
  type,
  change,
}: {
  draft: PlanDraft
  surface: LocalSurface
  // What stands in the field. The window adds it as well when the person goes on.
  text: string
  type: (text: string) => void
  change: (keywords: string[]) => void
}) {
  const { t } = usePage()
  const { keywords } = draft
  const [refused, refuse] = useState<ReturnType<typeof addWords>['refused']>()
  const full = keywords.length >= areaMaxKeywords
  function add() {
    const result = addWords(keywords, text)
    refuse(result.refused)
    if (!result.refused) type('')
    change(result.words)
  }
  return (
    <div className="lr-words-step">
      <div
        className="lr-add"
        onKeyDown={(event) => {
          // Enter adds the phrase. With an empty field it goes on as everywhere.
          if (event.key !== 'Enter' || !text.trim()) return
          event.preventDefault()
          add()
        }}
      >
        <Field
          type="text"
          label={t('lrKeyword')}
          {...(full && { placeholder: t('lrFullField') })}
          disabled={full}
          optional
          maxLength={2000}
          value={text}
          change={(next) => {
            refuse(undefined)
            type(next)
          }}
        />
        <Button icon="plus" disabled={!text.trim() || full} onClick={add}>
          {t('lrAdd')}
        </Button>
      </div>
      {refused && (
        <p className="lr-say" role="alert" title={refused.phrase}>
          <Icon name="warning" /> {t(refusals[refused.reason], { phrase: cut(refused.phrase) })}
        </p>
      )}
      <div className="lr-words">
        <div>
          <b>{t('lrChosen')}</b>
          <span className="sub">
            {t('lrChosenOf', { count: keywords.length, total: areaMaxKeywords })}
          </span>
        </div>
        {keywords.length ? (
          <ul className="lr-chips">
            {keywords.map((phrase) => (
              <li key={phrase} className="lr-chip on">
                <bdi>{phrase}</bdi>
                <Button
                  variant="ghost"
                  icon="close"
                  className="icon-only"
                  aria-label={t('lrDrop', { phrase })}
                  onClick={() => change(keywords.filter((other) => other !== phrase))}
                />
              </li>
            ))}
          </ul>
        ) : (
          <p className="sub">{t('lrWithoutTown')}</p>
        )}
      </div>
      <Suggestions
        {...{ draft, surface, full }}
        text={text.trim()}
        take={(phrase) => {
          change(addWords(keywords, phrase).words)
          // The field only narrowed the suggestions down.
          refuse(undefined)
          type('')
        }}
      />
    </div>
  )
}

function Suggestions({
  draft,
  surface,
  full,
  text,
  take,
}: {
  draft: PlanDraft
  surface: LocalSurface
  full: boolean
  text: string
  take: (phrase: string) => void
}) {
  const { t, client, locale } = usePage()
  const [source, choose] = useState<Source>('rankings')
  const [list, pick] = useState('')
  const [page, turn] = useState(1)
  const [search, look] = useState('')
  useEffect(() => {
    const timer = window.setTimeout(() => {
      look(text.length > 1 && !/[,\n]/.test(text) ? text.slice(0, 180) : '')
      turn(1)
    }, 250)
    return () => window.clearTimeout(timer)
  }, [text])
  const lists = useSiteQuery(['keyword-lists'], (signal) => client.keywordLists(signal))
  const names = lists.data?.lists.map(({ name }) => name) ?? []
  // Room for the ones that are chosen already, so a page stays filled.
  const query = useSiteQuery(
    ['documents', 'local-suggestions', { part: source, list, search, surface }],
    (signal) =>
      client.localSuggestions(
        {
          ...{ source, surface, limit: 100 },
          ...(source === 'lists' && list && { list }),
          ...(search && { search }),
        },
        signal,
      ),
  )
  const chosen = new Set(draft.keywords.map(normalize))
  const open = (query.data?.items ?? []).filter(({ phrase }) => !chosen.has(normalize(phrase)))
  const pages = Math.max(1, Math.ceil(open.length / pageSize))
  const at = Math.min(page, pages)
  const shown = open.slice((at - 1) * pageSize, at * pageSize)
  return (
    <div className="lr-words lr-more" aria-busy={query.isFetching}>
      <div>
        <Segments<Source>
          label={t('lrSources')}
          value={source}
          change={(next) => {
            choose(next)
            turn(1)
          }}
          options={[
            { value: 'rankings', label: t('lrFromRankings') },
            { value: 'lists', label: t('lrFromLists') },
            { value: 'domain', label: t('lrFromDomain') },
          ]}
        />
        {source === 'lists' && names.length > 1 && (
          <Select
            label={t('lrList')}
            value={list}
            change={(next) => {
              pick(next)
              turn(1)
            }}
            options={[
              { value: '', label: t('lrAllLists') },
              ...names.map((name) => ({ value: name, label: name })),
            ]}
          />
        )}
        <span className="lr-grow" />
        {pages > 1 && (
          <span className="lr-pager">
            <Button
              variant="ghost"
              icon="left"
              className="icon-only"
              aria-label={t('pagerPrevious')}
              disabled={at < 2}
              onClick={() => turn(at - 1)}
            />
            <Button
              variant="ghost"
              icon="right"
              className="icon-only"
              aria-label={t('pagerNext')}
              disabled={at >= pages}
              onClick={() => turn(at + 1)}
            />
          </span>
        )}
      </div>
      {query.isError ? (
        <LoadProblem query={query} />
      ) : shown.length ? (
        <ul className="lr-chips">
          {shown.map(({ phrase, volume }) => (
            <li key={phrase}>
              <Button
                className="lr-chip"
                icon="plus"
                disabled={full}
                title={
                  volume === null
                    ? t('lrVolumeMissing')
                    : t('lrVolume', { count: volume.toLocaleString(locale) })
                }
                onClick={() => take(phrase)}
              >
                <bdi>{phrase}</bdi>
                {volume !== null && <span className="sub">{volume.toLocaleString(locale)}</span>}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="sub">
          {query.isPending
            ? t('loading')
            : t(search ? 'lrNoMatch' : nothing[source], { search: cut(search) })}
        </p>
      )}
    </div>
  )
}
const nothing = {
  rankings: 'lrNoRankings',
  lists: 'lrNoLists',
  domain: 'lrNoDomain',
} as const
