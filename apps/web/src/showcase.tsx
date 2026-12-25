import { useState } from 'react'
import type { Showcase as Content } from '@crawlfoundry/contracts/showcase'
import { standardShowcase } from './showcase-standard.ts'
import './showcase.css'

// One fixed area beside the form. Without delivered content it shows the one
// that came with the release. The caller decides before the first render and
// does not swap afterwards, so nothing moves while somebody is typing.
export function Showcase({
  locale,
  audience,
  content,
}: {
  locale: Content['locale']
  audience: Content['audience']
  content?: Content | null | undefined
}) {
  const standard = standardShowcase[audience][locale]
  const shown = content?.locale === locale && content.audience === audience ? content : standard
  const [broken, setBroken] = useState<string>()
  const picture = broken === shown.id ? standard.picture : shown.picture
  return (
    <section className="showcase" aria-label={shown.title} lang={shown.locale}>
      <div className="showcase-picture">
        {(['light', 'dark'] as const).map((theme) => (
          // Decoration. Title and text say everything.
          <img
            key={theme}
            data-for={theme}
            src={picture[theme]}
            alt=""
            width={640}
            height={400}
            loading="lazy"
            onError={() => setBroken(shown.id)}
          />
        ))}
      </div>
      <h2>{shown.title}</h2>
      <p>{shown.text}</p>
      {shown.link && (
        // A new tab, otherwise a started registration would be lost.
        <a href={shown.link.href} target="_blank" rel="noopener noreferrer">
          {shown.link.label}
        </a>
      )}
    </section>
  )
}
