import type { Observations, Rule } from '@crawlfoundry/contracts/evidence'
import { contentDelta, linkDelta } from './render-sampling.ts'

// Rule set 11. Raw HTML against the rendered DOM, after the Google rendering
// checklist: content, metadata and links that exist only after scripts ran, script
// errors while rendering and same-site scripts robots.txt keeps from a renderer.
// Only a page the site crawl rendered carries render facts, so every other page
// raises none of these rules. A failed render judges nothing but blocked scripts.
export function eleven(f: Observations, add: (rule: Rule) => void) {
  const r = f.render
  if (!r) return
  if (r.blocked) add('render_resource_blocked')
  if (r.failure) return
  const raw = f.content?.words ?? 0
  const words = r.words ?? raw
  const grown = words - raw
  if (
    !f.noindex &&
    ((grown >= contentDelta.words && grown >= contentDelta.share * words) ||
      (f.headings === 0 && (r.headings ?? 0) > 0))
  )
    add('rendered_content_delta')
  if (
    r.title !== undefined ||
    r.titles !== undefined ||
    r.noindex !== undefined ||
    r.canonical !== undefined ||
    r.canonicalPath !== undefined ||
    r.redirect
  )
    add('rendered_metadata_delta')
  const links = r.links ?? 0
  if ((r.added ?? 0) >= linkDelta.targets && (r.added ?? 0) >= linkDelta.share * links)
    add('rendered_links_delta')
  if (r.errors || r.hydration) add('render_script_error')
}
