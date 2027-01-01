import { ToolButton } from '@crawlfoundry/ui'
import { usePage } from './context.ts'

// The way from every tab of the research to the saved keywords, always in the same place.
export function KeywordDatabaseLink() {
  const { t, go, href, site } = usePage()
  const search = { site: site.workspaceId }
  return (
    <ToolButton
      icon="book"
      label={t('kdDatabase')}
      href={href('/datenbank', search)}
      onClick={() => go('/datenbank', search)}
    />
  )
}
