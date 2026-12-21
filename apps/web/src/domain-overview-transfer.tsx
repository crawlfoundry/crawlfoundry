import { useMemo, useState } from 'react'
import type { DomainSnapshot } from '@crawlfoundry/contracts/documents'
import type { Market } from '@crawlfoundry/contracts/keywords'
import { Button, Check, Field, Panel, Select } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { keywordGroups, matchesTerm, rankProfile } from './domain-overview-data.ts'
import { snapshotRows } from './domain-overview-snapshot-data.ts'
import { Pages } from './documents.tsx'
import {
  hasPick,
  hiddenPicks,
  pickLimit,
  scopedPicks,
  togglePick,
  type Picks,
} from './domain-overview-picks.ts'
import { RankingTable } from './domain-overview-table.tsx'
import { AddKeywords } from './keyword-dialogs.tsx'
import { importedTarget } from './keyword-region.ts'

// The selection outlives filters, searches, groups and pages within one scope.
export function usePicks(scope: string) {
  const [state, set] = useState<Picks>({ scope, phrases: [] })
  const phrases = scopedPicks(state, scope)
  return {
    phrases,
    toggle: (phrase: string, on: boolean) => set({ scope, phrases: togglePick(phrases, phrase, on) }),
    clear: () => set({ scope, phrases: [] }),
  }
}
export type KeywordPicks = ReturnType<typeof usePicks>

export function PickCheck({ picks, phrase }: { picks: KeywordPicks; phrase: string }) {
  const { t } = usePage()
  const checked = hasPick(picks.phrases, phrase)
  return (
    <Check
      hiddenLabel
      label={t('kwPick', { item: phrase })}
      checked={checked}
      disabled={!checked && picks.phrases.length >= pickLimit}
      change={(on) => picks.toggle(phrase, on)}
    />
  )
}

// Copies only the chosen terms into the existing keyword dialog of this website.
// The dialog shows the market and the tracking choice before anything is saved. Nothing is bought.
export function KeywordTransfer({
  picks,
  visible,
  market,
}: {
  picks: KeywordPicks
  visible: readonly string[]
  market: Market
}) {
  const { t, site, openSite, search } = usePage()
  const [review, show] = useState(false)
  const count = picks.phrases.length
  const hidden = hiddenPicks(picks.phrases, visible)
  return (
    <>
      <div className="feature-toolbar">
        <div className="stack compact" aria-live="polite">
          {count ? (
            <>
              <strong>
                {t('doPicked', { count, limit: pickLimit })}
                {hidden > 0 && ' · ' + t('doPickedHidden', { n: hidden })}
              </strong>
              <span className="sub">{t(count >= pickLimit ? 'doPickFull' : 'doTrackingConsent')}</span>
            </>
          ) : (
            <span className="sub">{t('doChoose', { limit: pickLimit, domain: site.domain })}</span>
          )}
        </div>
        <div className="feature-row">
          {count > 0 && (
            <Button variant="ghost" icon="close" onClick={picks.clear}>
              {t('kwClear')}
            </Button>
          )}
          <Button icon="plus" disabled={!count} onClick={() => show(true)}>
            {t('doTransfer', { count })}
          </Button>
        </div>
      </div>
      {review && (
        <AddKeywords
          initial={[...picks.phrases]}
          origin="domains"
          preset={market}
          tracked={false}
          close={() => show(false)}
          done={(website, _result, submitted) => {
            show(false)
            picks.clear()
            openSite(
              website,
              submitted.tracked ? '/rankings' : '/datenbank',
              importedTarget(submitted, search.zeit),
            )
          }}
        />
      )}
    </>
  )
}

export function ImportedKeywords({
  snapshot,
  previous,
}: {
  snapshot: DomainSnapshot
  previous: DomainSnapshot | null
}) {
  const { t, site, search } = usePage()
  const picks = usePicks(search.marketDoc ?? '')
  const allowed = site.canStart && site.modules?.includes('keywords')
  const [group, select] = useState('all')
  const [text, find] = useState('')
  const [page, go] = useState(1)
  const groups = useMemo(() => {
    const rows = snapshotRows(snapshot, previous, 'organic')
    return keywordGroups(rankProfile(rows, rows.filter((r) => r.movement !== null).length), t)
  }, [snapshot, previous, t])
  const entries = groups.find((g) => g.id === group)?.rows ?? []
  const rows = text ? entries.filter((r) => matchesTerm(r, text)) : entries
  const limit = 50
  const pageRows = rows.slice((page - 1) * limit, page * limit)
  return (
    <Panel className="table-panel ov-board do-view" title={t('rankings')}>
      <div className="feature-toolbar">
        <Field
          type="search"
          label={t('doFind')}
          value={text}
          change={(v) => {
            find(v)
            go(1)
          }}
          maxLength={180}
        />
        <Select
          label={t('doGroup')}
          value={group}
          options={groups.map(({ id, label }) => ({ value: id, label }))}
          change={(v) => {
            select(v)
            go(1)
          }}
        />
        <span className="sub">{t('doMatches', { n: rows.length, total: snapshot.rows.length })}</span>
        <Pages page={page} total={rows.length} limit={limit} change={go} />
      </div>
      {allowed && (rows.length > 0 || picks.phrases.length > 0) && (
        <KeywordTransfer
          picks={picks}
          visible={pageRows.map(({ phrase }) => phrase)}
          market={snapshot.market}
        />
      )}
      <RankingTable
        data={snapshot}
        market={snapshot.market}
        rows={pageRows}
        caption={t('rankings')}
        target={group === 'top3' ? 3 : group === 'top10' ? 10 : undefined}
        {...(allowed && { pick: ({ phrase }) => <PickCheck picks={picks} phrase={phrase} /> })}
      />
    </Panel>
  )
}
