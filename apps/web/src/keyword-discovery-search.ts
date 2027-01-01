import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  liveMinimum,
  runLimits,
  type DiscoveryLanguage,
  type RunSummary,
} from '@crawlfoundry/contracts/keyword-discovery'
import { readSeeds, regionOptions } from '@crawlfoundry/contracts/research'
import { Preferences } from '@crawlfoundry/contracts/settings'
import { usePage } from './context.ts'
import { useRefresh, useResearchOpen, useStarts, type Discovery } from './keyword-discovery-data.ts'
import { useSiteOptions } from './site-options.ts'

type Region = { market: Preferences['market']; language: DiscoveryLanguage }
const regionValue = (r: Region) => r.market + ':' + r.language
const parts = (value: string) => value.split(/[,\n;]/)

// The line that starts a research: its terms with suggestions, the country and the start itself.
// The keyword research and the questions of AI visibility use the same one.
export function useSeedSearch(
  discovery: Discovery,
  run: RunSummary | undefined,
  open: (number: number) => void,
) {
  const { t, locale, site, filterText } = usePage()
  const options = useSiteOptions()
  const refresh = useRefresh(discovery)
  const [text, setText] = useState(run ? run.seeds.join(', ') : filterText)
  const [typed, setTyped] = useState(false)
  const [region, setRegion] = useState<Region>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const chosen: Region = region ??
    (run ? { market: run.market, language: run.language } : undefined) ?? {
      market: options.data?.market ?? 'DE',
      language: options.data?.language ?? 'de',
    }
  const regions = regionOptions(Preferences.shape.market.options)
  if (!regions.some((r) => regionValue(r) === regionValue(chosen))) regions.unshift(chosen)
  const names = new Intl.DisplayNames(locale, { type: 'region' })
  const languages = new Intl.DisplayNames(locale, { type: 'language' })
  const last = parts(text).at(-1)?.trim() ?? ''
  const [phrase, setPhrase] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setPhrase(typed ? last : ''), 280)
    return () => clearTimeout(timer)
  }, [last, typed])
  const live = useQuery({
    queryKey: [...discovery.scope, 'suggest', phrase, chosen.market, chosen.language],
    queryFn: ({ signal }) =>
      discovery.api.suggest({ phrase, market: chosen.market, language: chosen.language }, signal),
    enabled: site.canStart && phrase.length <= 180 && [...phrase].length >= liveMinimum,
    retry: false,
    staleTime: 60000,
  })
  // Search Console queries of the website come first, then Google suggestions.
  const starts = useStarts(discovery, site.canStart, chosen)
  const own = [...(starts.data?.top ?? []), ...(starts.data?.near ?? [])]
    .map((q) => q.phrase)
    .filter((p, i, all) => all.indexOf(p) === i)
  const typedLast = last.toLowerCase()
  const known = typedLast
    ? own.filter((p) => p.toLowerCase().includes(typedLast) && p.toLowerCase() !== typedLast).slice(0, 3)
    : []
  const suggestions = [
    ...known,
    ...(live.data?.suggestions.filter((s) => s.toLowerCase() !== typedLast && !known.includes(s)) ?? []),
  ]
  const mounted = useResearchOpen()
  function input(value: string) {
    const overlong = parts(value).filter((part) => part.trim().length > 180).length
    if (overlong) return { warning: t('kdSeedLength', { count: overlong }) }
    const seeds = readSeeds(value)
    if (seeds.length > runLimits.seeds) return { warning: t('kdSeedCount', { limit: runLimits.seeds }) }
    return { seeds }
  }
  const current = input(text)
  async function submit(value: string) {
    const { seeds } = value === text ? current : input(value)
    if (!seeds?.length || busy || !site.canStart) return
    setBusy(true)
    setError(undefined)
    try {
      const created = await discovery.api.create({
        seeds,
        market: chosen.market,
        language: chosen.language,
      })
      if (mounted.current) open(created.number)
      else refresh()
    } catch (failure) {
      if (mounted.current) setError(failure)
    } finally {
      if (mounted.current) setBusy(false)
    }
  }
  // Takes a whole text, such as a broader term, and starts with it.
  const search = (value = text) => {
    setText(value)
    setTyped(false)
    submit(value).catch(() => undefined)
  }
  return {
    ...{ text, busy, error, suggestions, own, search, chosen },
    type: (value: string) => {
      setText(value)
      setTyped(true)
    },
    // A suggestion takes the place of the term being typed.
    pick: (value: string) => {
      const terms = parts(text)
      terms[terms.length - 1] = (terms.length > 1 ? ' ' : '') + value
      search(terms.join(','))
    },
    warning: current.warning,
    ready: site.canStart && !busy && !!current.seeds?.length,
    region: {
      value: regionValue(chosen),
      change: (value: string) => {
        const found = regions.find((r) => regionValue(r) === value)
        if (found) setRegion(found)
      },
      options: regions.map((r) => ({
        value: regionValue(r),
        label: (names.of(r.market) ?? r.market) + ' · ' + (languages.of(r.language) ?? r.language),
      })),
    },
  }
}
export type SeedSearch = ReturnType<typeof useSeedSearch>
