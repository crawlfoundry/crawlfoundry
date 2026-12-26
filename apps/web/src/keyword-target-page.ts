import { PublicPage } from '@crawlfoundry/contracts/keywords'

// What a person types as target page: a whole address or a path on the own website.
// null: no page. undefined: cannot be read.
export function readTargetPage(text: string, domain: string): string | null | undefined {
  const value = text.trim()
  if (!value) return null
  const url = value.startsWith('/')
    ? 'https://' + domain + value
    : /^https?:\/\//iu.test(value)
      ? value
      : 'https://' + value
  const page = PublicPage.safeParse(url)
  return page.success ? page.data : undefined
}
