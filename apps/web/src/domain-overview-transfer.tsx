import { useState } from 'react'
import type { DomainSnapshot } from '@crawlfoundry/contracts/documents'
import type { Market } from '@crawlfoundry/contracts/keywords'
import { Button, Check } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import type { DomainReading } from './domain-overview-data.ts'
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
import { regionParams } from './keyword-region.ts'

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
            openSite(website, submitted.tracked ? '/rankings' : '/datenbank', {
              ...regionParams(submitted),
              // Tracked terms open in the keyword tab of their device, desktop unless mobile.
              ...(submitted.tracked && {
                ansicht: 'keywords',
                device: submitted.device === 'mobile' ? 'mobile' : undefined,
              }),
              kwLocation: submitted.location ?? undefined,
              zeit: search.zeit ?? '30',
            })
          }}
        />
      )}
    </>
  )
}

export function ImportedKeywords({
  snapshot,
  rows,
  caption,
  target,
  picks,
}: {
  snapshot: DomainSnapshot
  rows: DomainReading[]
  caption: string
  target: 3 | 10 | undefined
  picks: KeywordPicks
}) {
  return (
    <>
      {(rows.length > 0 || picks.phrases.length > 0) && (
        <KeywordTransfer
          picks={picks}
          visible={rows.map(({ phrase }) => phrase)}
          market={snapshot.market}
        />
      )}
      <RankingTable
        data={snapshot}
        market={snapshot.market}
        rows={rows}
        caption={caption}
        target={target}
        pick={({ phrase }) => <PickCheck picks={picks} phrase={phrase} />}
      />
    </>
  )
}
