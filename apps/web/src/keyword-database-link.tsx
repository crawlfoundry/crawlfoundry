import { Button } from '@crawlfoundry/ui'
import { usePage } from './context.ts'

// The way from every tab of the research to the saved keywords, always in the same place.
export function KeywordDatabaseLink() {
  const { t, go, href, site } = usePage()
  const search = { site: site.workspaceId }
  return (
    <Button
      variant="ghost"
      icon="book"
      className="icon-only"
      aria-label={t('kdDatabase')}
      title={t('kdDatabase')}
      href={href('/datenbank', search)}
      onClick={() => go('/datenbank', search)}
    />
  )
}
