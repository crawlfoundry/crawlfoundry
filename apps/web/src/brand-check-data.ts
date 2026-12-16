import type { Visibility } from '@crawlfoundry/contracts/visibility'
import { latestAnswers, byAssistant, sameModel } from './visibility-data.ts'

export const exampleBrand = 'Alpenrad'
export const isExampleBrand = (name: string) => name.trim().toLowerCase() === exampleBrand.toLowerCase()

// The server filters by brand. Reject inconsistencies rather than cross-joining
// a response from another prompt, site or search after changing the selection.
export function brandReport(data: Visibility, workspaceId: string, brand: string) {
  const name = brand.trim().toLowerCase()
  const questions = new Map(data.questions.map((q) => [q.id, q]))
  if (
    !name ||
    data.workspaceId !== workspaceId ||
    data.questions.some((q) => q.workspaceId !== workspaceId || q.body.brand.toLowerCase() !== name) ||
    data.observations.some(
      (o) => !questions.has(o.prompt) || !Number.isFinite(new Date(o.observedAt).getTime()),
    )
  )
    return null
  const latest = latestAnswers(data.observations)
  const models = byAssistant(latest)
    .map((row) => ({
      ...row,
      evidence: latest.flatMap((answer) => {
        const prompt = questions.get(answer.prompt)
        return prompt && sameModel(answer.model, row.name) ? [{ answer, prompt }] : []
      }),
    }))
    .sort((a, b) => b.mentions / b.total - a.mentions / a.total || a.name.localeCompare(b.name))
  return {
    models,
    prompts: data.questions.length,
    promptTotal: data.total,
    rows: data.observations.length,
    rowTotal: data.observationsTotal,
  }
}
export type BrandReport = NonNullable<ReturnType<typeof brandReport>>
