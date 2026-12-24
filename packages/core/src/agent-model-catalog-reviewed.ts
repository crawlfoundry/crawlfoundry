// Operators that store input but do not train on it. The public API says so for
// endpoints without storage only, so these were read by hand on the model pages
// of OpenRouter (openrouter.ai/<model>, data policy of every endpoint). Each
// request also forbids training. An operator that starts to train then refuses.
//
// Add a model only when its page states for the endpoint: no training, and for
// how long input is kept. A base name covers all regions of an operator, so
// every one of them must have been read.
export type ReviewedEndpoints = { days: number; operators: readonly string[] }
export const reviewedEndpoints: Readonly<Record<string, ReviewedEndpoints>> = {
  // Read on 23 December 2026. Google and Azure state no period for Opus 5.6.
  'anthropic/claude-opus-5.6': { days: 30, operators: ['anthropic', 'claude-on-aws', 'amazon-bedrock'] },
  'anthropic/claude-fable-5.2': {
    days: 30,
    operators: ['anthropic', 'amazon-bedrock', 'azure', 'google-vertex/global'],
  },
}
