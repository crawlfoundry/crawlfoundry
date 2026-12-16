import { useState } from 'react'
import { featureKeys, FeatureState, type SerpFeatures } from '@crawlfoundry/contracts/keywords'
import { Button } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { featureNames, stateNames } from './rank-features-fields.tsx'
import type { Ranking } from './ranking-data.ts'
import { Keyword, RankingList, Reading, SavedResults } from './ranking-evidence.tsx'

export function RankFeatures({ rows }: { rows: Ranking[] }) {
  const { t } = usePage()
  const [selected, select] = useState<{ key: keyof SerpFeatures; state: FeatureState }>()
  const measured = rows.filter(({ position }) => position)
  if (!measured.length) return null
  return (
    <details className="rn-body">
      <summary>
        {t('rfTitle')} · {t('rnSerpCount', { n: measured.length, total: rows.length })}
      </summary>
      <div className="stack compact">
        <p className="sub">
          {t('rfScope')} {t('rfHint')}
        </p>
        {featureKeys.map((key) => {
          const groups = Object.groupBy(
            measured,
            ({ position }) => position?.features?.[key] ?? 'unknown',
          )
          const hits = selected?.key === key && groups[selected.state]
          return (
            <div key={key} role="group" aria-label={t(featureNames[key])}>
              <div className="kl-chips">
                <strong>{t(featureNames[key])}</strong>
                {FeatureState.options.map((state) => {
                  const active = selected?.key === key && selected.state === state
                  const count = groups[state]?.length ?? 0
                  return (
                    <Button
                      key={state}
                      active={active}
                      aria-pressed={active}
                      variant="ghost"
                      disabled={!count}
                      onClick={() => select(active ? undefined : { key, state })}
                    >
                      {t(stateNames[state])} · {count}
                    </Button>
                  )
                })}
              </div>
              {hits && (
                <div className="feature-list rn-terms">
                  <RankingList key={selected.state} rows={hits}>
                    {(visible) =>
                      visible.map((entry) => (
                        <div className="rn-term" key={entry.row.id}>
                          <Keyword entry={entry} />
                          {entry.position && <Reading point={entry.position} />}
                          <SavedResults entry={entry} />
                        </div>
                      ))
                    }
                  </RankingList>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </details>
  )
}
