import type { VisibilityProvider } from './visibility.ts'

// The assistants as people know them, in the app, in reports and for programs.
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
