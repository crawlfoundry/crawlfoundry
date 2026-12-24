// AI services that send visitors. Google AI Overviews and AI Mode are missing on
// purpose: their clicks arrive as ordinary Google searches and cannot be told apart.
// `names` are values seen in utm_source and as source names of analytics tools.
export const aiServices = [
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    hosts: ['chatgpt.com', 'chat.openai.com'],
    names: ['chatgpt', 'openai'],
  },
  { id: 'perplexity', name: 'Perplexity', hosts: ['perplexity.ai'], names: ['perplexity'] },
  { id: 'gemini', name: 'Gemini', hosts: ['gemini.google.com'], names: ['gemini', 'google gemini'] },
  {
    id: 'copilot',
    name: 'Copilot',
    hosts: ['copilot.microsoft.com', 'copilot.cloud.microsoft'],
    names: ['copilot', 'microsoft copilot'],
  },
  { id: 'claude', name: 'Claude', hosts: ['claude.ai'], names: ['claude'] },
  { id: 'grok', name: 'Grok', hosts: ['grok.com'], names: ['grok'] },
  { id: 'deepseek', name: 'DeepSeek', hosts: ['chat.deepseek.com'], names: ['deepseek'] },
  { id: 'mistral', name: 'Mistral', hosts: ['chat.mistral.ai'], names: ['mistral', 'le chat'] },
  { id: 'meta', name: 'Meta AI', hosts: ['meta.ai'], names: ['meta ai'] },
] as const satisfies readonly {
  id: string
  name: string
  hosts: readonly [string, ...string[]]
  names: readonly string[]
}[]
export type AiService = (typeof aiServices)[number]

const known = new Map<string, AiService>(
  aiServices.flatMap((service) =>
    [...service.hosts, ...service.names].map((key): [string, AiService] => [key, service]),
  ),
)
// A referrer host, a utm_source value or the name an analytics tool reports.
export function aiService(value: string): AiService | undefined {
  return known.get(
    value
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/\/$/, '')
      .replace(/^www\./, ''),
  )
}
// What the tracking script may turn into a referrer. Every other utm_source stays unread.
export const aiCampaigns: Readonly<Record<string, string>> = Object.fromEntries(
  [...known].map(([key, service]) => [key, 'https://' + service.hosts[0]]),
)
