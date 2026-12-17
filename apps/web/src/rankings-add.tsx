import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, Dialog, Field, Icon, Notice, Segments, Select, TextArea } from '@crawlfoundry/ui'
import {
  importLimit,
  ImportKeywords,
  normalize,
  Phrase,
  type KeywordId,
} from '@crawlfoundry/contracts/keywords'
import { errorLabel } from './api.ts'
import { usePage } from './context.ts'
import { useSiteOptions } from './site-options.ts'
import { priceText, useMeasurePrice, type Depth, type Measure } from './rankings-measure.tsx'
import type { Rankings } from './rankings-data.ts'

type Source = 'type' | 'list'
type Devices = 'desktop' | 'mobile' | 'both'

// Typed phrases, one per line or separated by commas. Invalid ones are skipped.
function phrases(text: string) {
  const seen = new Map<string, string>()
  for (const part of text.split(/[\n,;]/)) {
    const term = Phrase.safeParse(part.trim())
    if (term.success && !seen.has(normalize(term.data))) seen.set(normalize(term.data), term.data)
  }
  return [...seen.values()]
}

// Adding keywords to the tracking: typed or from a saved list, place, device
// and tag on the right, the price of one measurement in the purchase line.
export function AddDialog({ r, measure, close }: { r: Rankings; measure: Measure; close: () => void }) {
  const { t, locale, client, site, generation } = usePage()
  const options = useSiteOptions()
  const queries = useQueryClient()
  const [source, setSource] = useState<Source>('type')
  const [text, setText] = useState('')
  const [list, setList] = useState('')
  const [place, setPlace] = useState('')
  const [devices, setDevices] = useState<Devices>(r.device)
  const [tag, setTag] = useState('')
  // Top 100 is the default of every ranking measurement (MeasureRequest, schedules).
  const [depth, setDepth] = useState<Depth>(10)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<unknown>()
  const lists = useQuery({
    queryKey: ['rankings', generation, site.workspaceId, site.accessRevision, 'lists'],
    queryFn: ({ signal }) => client.keywordLists(signal),
    retry: false,
  })
  const typed = useMemo(() => phrases(text), [text])
  const chosen = lists.data?.lists.find((l) => l.name === list)
  const count = source === 'type' ? typed.length : (chosen?.count ?? 0)
  const targets: ('desktop' | 'mobile')[] = devices === 'both' ? ['desktop', 'mobile'] : [devices]
  const measurements = count * targets.length
  // The server prices new keywords by count: one measurement per choice and the whole line.
  const allowed = measure.allowed
  // Each choice prices the keywords recognized now, nothing without input.
  const counted = measurements ? Math.min(measurements, 10000) : 0
  const each = {
    10: useMeasurePrice(r, counted ? { count: counted, depth: 10 } : undefined, allowed),
    100: useMeasurePrice(r, counted ? { count: counted, depth: 100 } : undefined, allowed),
  }
  const cost = each[depth]
  const one = (d: Depth) => {
    const price = each[d]
    return price && counted
      ? t('rkDepthOption', { depth: d, price: priceText(price, locale, t) })
      : t('rkDepthPlain', { depth: d })
  }
  const deviceText = t(devices === 'both' ? 'rkBoth' : devices === 'mobile' ? 'rkMobile' : 'rkDesktop')
  const placeText = place.trim() || t('rkNational')
  async function submit(andMeasure: boolean) {
    const settings = options.data
    if (!settings || !count) return
    setBusy(true)
    setProblem(undefined)
    try {
      const ids: KeywordId[] = []
      if (source === 'type') {
        for (const device of targets)
          for (let i = 0; i < typed.length; i += importLimit) {
            const result = await client.importKeywords(
              ImportKeywords.parse({
                market: settings.market,
                language: settings.language,
                device,
                location: place.trim() || null,
                engine: 'google',
                source: 'manual',
                list: tag.trim() || null,
                tracked: true,
                maximumCents: 0,
                entries: typed.slice(i, i + importLimit).map((phrase) => ({ phrase, topic: null })),
              }),
            )
            ids.push(...result.ids)
          }
      } else if (chosen) {
        const result = await client.bulkKeywords({
          selection: { kind: 'filter', filter: { list: chosen.name } },
          change: { type: 'track', enabled: true },
        })
        ids.push(...result.ids)
      }
      await queries.invalidateQueries({ queryKey: r.scope })
      close()
      if (andMeasure && ids.length) measure.start.ids(ids, new Map(), depth)
    } catch (error) {
      setProblem(error)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog title={t('rkAddTitle')} close={close} closeLabel={t('close')}>
      <div className="stack rk-add">
        <div className="rk-add-columns">
          <div className="stack compact">
            <Segments
              label={t('rkAddSource')}
              value={source}
              change={setSource}
              options={[
                { value: 'type', label: t('rkAddType') },
                { value: 'list', label: t('rkAddList') },
              ]}
            />
            {source === 'type' ? (
              <>
                <TextArea
                  label={t('rkAddPhrases')}
                  value={text}
                  change={setText}
                  rows={8}
                  placeholder={t('rkAddPlaceholder')}
                />
                <span className="sub">{t('rkAddFound', { count: typed.length })}</span>
              </>
            ) : lists.data?.lists.length ? (
              <Select
                label={t('rkAddList')}
                value={list}
                change={setList}
                options={[
                  { value: '', label: t('rkAddPickList') },
                  ...lists.data.lists.map((l) => ({
                    value: l.name,
                    label: t('rkAddListItem', { name: l.name, count: l.count }),
                  })),
                ]}
              />
            ) : (
              <p className="sub">{t('rkAddNoLists')}</p>
            )}
          </div>
          <div className="stack compact">
            <Field
              type="text"
              label={t('rkPlace')}
              placeholder={t('rkNational')}
              value={place}
              change={setPlace}
              maxLength={64}
              optional
            />
            <div className="stack compact">
              <span className="rk-label">{t('rkDevice')}</span>
              <Segments
                label={t('rkDevice')}
                value={devices}
                change={setDevices}
                options={[
                  { value: 'desktop', label: t('rkDesktop') },
                  { value: 'mobile', label: t('rkMobile') },
                  { value: 'both', label: t('rkBoth') },
                ]}
              />
            </div>
            <div className="stack compact">
              <span className="rk-label">{t('rkDepth')}</span>
              <Segments
                label={t('rkDepth')}
                value={depth === 10 ? '10' : '100'}
                change={(v) => setDepth(v === '10' ? 10 : 100)}
                options={[
                  { value: '10', label: one(10) },
                  { value: '100', label: one(100) },
                ]}
              />
            </div>
            <Field
              type="text"
              label={t('rkTags')}
              placeholder={t('rkTagHint')}
              value={tag}
              change={setTag}
              maxLength={80}
              optional
            />
          </div>
        </div>
        <div className="kd-order">
          <span className="tile teal">
            <Icon name="trend" />
          </span>
          <div>
            <strong>{t('rkAddLine', { count })}</strong>
            <span className="sub">
              {deviceText} · {placeText} · {t('rkDepthPlain', { depth })}
              {targets.length > 1 ? ' · ' + t('rkAddRuns', { count: measurements }) : ''}
            </span>
          </div>
          <span className="rk-k4-price">
            <b className="kd-price">{cost === undefined ? '–' : priceText(cost, locale, t)}</b>
            <small className="sub">
              {cost?.about ? t('rkOperatorPerMeasurement') : t('rkPerMeasurement')}
            </small>
          </span>
        </div>
        {problem !== undefined && <Notice tone="red" alert title={t(errorLabel(problem))} />}
        <div className="actions end">
          <Button onClick={close}>{t('cancel')}</Button>
          <Button
            disabled={!count || busy || !options.data}
            onClick={() => {
              submit(false).catch(() => undefined)
            }}
          >
            {t('rkTrackOnly')}
          </Button>
          {measure.allowed && (
            <Button
              variant="primary"
              icon={busy ? 'loading' : 'refresh'}
              disabled={!count || busy || !options.data}
              onClick={() => {
                submit(true).catch(() => undefined)
              }}
            >
              {cost === undefined
                ? t('rkTrackMeasure')
                : t('rkTrackMeasureFor', { price: priceText(cost, locale, t) })}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  )
}
