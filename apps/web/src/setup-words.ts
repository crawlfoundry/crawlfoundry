// The guided setups, as their address names them. A reload and the return from a provider open
// the same window again.
export const setupWords = {
  payments: ['polar-test', 'polar-live', 'stripe-test', 'stripe-live', 'seller'],
  providers: [
    'openrouter',
    'openai',
    'gemini',
    'anthropic',
    'perplexity',
    'dataforseo',
    'seranking',
    'crux',
    'autocomplete',
    'google',
    'bing',
    'github',
    'mail',
    'local-chat',
  ],
  // What a website connects. visitors: whoever counts them is still to be chosen.
  website: ['google', 'bing', 'visitors', 'cloudflare', 'umami', 'plausible', 'matomo'],
} as const
export type PaymentSetupWord = (typeof setupWords.payments)[number]
export type ProviderSetupWord = (typeof setupWords.providers)[number]
// The pages of the first setup behind /setup, in their order. Everything before them belongs to
// the visitor who creates the account of the operator.
export const setupPages = [
  'mode',
  'modules',
  'registration',
  'services',
  'sources',
  'providers',
  'payments',
  'legal',
  'website',
  'finish',
] as const
export type SetupPage = (typeof setupPages)[number]
export const isSetupPage = (word: unknown): word is SetupPage =>
  (setupPages as readonly unknown[]).includes(word)
export type SiteSetupWord = (typeof setupWords.website)[number]
export const allSetups = [
  ...new Set([...setupWords.payments, ...setupWords.providers, ...setupWords.website]),
]
export const isSiteSetup = (word: unknown): word is SiteSetupWord =>
  (setupWords.website as readonly unknown[]).includes(word)
