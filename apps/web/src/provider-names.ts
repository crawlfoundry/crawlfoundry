import type { VisibilityProvider } from '@crawlfoundry/contracts/visibility'

const names: Record<VisibilityProvider, string> = {
  openai: 'ChatGPT',
  gemini: 'Gemini',
  perplexity: 'Perplexity',
  anthropic: 'Claude',
  openrouter: 'OpenRouter',
  google_ai_overview: 'Google AI Overview',
  google_ai_mode: 'Google AI Mode',
  chatgpt_app: 'ChatGPT-App',
  gemini_app: 'Gemini-App',
  local: 'Ollama',
}
export const providerName = (provider: VisibilityProvider) => names[provider]
