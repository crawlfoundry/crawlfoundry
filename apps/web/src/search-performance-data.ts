import { searchTypes } from './analytics-labels.ts'
import { appearances, readableCode } from './search-dimensions-data.ts'
import type { Translate, Locale } from './messages.ts'
import { previousAccount } from './source-measurement.ts'
import type { GoogleReport, SearchGroup, SavedPeriod } from '@crawlfoundry/contracts/monitoring'
import type { Connection, SourceState, PeriodSelection } from '@crawlfoundry/contracts/sources'
import { opportunity } from './analytics-data.ts'
import { comparison, searchEntry, sortEntries, type SearchEntry } from './monitor-report-data.ts'

export type Group = SearchGroup | 'queryPage'
export type Pivot = { field: 'query' | 'page'; value: string }
export type SearchRow = SearchEntry & { id: string; query?: string; page?: string }
export type Focus = 'all' | 'near' | 'lowCtr' | 'growth' | 'decline' | 'overlap'
export const bands = ['top', 'first', 'second', 'beyond', 'unranked'] as const
export type Band = (typeof bands)[number] | 'all'

// Search Console uses ISO 3166 alpha-3. Intl.DisplayNames requires alpha-2.
const regions = new Map(
  `
abwAW afgAF agoAO aiaAI alaAX albAL andAD areAE argAR armAM asmAS ataAQ atfTF atgAG ausAU
autAT azeAZ bdiBI belBE benBJ besBQ bfaBF bgdBD bgrBG bhrBH bhsBS bihBA blmBL blrBY blzBZ
bmuBM bolBO braBR brbBB brnBN btnBT bvtBV bwaBW cafCF canCA cckCC cheCH chlCL chnCN civCI
cmrCM codCD cogCG cokCK colCO comKM cpvCV criCR cubCU cuwCW cxrCX cymKY cypCY czeCZ deuDE
djiDJ dmaDM dnkDK domDO dzaDZ ecuEC egyEG eriER eshEH espES estEE ethET finFI fjiFJ flkFK
fraFR froFO fsmFM gabGA gbrGB geoGE ggyGG ghaGH gibGI ginGN glpGP gmbGM gnbGW gnqGQ grcGR
grdGD grlGL gtmGT gufGF gumGU guyGY hkgHK hmdHM hndHN hrvHR htiHT hunHU idnID imnIM indIN
iotIO irlIE irnIR irqIQ islIS isrIL itaIT jamJM jeyJE jorJO jpnJP kazKZ kenKE kgzKG khmKH
kirKI knaKN korKR kwtKW laoLA lbnLB lbrLR lbyLY lcaLC lieLI lkaLK lsoLS ltuLT luxLU lvaLV
macMO mafMF marMA mcoMC mdaMD mdgMG mdvMV mexMX mhlMH mkdMK mliML mltMT mmrMM mneME mngMN
mnpMP mozMZ mrtMR msrMS mtqMQ musMU mwiMW mysMY mytYT namNA nclNC nerNE nfkNF ngaNG nicNI
niuNU nldNL norNO nplNP nruNR nzlNZ omnOM pakPK panPA pcnPN perPE phlPH plwPW pngPG polPL
priPR prkKP prtPT pryPY psePS pyfPF qatQA reuRE rouRO rusRU rwaRW sauSA sdnSD senSN sgpSG
sgsGS shnSH sjmSJ slbSB sleSL slvSV smrSM somSO spmPM srbRS ssdSS stpST surSR svkSK svnSI
sweSE swzSZ sxmSX sycSC syrSY tcaTC tcdTD tgoTG thaTH tjkTJ tklTK tkmTM tlsTL tonTO ttoTT
tunTN turTR tuvTV twnTW tzaTZ ugaUG ukrUA umiUM uryUY usaUS uzbUZ vatVA vctVC venVE vgbVG
virVI vnmVN vutVU wlfWF wsmWS xkkXK yemYE zafZA zmbZM zweZW
`
    .trim()
    .split(/\s+/)
    .map((code) => [code.slice(0, 3), code.slice(3)]),
)

export function localizeRows(rows: SearchRow[], group: Group, locale: Locale, t: Translate) {
  if (group === 'query' || group === 'page' || group === 'queryPage') return rows
  const names =
    group === 'country' ? new Intl.DisplayNames(locale, { type: 'region', fallback: 'none' }) : undefined
  function label(raw: string) {
    if (names) {
      const code = regions.get(raw.toLowerCase())
      if (code) return names.of(code) ?? raw
    }
    if (group === 'device') {
      if (raw === 'MOBILE') return t('vsMobile')
      if (raw === 'TABLET') return 'Tablet'
      if (raw === 'DESKTOP') return 'Desktop'
    }
    if (group === 'type' && Object.hasOwn(searchTypes, raw))
      return t(searchTypes[raw as keyof typeof searchTypes])
    if (group === 'appearance')
      return Object.hasOwn(appearances, raw)
        ? t(appearances[raw as keyof typeof appearances])
        : readableCode(raw)
    return raw
  }
  return rows.map((row) => ({ ...row, name: label(row.name) }))
}

export function positionBand(position: number | null) {
  if (position === null) return 'unranked'
  return position <= 3 ? 'top' : position <= 10 ? 'first' : position <= 20 ? 'second' : 'beyond'
}

// Distinct page impressions for a query establish overlap, never lost clicks.
export function overlappingQueries(data: GoogleReport) {
  const first = new Map<string, string>()
  const multiple = new Set<string>()
  for (const { name, page, impressions } of data.queryPages ?? []) {
    if (!impressions) continue
    const seen = first.get(name)
    if (seen && seen !== page) multiple.add(name)
    else first.set(name, page)
  }
  return multiple
}

export function searchRows(data: GoogleReport, group: Group, pivot?: Pivot): SearchRow[] {
  const prior = comparison(data)
  if (group !== 'queryPage') {
    return (data.groups[group] ?? []).map((row) => ({
      ...searchEntry(prior ? row : { ...row, previous: null }),
      id: row.name,
      ...(group === 'page' ? { page: row.name } : group === 'query' ? { query: row.name } : {}),
    }))
  }
  // An exact joint row is the only evidence for a query-page association.
  // Never combine individual rankings or distribute their totals across pages.
  return (data.queryPages ?? [])
    .filter((row) => !pivot || (pivot.field === 'query' ? row.name : row.page) === pivot.value)
    .map((row) => ({
      ...searchEntry(prior ? row : { ...row, previous: null }),
      id: JSON.stringify([row.name, row.page]),
      query: row.name,
      page: row.page,
      name: pivot?.field === 'query' ? row.page : row.name,
    }))
}

// A row number is meaningful only in the report that was displayed. Sorting
// or filtering a table must not change its provider filter.
export function searchSelection(
  data: GoogleReport,
  source: Connection | undefined,
  row: SearchRow,
  saved?: SavedPeriod,
): PeriodSelection | undefined {
  if (
    !source?.fetchedAt ||
    source.restored ||
    previousAccount(source) ||
    source.snapshot?.kind !== 'search' ||
    (saved ? source.snapshot.current.period.to !== data.current.period.to : source.snapshot !== data) ||
    source.provider !== 'gsc'
  )
    return
  const { query, page } = row
  if (!query && !page) return
  const group = query && page ? 'queryPage' : query ? 'query' : 'page'
  const index =
    group === 'queryPage'
      ? data.queryPages?.findIndex((pair) => pair.name === query && pair.page === page)
      : data.groups[group]?.findIndex((entry) => entry.name === (query ?? page))
  if (index === undefined || index < 0) return
  return { group, index, snapshotAt: source.fetchedAt, ...(saved ? { saved } : {}) }
}

export function matchesFocus(row: SearchRow, focus: Focus, overlap: Set<string>) {
  switch (focus) {
    case 'all':
      return true
    case 'near':
      return row.position !== null && row.position >= 8 && row.position <= 20
    case 'lowCtr':
      return opportunity(row) === 'lowCtr'
    case 'growth':
      return row.prior !== null && row.clicks > row.prior.clicks
    case 'decline':
      return row.prior !== null && row.clicks < row.prior.clicks
    case 'overlap':
      return !!row.query && row.impressions > 0 && overlap.has(row.query)
  }
}

export function selectRows(
  rows: SearchRow[],
  overlap: Set<string>,
  filters: { text: string; focus: Focus; band: Band },
  order: { column: string; descending: boolean },
  locale: string,
  pivot?: Pivot,
) {
  const needle = filters.text.trim().toLocaleLowerCase(locale)
  const counts = { top: 0, first: 0, second: 0, beyond: 0, unranked: 0, all: 0 }
  const matches = rows.filter((row) => {
    if (
      needle &&
      !row.name.toLocaleLowerCase(locale).includes(needle) &&
      (row.query || row.page || !row.id.toLocaleLowerCase(locale).includes(needle)) &&
      (pivot || !row.page?.toLocaleLowerCase(locale).includes(needle))
    )
      return false
    if (!matchesFocus(row, filters.focus, overlap)) return false
    const band = positionBand(row.position)
    counts[band]++
    counts.all++
    return filters.band === 'all' || filters.band === band
  })
  return { counts, list: sortEntries(matches, order, locale) }
}

// A download must still refer to the displayed grant, source and snapshot.
// Reading the stored source rechecks access without starting a Google refresh.
export function sameSearchReport(current: SourceState, workspaceId: string, shown: Connection) {
  const fresh = current.source
  return (
    current.workspaceId === workspaceId &&
    current.feature === 'googleSearch' &&
    fresh?.provider === 'gsc' &&
    shown.provider === 'gsc' &&
    fresh.id === shown.id &&
    fresh.target === shown.target &&
    fresh.createdAt === shown.createdAt &&
    fresh.fetchedAt === shown.fetchedAt &&
    fresh.restored === shown.restored &&
    fresh.snapshot?.kind === 'search' &&
    JSON.stringify(fresh.snapshot) === JSON.stringify(shown.snapshot)
  )
}
