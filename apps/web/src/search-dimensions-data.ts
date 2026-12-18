import { shiftDay, type SearchDaily } from '@crawlfoundry/contracts/monitoring'

type StackColumn = { date: string; values: number[] }
const columnLimit = 45

// Daily values folded into at most 45 columns (days, weeks or months wide),
// so a long period stays readable as shares over time.
export function shareColumns(daily: SearchDaily, names: string[], metric: 'clicks' | 'impressions') {
  const length = daily.parts[0]?.[metric].length ?? 0
  const width = Math.max(1, Math.ceil(length / columnLimit))
  const columns: StackColumn[] = []
  // The newest column is always complete: a short first column absorbs the rest.
  for (let end = length; end > 0; end -= width) {
    const start = Math.max(0, end - width)
    columns.unshift({
      date: shiftDay(daily.from, start),
      values: names.map((name) => {
        const series = daily.parts.find((part) => part.name === name)?.[metric] ?? []
        let sum = 0
        for (let i = start; i < end; i++) sum += series[i] ?? 0
        return sum
      }),
    })
  }
  return columns
}

// Google's appearance codes and the message that names each of them.
export const appearances = {
  RICH_RESULTS: 'saRich',
  PRODUCT_SNIPPETS: 'saProduct',
  MERCHANT_LISTINGS: 'saMerchant',
  REVIEW_SNIPPET: 'saReview',
  FAQ_RICH_RESULTS: 'saFaq',
  HOWTO_RICH_RESULTS: 'saHowTo',
  VIDEO: 'saVideo',
  AMP_BLUE_LINK: 'saAmp',
  AMP_TOP_STORIES: 'saAmpStories',
  TRANSLATED_RESULT: 'saTranslated',
  JOB_LISTING: 'saJobListing',
  JOB_DETAILS: 'saJobDetails',
  EVENTS_LISTING: 'saEventListing',
  EVENTS_DETAILS: 'saEventDetails',
  RECIPE_FEATURE: 'saRecipe',
  RECIPE_RICH_SNIPPET: 'saRecipeGallery',
  DISCUSSION_FORUM: 'saForum',
  PROFILE_PAGE: 'saProfile',
  EDU_Q_AND_A: 'saQa',
  LEARNING_VIDEOS: 'saLearningVideo',
  SUBSCRIBED_CONTENT: 'saSubscribed',
  ORGANIZATION_SNIPPETS: 'saOrganization',
  WEBLITE: 'saWebLite',
} as const

// An unknown code still reads as words: PRODUCT_SNIPPETS becomes "Product snippets".
export function readableCode(raw: string) {
  const words = raw.replaceAll('_', ' ').toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

type Counted = { clicks: number; impressions: number }
// Clicks first, impressions break ties. Rows without any value never lead a card.
export function byReach<Row extends Counted>(rows: Row[]) {
  return rows
    .filter((row) => row.clicks > 0 || row.impressions > 0)
    .toSorted((a, b) => b.clicks - a.clicks || b.impressions - a.impressions)
}

// Shares over time only say something when most columns hold a value.
export function coveredColumns(columns: StackColumn[]) {
  const filled = columns.filter((column) => column.values.some((value) => value > 0)).length
  return columns.length > 1 && filled / columns.length >= 0.8
}
