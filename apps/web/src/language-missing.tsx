import { Button, Notice, Panel } from '@crawlfoundry/ui'
import { reloadPage } from './draft.ts'

// Shown when no language could be loaded, so it brings its own words in both.
export function LanguageMissing() {
  return (
    <div className="entry">
      <Panel>
        <Notice
          alert
          title="Die Texte dieser Seite konnten nicht geladen werden. Lade die Seite neu. · The text of this page could not be loaded. Reload the page."
          action={<Button onClick={reloadPage}>Neu laden · Reload</Button>}
        />
      </Panel>
    </div>
  )
}
