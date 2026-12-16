import { FeatureState, featureKeys, type SerpFeatures } from '@crawlfoundry/contracts/keywords'
import { Select } from '@crawlfoundry/ui'
import { usePage } from './context.ts'

export const featureNames = { ai: 'doAI', snippet: 'doFeatured', local: 'doLocalPack' } as const
export const stateNames = {
  own: 'rfOwn',
  other: 'rfOther',
  present: 'doFeaturePresent',
  absent: 'doFeatureAbsent',
  unknown: 'doFeatureUnknown',
} as const

export function FeatureValues({ features }: { features: SerpFeatures | undefined }) {
  const { t } = usePage()
  return (
    <div className="kl-tools sub" role="group" aria-label={t('rfTitle')}>
      {featureKeys.map((key) => (
        <span key={key}>
          {t(featureNames[key])} · <strong>{t(stateNames[features?.[key] ?? 'unknown'])}</strong>
        </span>
      ))}
    </div>
  )
}

export function FeatureInputs({
  value,
  change,
}: {
  value: SerpFeatures
  change: (next: SerpFeatures) => void
}) {
  const { t } = usePage()
  const options = FeatureState.options.map((state) => ({ value: state, label: t(stateNames[state]) }))
  return (
    <details>
      <summary>{t('rfTitle')}</summary>
      <div className="stack compact">
        <p className="sub">{t('rfHint')}</p>
        {featureKeys.map((key) => (
          <div className="feature-row split" key={key}>
            <span>{t(featureNames[key])}</span>
            <Select
              label={t(featureNames[key])}
              options={options}
              value={value[key] ?? 'unknown'}
              change={(state) => change({ ...value, [key]: state })}
            />
          </div>
        ))}
      </div>
    </details>
  )
}
