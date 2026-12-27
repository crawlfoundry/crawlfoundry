import type { PaymentMode, PaymentProviderKind } from '@crawlfoundry/contracts/payments'
import type { GoogleReason, ProviderKind } from '@crawlfoundry/contracts/provider-settings'
import type { VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import type { VisibilityGap } from '@crawlfoundry/contracts/visibility-schedule'
import type { DataSupplier } from '@crawlfoundry/contracts/data-suppliers'
import type { Label } from './messages.ts'

// The only place with addresses of providers. What somebody does on a page gives the link its
// words. Test and live accounts of the payment providers never share an address.
export const pageWords = {
  key: 'lkKey',
  token: 'lkToken',
  access: 'lkAccess',
  client: 'lkClient',
  clients: 'lkClients',
  account: 'lkAccount',
  signUp: 'lkSignUp',
  credits: 'lkCredits',
  models: 'lkModels',
  product: 'lkProduct',
  webhook: 'lkWebhook',
  searchApi: 'lkSearchApi',
  adminApi: 'lkAdminApi',
  dataApi: 'lkDataApi',
  speedApi: 'lkSpeedApi',
  app: 'lkApp',
  publish: 'lkPublish',
  testers: 'lkTesters',
  grants: 'lkGrants',
} as const satisfies Record<string, Label>
export type LinkPage = keyof typeof pageWords
export type ProviderPages = { name: string } & { readonly [page in LinkPage]?: `https://${string}` }

const cloud = 'https://console.cloud.google.com'
export const providerLinks = {
  dataforseo: { name: 'DataForSEO', access: 'https://app.dataforseo.com/api-access' },
  seranking: { name: 'SE Ranking', key: 'https://online.seranking.com/admin.api.dashboard.html' },
  // Google answers these requests without an account.
  autocomplete: null,
  openai: { name: 'OpenAI', key: 'https://platform.openai.com/api-keys' },
  gemini: { name: 'Google AI Studio', key: 'https://aistudio.google.com/apikey' },
  anthropic: { name: 'Anthropic', key: 'https://platform.claude.com/settings/keys' },
  perplexity: { name: 'Perplexity', key: 'https://console.perplexity.ai' },
  openrouter: {
    name: 'OpenRouter',
    key: 'https://openrouter.ai/settings/keys',
    credits: 'https://openrouter.ai/settings/credits',
    models: 'https://openrouter.ai/models',
  },
  crux: {
    name: 'Google Cloud',
    key: `${cloud}/apis/credentials`,
    speedApi: `${cloud}/apis/library/chromeuxreport.googleapis.com`,
  },
  bing: {
    name: 'Bing Webmaster Tools',
    account: 'https://www.bing.com/webmasters',
    client: 'https://www.bing.com/webmasters/settings/api',
    clients: 'https://www.bing.com/webmasters/oauthclients',
  },
  google: {
    name: 'Google',
    client: `${cloud}/auth/clients`,
    app: `${cloud}/auth/overview`,
    publish: `${cloud}/auth/audience`,
    testers: `${cloud}/auth/audience`,
    searchApi: `${cloud}/apis/library/searchconsole.googleapis.com`,
    adminApi: `${cloud}/apis/library/analyticsadmin.googleapis.com`,
    dataApi: `${cloud}/apis/library/analyticsdata.googleapis.com`,
    grants: 'https://myaccount.google.com/connections',
  },
} as const satisfies Record<ProviderKind, ProviderPages | null>

// What an organization or a website connects itself.
export const serviceLinks = {
  searchConsole: {
    name: 'Google Search Console',
    account: 'https://search.google.com/search-console',
  },
  analytics: { name: 'Google Analytics', account: 'https://analytics.google.com/analytics/web/' },
  // The address already names the one right the token needs.
  // https://developers.cloudflare.com/fundamentals/api/how-to/account-owned-token-template/
  cloudflare: {
    name: 'Cloudflare',
    token:
      'https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=%5B%7B%22key%22%3A%22account_analytics%22%2C%22type%22%3A%22read%22%7D%5D&accountId=%2A&zoneId=all&name=Crawl%20Foundry',
  },
  // https://docs.umami.is/docs/cloud/api-key names the way inside and no address of its own.
  umami: { name: 'Umami', account: 'https://cloud.umami.is' },
  // https://plausible.io/docs/stats-api
  plausible: { name: 'Plausible', key: 'https://plausible.io/settings/api-keys' },
  github: { name: 'GitHub', grants: 'https://github.com/settings/installations' },
} as const satisfies Record<string, ProviderPages>

export const paymentLinks = {
  polar: {
    test: {
      name: 'Polar Sandbox',
      account: 'https://sandbox.polar.sh/dashboard',
      signUp: 'https://sandbox.polar.sh/start',
      key: 'https://sandbox.polar.sh/to/dashboard/settings/access-tokens',
      product: 'https://sandbox.polar.sh/to/dashboard/products/new',
      webhook: 'https://sandbox.polar.sh/to/dashboard/settings/webhooks',
    },
    live: {
      name: 'Polar',
      account: 'https://polar.sh/dashboard',
      key: 'https://polar.sh/to/dashboard/settings/access-tokens',
      product: 'https://polar.sh/to/dashboard/products/new',
      webhook: 'https://polar.sh/to/dashboard/settings/webhooks',
    },
  },
  stripe: {
    test: {
      name: 'Stripe',
      account: 'https://dashboard.stripe.com/test',
      key: 'https://dashboard.stripe.com/test/apikeys',
      webhook: 'https://dashboard.stripe.com/test/webhooks',
    },
    live: {
      name: 'Stripe',
      account: 'https://dashboard.stripe.com',
      key: 'https://dashboard.stripe.com/apikeys',
      webhook: 'https://dashboard.stripe.com/webhooks',
    },
  },
} as const satisfies Record<PaymentProviderKind, Record<PaymentMode, ProviderPages>>

// Where the access to an account of a provider comes from.
export const accessPage = (pages: ProviderPages) =>
  (['key', 'access', 'client', 'token'] as const).find((page) => pages[page])

// Where the operator settles why Google refused a sign-in.
export const googlePages = {
  invalid_client: 'client',
  redirect_mismatch: 'client',
  not_tester: 'testers',
  search_console_disabled: 'searchApi',
  analytics_admin_disabled: 'adminApi',
  analytics_data_disabled: 'dataApi',
} as const satisfies Partial<Record<GoogleReason, keyof typeof providerLinks.google>>
export const googlePage = (reason: GoogleReason) =>
  Object.hasOwn(googlePages, reason) ? googlePages[reason as keyof typeof googlePages] : undefined

const answerNeeds = {
  balance: 'credits',
  access: 'access',
  provider_limit: 'account',
  busy: 'account',
} as const satisfies Partial<Record<VisibilityGap, string>>
export const settledOutside = (reason: string | null | undefined): reason is keyof typeof answerNeeds =>
  !!reason && Object.hasOwn(answerNeeds, reason)

// What a refused data request needs from the operator at its supplier. Orders name their failure,
// everything else a reason. What a balance paid for has no account to settle.
export function marketAccount(
  issue?: {
    supplier?: DataSupplier | undefined
    reason?: string | null | undefined
    failure?: string | null | undefined
    channel?: string | undefined
  } | null,
) {
  if (!issue?.supplier || issue.channel === 'connect' || issue.channel === 'cloud') return undefined
  const why = issue.reason ?? issue.failure
  const need =
    why === 'balance' ? 'credits' : why === 'account' || why === 'refused' ? 'access' : undefined
  return need && ({ supplier: issue.supplier, need } as const)
}

// Whose account keeps assistants from answering, when all of them share it.
export function answerAccount({
  providers,
  reason,
}: {
  providers: readonly (VisibilityProvider | null)[]
  reason: VisibilityGap | null | undefined
}) {
  if (!settledOutside(reason)) return undefined
  const [supplier, ...more] = new Set(
    providers.map((provider) =>
      provider && provider in providerLinks
        ? (provider as Exclude<ProviderKind, 'autocomplete'>)
        : provider && provider !== 'local'
          ? // What Google and the apps say is bought from the supplier of SEO data.
            'dataforseo'
          : undefined,
    ),
  )
  return supplier && !more.length ? { supplier, need: answerNeeds[reason] } : undefined
}
