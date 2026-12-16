import { z } from 'zod'

// "present" means that the feature was seen, but ownership could not be established.
export const FeatureState = z.enum(['unknown', 'absent', 'own', 'other', 'present'])
export type FeatureState = z.infer<typeof FeatureState>
export const SerpFeatures = z.strictObject({
  ai: FeatureState.optional(),
  snippet: FeatureState.optional(),
  local: FeatureState.optional(),
})
export type SerpFeatures = z.infer<typeof SerpFeatures>
export const featureKeys = SerpFeatures.keyof().options

export function sameFeatures(a?: SerpFeatures, b?: SerpFeatures) {
  return featureKeys.every((key) => (a?.[key] ?? 'unknown') === (b?.[key] ?? 'unknown'))
}
