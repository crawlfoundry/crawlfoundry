import { useRef, useState, type ReactNode } from 'react'
import { Button, CardEmpty, ChipInput, Dialog, Layers, Loading, Segments } from '@crawlfoundry/ui'
import { sameName, spellingLimit } from '@crawlfoundry/contracts/visibility'
import type { NamedRivals, OwnBrand } from '@crawlfoundry/contracts/visibility-export'
import type { VisibilitySummary } from '@crawlfoundry/contracts/visibility-summary'
import { useRivalStep } from './citations-parts.tsx'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { useCommand } from './feature-state.tsx'
import { Paged } from './paged.tsx'
import { useReload, useSpellings } from './visibility-topics-query.ts'

export type SpellingTab = 'own' | 'rivals'
type Rival = NamedRivals['items'][number]

// How answers write the own brand and the competitors. Both halves share one height.
export function Spellings({
  tab,
  change,
  data,
  close,
  done,
}: {
  tab: SpellingTab
  change: (tab: SpellingTab) => void
  data: Pick<VisibilitySummary['share'], 'reason' | 'offer'>
  close: () => void
  done: (text: string) => void
}) {
  const { t, site } = usePage()
  const { brand, rivals } = useSpellings()
  // A competitor of several markets is one brand and takes the same names everywhere.
  const items = (rivals.data?.items ?? []).filter(
    (row, at, all) => all.findIndex((other) => other.domain === row.domain) === at,
  )
  const problem = [brand, rivals].find((query) => query.isError)
  const [busy, setBusy] = useState(false)
  return (
    <Dialog
      title={t('ktSpell')}
      closeLabel={t('close')}
      close={() => {
        if (!busy) close()
      }}
      actions={
        <Segments<SpellingTab>
          label={t('ktSpell')}
          value={tab}
          options={[
            { value: 'own', label: t('ktSpellOwn') },
            {
              value: 'rivals',
              label: t('ktSpellRivals') + (items.length ? ' ' + items.length : ''),
            },
          ]}
          change={change}
        />
      }
    >
      {problem ? (
        <div className="kt-dialog">
          <div className="kt-spell">
            <LoadProblem query={problem} />
          </div>
        </div>
      ) : brand.data && rivals.data ? (
        <Editor
          key={site.workspaceId}
          tab={tab}
          brand={brand.data}
          rivals={items}
          data={data}
          busy={setBusy}
          close={close}
          done={done}
        />
      ) : (
        <div className="kt-dialog">
          <div className="kt-spell">
            <Loading label={t('loading')} />
          </div>
        </div>
      )}
    </Dialog>
  )
}

const equal = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((name, at) => name === b[at])

function Names({
  label,
  items,
  change,
  limit = spellingLimit,
  keepOne = false,
  disabled,
}: {
  label: string
  items: readonly string[]
  change: (items: string[]) => void
  limit?: number
  keepOne?: boolean
  disabled: boolean
}) {
  const { t } = usePage()
  const [text, write] = useState('')
  const [added, add] = useState<number>()
  return (
    <Paged items={items} most={8} at={added}>
      {(shown) => (
        <ChipInput
          type="text"
          items={[...shown]}
          label={label}
          value={text}
          keepOne={keepOne && items.length < 2}
          open={!disabled && items.length < limit}
          removeLabel={(name) => t('ktSpellDrop', { name })}
          remove={(name) => {
            if (!disabled) change(items.filter((other) => other !== name))
          }}
          change={write}
          commit={() => {
            const name = text.trim()
            write('')
            if (!name || items.some((other) => sameName(other, name))) return
            change([...items, name])
            add(items.length)
          }}
        />
      )}
    </Paged>
  )
}

function Editor({
  tab,
  brand,
  rivals,
  data,
  busy,
  close,
  done,
}: {
  tab: SpellingTab
  brand: OwnBrand
  rivals: Rival[]
  data: Pick<VisibilitySummary['share'], 'reason' | 'offer'>
  busy: (value: boolean) => void
  close: () => void
  done: (text: string) => void
}) {
  const { t, locale, site, client } = usePage()
  const reload = useReload()
  const { run, pending, problem } = useCommand('spellings')
  const [names, setNames] = useState<string[]>(brand.names)
  const [excludes, setExcludes] = useState<string[]>(brand.excludes)
  const [others, setOthers] = useState<ReadonlyMap<string, string[]>>(new Map())
  const [rival, choose] = useState(rivals[0]?.id ?? '')
  // What is stored already when a later step fails is not sent twice.
  const stored = useRef(new Set<string>())
  const locked = pending || !site.canStart
  const found = brand.brands.filter(
    (row) => !row.known && !names.some((name) => sameName(name, row.brand)),
  )
  const own = !equal(names, brand.names) || !equal(excludes, brand.excludes)
  const changed = rivals.flatMap((row) => {
    const next = others.get(row.id)
    return next?.length && !equal(next, row.names)
      ? [{ id: row.id, version: row.version, names: next }]
      : []
  })
  const save = () => {
    busy(true)
    run(
      async () => {
        try {
          if (own && !stored.current.has('own')) {
            await client.saveOwnBrand({ version: brand.version, names, excludes })
            stored.current.add('own')
          }
          for (const rival of changed) {
            if (stored.current.has(rival.id)) continue
            await client.nameRival(rival)
            stored.current.add(rival.id)
          }
          return await client.ownBrand(new AbortController().signal)
        } finally {
          busy(false)
        }
      },
      ({ waiting }) => {
        reload()
        done(waiting ? t('ktSpellCounting', { count: waiting }) : t('ktSpellSaved'))
      },
    )
  }
  return (
    <div className="kt-dialog">
      <div className="kt-spell">
        {/* Both halves and the names of every competitor keep their room, so the window never
            changes its size. */}
        <Layers
          at={tab}
          of={[
            {
              key: 'own',
              node: (
                <div className="kt-half">
                  <Block title={t('ktSpellNames')}>
                    <Names label={t('ktSpellAdd')} items={names} change={setNames} disabled={locked} />
                    {!!found.length && !locked && names.length < spellingLimit && (
                      <div className="kt-found">
                        <span className="sub">{t('ktSpellFound')}</span>
                        {found.slice(0, 6).map((row) => (
                          <Button
                            key={row.brand}
                            icon="plus"
                            className="kt-suggest"
                            onClick={() => setNames([...names, row.brand])}
                          >
                            <bdi>{row.brand}</bdi>
                            <span className="sub">{t('ktQuestions', { count: row.questions })}</span>
                          </Button>
                        ))}
                      </div>
                    )}
                  </Block>
                  <Block title={t('ktSpellNot')}>
                    <Names
                      label={t('ktSpellNotAdd')}
                      items={excludes}
                      change={setExcludes}
                      disabled={locked}
                    />
                  </Block>
                </div>
              ),
            },
            {
              key: 'rivals',
              node: rivals.length ? (
                <div className="kt-rivals">
                  <Paged items={rivals} most={7}>
                    {(shown) => (
                      <ul aria-label={t('ktSpellRivals')}>
                        {shown.map((row) => (
                          <li key={row.id}>
                            <Button
                              variant="ghost"
                              aria-pressed={row.id === rival}
                              onClick={() => choose(row.id)}
                            >
                              <bdi title={row.domain}>{row.domain}</bdi>
                              <span className="sub">
                                {(others.get(row.id) ?? row.names).length.toLocaleString(locale)}
                              </span>
                            </Button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </Paged>
                  <Layers
                    at={rival}
                    of={rivals.map((row) => ({
                      key: row.id,
                      node: (
                        <Block title={t('ktSpellOf', { name: row.domain })}>
                          <Names
                            label={t('ktSpellAdd')}
                            items={others.get(row.id) ?? row.names}
                            limit={spellingLimit + 1}
                            keepOne
                            disabled={locked}
                            change={(next) => setOthers(new Map(others).set(row.id, next))}
                          />
                          <p className="sub">{t('ktSpellFirst')}</p>
                        </Block>
                      ),
                    }))}
                  />
                </div>
              ) : (
                <NoRivals data={data} />
              ),
            },
          ]}
        />
      </div>
      {problem}
      <div className="kt-dialog-foot">
        <span className="sub">{t('ktSpellNote')}</span>
        <Button disabled={pending} onClick={close}>
          {t('cancel')}
        </Button>
        {site.canStart && (
          <Button
            variant="primary"
            icon={pending ? 'loading' : undefined}
            disabled={pending || !(own || changed.length)}
            onClick={save}
          >
            {t('ktSpellSave')}
          </Button>
        )}
      </div>
    </div>
  )
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="kt-block" role="group" aria-label={title}>
      <strong>{title}</strong>
      {children}
    </div>
  )
}

function NoRivals({ data }: { data: Pick<VisibilitySummary['share'], 'reason' | 'offer'> }) {
  const { t } = usePage()
  const step = useRivalStep(data)
  return (
    <>
      <CardEmpty text={t('ktSpellNoRivals')} action={step.action} />
      {step.problem}
      {step.dialog}
    </>
  )
}
