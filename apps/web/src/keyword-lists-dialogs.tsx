import { useDeferredValue, useRef, useState } from 'react'
import { Button, Dialog, Field, Icon, Segments, StepDialog, Table } from '@crawlfoundry/ui'
import {
  ListIcon,
  ListName,
  LookColor,
  type KeywordList,
  type ListRules,
} from '@crawlfoundry/contracts/keywords'
import { RequestError } from './api.ts'
import { managesSite } from './automation-api.ts'
import { usePage } from './context.ts'
import { useCommand, useSiteQuery } from './feature-state.tsx'
import { compact } from './keyword-library-rail.tsx'
import { DifficultyBar } from './keyword-library-table.tsx'
import { RuleBuilder, compileDraftRules, toDraftRules, type DraftRules } from './keyword-lists-rules.tsx'
import { Paged } from './paged.tsx'
import { useNarrow } from './window-frame.tsx'
import { useBinned } from './trash-api.ts'

export function useKeywordLists(enabled = true) {
  const { client, site } = usePage()
  return useSiteQuery(
    ['keyword-lists'],
    async (signal) => {
      const res = await client.keywordLists(signal)
      if (res.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
      return res
    },
    enabled,
  )
}
// Count, figures and the largest matches of rules before they are saved.
function usePreview(rules: ListRules | null) {
  const { client, site } = usePage()
  const deferred = useDeferredValue(rules)
  return useSiteQuery(
    ['keyword-list-preview', deferred],
    async (signal) => {
      if (!deferred) throw new Error('no rules')
      const res = await client.previewKeywordList({ rules: deferred }, signal)
      if (res.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
      return res
    },
    !!deferred,
  )
}

export type ListChangeEvent =
  | { kind: 'created'; list: KeywordList }
  | { kind: 'updated'; list: KeywordList; previousName: string }
  | { kind: 'deleted'; name: string }
export type ListStart = {
  mode: 'manual' | 'smart'
  name?: string
  color?: LookColor
  icon?: ListIcon
  rules?: ListRules
}

// Create or edit a list: manual or smart, with name, color, symbol and for a
// smart list its rules and a live preview of what it would contain.
export function ListDialog({
  list,
  start,
  tags,
  close,
  changed,
}: {
  list?: KeywordList | undefined
  start?: ListStart | undefined
  tags: string[]
  close: () => void
  changed: (event: ListChangeEvent) => void
}) {
  const { t, client, locale, data: dashboard, site } = usePage()
  const n = (v: number) => v.toLocaleString(locale)
  const command = useCommand('kw-list')
  const binned = useBinned()
  const [mode, setMode] = useState(list?.mode ?? start?.mode ?? 'manual')
  const [name, setName] = useState(list?.name ?? start?.name ?? '')
  const [color, setColor] = useState<LookColor>(list?.color ?? start?.color ?? 'teal')
  const [icon, setIcon] = useState<ListIcon>(
    list?.icon ?? start?.icon ?? (mode === 'smart' ? 'target' : 'list'),
  )
  const [rules, setRules] = useState<DraftRules>(() => toDraftRules(list?.rules ?? start?.rules))
  const [deleting, setDeleting] = useState(false)
  const form = useRef<HTMLDivElement>(null)
  const narrow = useNarrow(form, 400)
  const compiled = mode === 'smart' ? compileDraftRules(rules) : null
  const preview = usePreview(compiled)
  const valid = ListName.safeParse(name.trim()).success && (mode === 'manual' || compiled !== null)
  const data = preview.data
  function submit() {
    if (!valid) return
    const look = { color, icon }
    if (list) {
      const input = {
        ...(name.trim() !== list.name && { name: name.trim() }),
        ...look,
        ...(list.mode === 'smart' && compiled && { rules: compiled }),
      }
      command.run(
        () => client.updateKeywordList(list.id, input),
        (res) => changed({ kind: 'updated', list: res.list, previousName: list.name }),
      )
    } else
      command.run(
        () =>
          client.createKeywordList(
            mode === 'smart' && compiled
              ? { mode: 'smart', name: name.trim(), rules: compiled, ...look }
              : { mode: 'manual', name: name.trim(), ...look },
          ),
        (res) => changed({ kind: 'created', list: res.list }),
      )
  }
  if (deleting && list)
    return (
      <Dialog
        title={t('klListDelete')}
        closeLabel={t('close')}
        close={() => setDeleting(false)}
        dismissible
      >
        <div className="stack">
          <p>{t('klListDeleteConfirm', { name: list.name })}</p>
          {command.problem}
          <div className="actions end">
            <Button onClick={() => setDeleting(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              icon="trash"
              disabled={command.pending}
              onClick={() =>
                command.run(
                  () => client.deleteKeywordList(list.id),
                  () => {
                    binned({ kind: 'keywords.list', items: [list.id], name: list.name })
                    changed({ kind: 'deleted', name: list.name })
                  },
                )
              }
            >
              {t('klListDelete')}
            </Button>
          </div>
        </div>
      </Dialog>
    )
  function renderPreview() {
    return (
      <aside className="kld-preview" aria-live="polite">
        <header>
          <span className={'kr-icon look-' + color}>
            <Icon name={icon} />
          </span>
          <span>
            <b>{name.trim() || t('klSmartList')}</b>
            <span className="sub">{t('klSmartHint')}</span>
          </span>
          <strong>{data ? n(data.count) : '–'}</strong>
        </header>
        <dl className="kld-figures">
          <div>
            <dt>{t('klVolume')}</dt>
            <dd>{data?.figures.withVolume ? compact(data.figures.volume, locale) : '–'}</dd>
          </div>
          <div>
            <dt>{t('klAvgDifficulty')}</dt>
            <dd>{data?.figures.difficulty == null ? '–' : n(Math.round(data.figures.difficulty))}</dd>
          </div>
          <div>
            <dt>{t('klTopTen')}</dt>
            <dd>{data ? n(data.figures.topTen) : '–'}</dd>
          </div>
        </dl>
        {data && data.count > 0 && (
          <p className="sub">
            {t('klCoverage', { count: n(data.figures.withVolume), total: n(data.count) })}
          </p>
        )}
        <h4 className="sub">{t('klFirstMatches')}</h4>
        {!compiled ? (
          <p className="sub">{t('klRuleSmartEmpty')}</p>
        ) : data && data.items.length === 0 ? (
          <p className="sub">{t('klNoMatches')}</p>
        ) : (
          <Paged items={data?.items ?? []} most={5} of="">
            {(shown) => (
              <div className="kld-matches">
                <Table caption={t('klFirstMatches')}>
                  <tbody>
                    {shown.map((item) => (
                      <tr key={item.id}>
                        <th scope="row">{item.phrase}</th>
                        <td className="num">{item.volume == null ? '–' : n(item.volume)}</td>
                        <td>
                          <DifficultyBar value={item.difficulty} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </div>
            )}
          </Paged>
        )}
      </aside>
    )
  }

  const named = ListName.safeParse(name.trim()).success
  return (
    <StepDialog
      title={t(list ? 'klListEdit' : 'klCreateList')}
      closeLabel={t('close')}
      close={close}
      busy={command.pending}
      wide={mode === 'smart'}
      steps={[
        {
          id: 'name',
          label: t('klListName'),
          ready: named,
          content: (
            <div className="kld-form" ref={form}>
              {!list && (
                <Segments
                  label={t('klListMode')}
                  value={mode}
                  change={(next) => {
                    setMode(next)
                    if (next === 'smart' && icon === 'list') setIcon('target')
                  }}
                  options={[
                    { value: 'manual', label: t('klManualList'), icon: 'list' },
                    { value: 'smart', label: t('klSmartList'), icon: 'target' },
                  ]}
                />
              )}
              <Field type="text" label={t('klListName')} value={name} maxLength={80} change={setName} />
              <fieldset className="kld-colors">
                <legend>{t('klColor')}</legend>
                {LookColor.options.map((c) => (
                  <Button
                    variant="ghost"
                    key={c}
                    className={'kld-swatch look-' + c}
                    aria-pressed={color === c}
                    aria-label={t('klColorNamed', { color: t(colorKey[c]) })}
                    onClick={() => setColor(c)}
                  />
                ))}
              </fieldset>
              <fieldset className="kld-icons">
                <legend>{t('klSymbol')}</legend>
                {ListIcon.options.map((i) => (
                  <Button
                    variant="ghost"
                    key={i}
                    aria-pressed={icon === i}
                    aria-label={i}
                    title={i}
                    onClick={() => setIcon(i)}
                  >
                    <Icon name={i} />
                  </Button>
                ))}
              </fieldset>
              {list && managesSite(dashboard, site) && (
                <Button
                  variant="ghost"
                  icon="trash"
                  className="kld-delete"
                  onClick={() => setDeleting(true)}
                >
                  {t('klListDelete')}
                </Button>
              )}
              {mode === 'manual' && command.problem}
            </div>
          ),
        },
        ...(mode === 'smart'
          ? [
              {
                id: 'rules',
                label: t('klRules'),
                content: (
                  <>
                    <div className="kld-smart">
                      <RuleBuilder
                        value={rules}
                        change={setRules}
                        tags={tags}
                        disabled={command.pending}
                      />
                      {!narrow && renderPreview()}
                    </div>
                    {!narrow && command.problem}
                  </>
                ),
              },
              // Rules and what they find do not fit one below the other.
              ...(narrow
                ? [
                    {
                      id: 'preview',
                      label: t('kwPreview'),
                      content: (
                        <>
                          {renderPreview()}
                          {command.problem}
                        </>
                      ),
                    },
                  ]
                : []),
            ]
          : []),
      ]}
      finish={{
        label: t(list ? 'klListSave' : 'klCreateList'),
        icon: 'done',
        ready: valid,
        run: submit,
      }}
    />
  )
}
export const colorKey = {
  teal: 'klColorTeal',
  green: 'klColorGreen',
  blue: 'klColorBlue',
  purple: 'klColorPurple',
  pink: 'klColorPink',
  red: 'klColorRed',
  amber: 'klColorAmber',
  slate: 'klColorSlate',
} as const satisfies Record<LookColor, string>
