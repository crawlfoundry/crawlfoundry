import type { ReactNode } from 'react'
import { Button, Icon, ToneStack, type SymbolName } from '@crawlfoundry/ui'
import {
  type KeywordStatus,
  type KeywordList,
  type KeywordTag,
  type Library,
  type ListRules,
} from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { useStages } from './keyword-library-stages.ts'
import type { Translate } from './messages.ts'

// The work area of the keyword database: all keywords, lists, smart lists,
// tags and status with their counts, and the figures of the selection. The rail
// is never empty: status and suggestions for smart lists are always there.

type Suggestion = {
  name: Parameters<Translate>[0]
  icon: KeywordList['icon']
  color: KeywordList['color']
  rules: ListRules
}
export const suggestions: Suggestion[] = [
  {
    name: 'klSuggestQuick',
    icon: 'target',
    color: 'green',
    rules: {
      match: 'all',
      conditions: [
        { field: 'difficulty', operator: 'lte', value: 30 },
        { field: 'volume', operator: 'gte', value: 100 },
      ],
    },
  },
  {
    name: 'klSuggestThreshold',
    icon: 'trend',
    color: 'amber',
    rules: {
      match: 'all',
      conditions: [
        { field: 'position', operator: 'gte', value: 11 },
        { field: 'position', operator: 'lte', value: 20 },
      ],
    },
  },
  {
    name: 'klSuggestBuying',
    icon: 'bookmark',
    color: 'purple',
    rules: {
      match: 'all',
      conditions: [{ field: 'intent', operator: 'in', values: ['commercial', 'transactional'] }],
    },
  },
  {
    name: 'klSuggestMissing',
    icon: 'eye',
    color: 'slate',
    rules: { match: 'all', conditions: [{ field: 'data', operator: 'missing' }] },
  },
]

export function ListRail({
  total,
  lists,
  tags,
  stages,
  figures,
  list,
  tag,
  stage,
  canEdit,
  choose,
  create,
  suggest,
  editTags,
  editStages,
  editList,
}: {
  total: number
  lists: KeywordList[]
  tags: KeywordTag[]
  stages: Library['stages']
  // country: names it while the table also shows a town.
  figures: { library: Library | undefined; scope: number; country?: string | undefined }
  list: string | undefined
  tag: string | undefined
  stage: KeywordStatus | undefined
  canEdit: boolean
  choose: (next: { list?: string; tag?: string; stage?: KeywordStatus }) => void
  create: (mode: 'manual' | 'smart') => void
  suggest: (suggestion: Suggestion) => void
  editTags: () => void
  editStages?: (() => void) | undefined
  editList: (list: KeywordList) => void
}) {
  const { t, locale } = usePage()
  const columns = useStages()
  const n = (v: number) => v.toLocaleString(locale)
  const manual = lists.filter((l) => l.mode === 'manual')
  const smart = lists.filter((l) => l.mode === 'smart')
  const open = suggestions.filter((s) => !lists.some((l) => l.name === t(s.name)))
  const none = !list && !tag && !stage
  const item = (
    key: string,
    active: boolean,
    pick: () => void,
    lead: ReactNode,
    label: string,
    count: number | undefined,
    edit?: () => void,
  ) => (
    <li key={key} className={'kr-item' + (active ? ' active' : '')}>
      <Button variant="ghost" aria-pressed={active} onClick={pick} title={label}>
        {lead}
        <span className="kr-name">{label}</span>
        {count !== undefined && <span className="kr-count">{n(count)}</span>}
      </Button>
      {edit && canEdit && (
        <Button
          variant="ghost"
          icon="edit"
          className="icon-only kr-edit"
          aria-label={t('klListEditNamed', { name: label })}
          onClick={edit}
        />
      )}
    </li>
  )
  const head = (label: string, action?: { label: string; icon: SymbolName; run: () => void }) => (
    <div className="kr-head">
      <span>{label}</span>
      {action && canEdit && (
        <Button
          variant="ghost"
          icon={action.icon}
          className="icon-only"
          aria-label={action.label}
          title={action.label}
          onClick={action.run}
        />
      )}
    </div>
  )
  const lib = figures.library
  const withVolume = lib?.summary?.volumeCount ?? 0
  return (
    <nav className="kr panel" aria-label={t('klRail')}>
      <div className="kr-body">
        <div className="kr-scroll">
          <ul>
            {item('all', none, () => choose({}), <Icon name="layers" />, t('klAllKeywords'), total)}
          </ul>
          {head(t('klMyLists'), {
            label: t('klCreateManual'),
            icon: 'plus',
            run: () => create('manual'),
          })}
          <ul>
            {manual.map((l) =>
              item(
                'l' + l.id,
                list === l.name,
                () => choose({ list: l.name }),
                <span className={'kr-icon look-' + l.color}>
                  <Icon name={l.icon} />
                </span>,
                l.name,
                l.count,
                () => editList(l),
              ),
            )}
            {manual.length === 0 && canEdit && (
              <li className="kr-item kr-offer">
                <Button variant="ghost" onClick={() => create('manual')}>
                  <Icon name="plus" />
                  <span className="kr-name">{t('klCreateList')}</span>
                </Button>
              </li>
            )}
          </ul>
          {head(t('klSmartLists'), {
            label: t('klCreateSmart'),
            icon: 'plus',
            run: () => create('smart'),
          })}
          <ul>
            {smart.map((l) =>
              item(
                's' + l.id,
                list === l.name,
                () => choose({ list: l.name }),
                <span className={'kr-icon look-' + l.color}>
                  <Icon name={l.icon} />
                </span>,
                l.name,
                l.count,
                () => editList(l),
              ),
            )}
          </ul>
          {canEdit && open.length > 0 && (
            <ul className="kr-suggest" aria-label={t('klSuggested')}>
              {open.slice(0, smart.length ? 1 : 3).map((s) => (
                <li key={s.name} className="kr-item kr-offer">
                  <Button variant="ghost" onClick={() => suggest(s)} title={t('klSuggestHint')}>
                    <span className={'kr-icon look-' + s.color}>
                      <Icon name={s.icon} />
                    </span>
                    <span className="kr-name">{t(s.name)}</span>
                    <span className="kr-add">
                      <Icon name="plus" />
                      <span className="sr">{t('klSuggestAdd')}</span>
                    </span>
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {head(t('klTags'), { label: t('klTagsManage'), icon: 'edit', run: editTags })}
          <ul>
            {tags.map((g) =>
              item(
                't' + g.id,
                tag === g.name,
                () => choose({ tag: g.name }),
                <i className={'kr-dot look-' + g.color} />,
                g.name,
                g.count,
              ),
            )}
            {tags.length === 0 && <li className="kr-none sub">{t('klNoTags')}</li>}
          </ul>
          {head(
            t('klStage'),
            editStages ? { label: t('klStagesManage'), icon: 'edit', run: editStages } : undefined,
          )}
          <ul>
            {columns.list.map((s) =>
              item(
                'st' + s.key,
                stage === s.key,
                () => choose({ stage: s.key }),
                <i className={'kr-dot look-' + s.tone} />,
                s.label,
                stages?.[s.key] ?? 0,
              ),
            )}
          </ul>
        </div>
        <div className="kr-foot">
          <dl className="kr-figures" aria-label={t('klFigures')}>
            <div>
              <dt>{figures.country ? t('lvVolume', { place: figures.country }) : t('klVolume')}</dt>
              <dd>{lib?.summary?.volume == null ? '–' : compact(lib.summary.volume, locale)}</dd>
            </div>
            <div>
              <dt>{t('klAvgDifficulty')}</dt>
              <dd>{lib?.summary?.difficulty == null ? '–' : n(Math.round(lib.summary.difficulty))}</dd>
            </div>
            <div>
              <dt>{t('klTopTen')}</dt>
              <dd>{lib ? n(lib.topTen) : '–'}</dd>
            </div>
            <div>
              <dt>{t('klTracked')}</dt>
              <dd>{lib ? n(lib.tracked) : '–'}</dd>
            </div>
          </dl>
          <p className="kr-coverage sub">
            {t('klCoverage', { count: n(withVolume), total: n(figures.scope) })}
          </p>
          <StageBar stages={lib?.stages} label={t('klStage')} />
        </div>
      </div>
    </nav>
  )
}

export function compact(value: number, locale: string) {
  return new Intl.NumberFormat(locale, {
    notation: value >= 100000 ? 'compact' : 'standard',
    maximumFractionDigits: 1,
  }).format(value)
}

// Share of each status in the selection, with its count on hover.
export function StageBar({ stages, label }: { stages: Library['stages']; label: string }) {
  const { locale } = usePage()
  const columns = useStages()
  const all = columns.list.reduce((sum, s) => sum + (stages?.[s.key] ?? 0), 0)
  if (!stages || !all) return null
  return (
    <ToneStack
      className="kr-stages"
      label={label}
      parts={columns.list.map((s) => ({
        key: s.key,
        tone: 'look-' + s.tone,
        value: stages[s.key] ?? 0,
        title: s.label + ': ' + (stages[s.key] ?? 0).toLocaleString(locale),
      }))}
    />
  )
}
