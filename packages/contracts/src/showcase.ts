import { z } from 'zod'

// The second half of the entry pages. Content only: plain text, one picture,
// one link. No markup, no script, no style. A longer text is refused, because
// the space on the page is fixed.
const Line = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^<>\p{Cc}]+$/u)
// Pictures always come from the installation itself, never from another host.
// SVG only comes with the release, it is not accepted as delivered content.
export const ShowcasePicture = z.string().regex(/^\/showcase\/[a-z0-9-]{1,80}\.(webp|avif|png)$/)
export const ShowcaseLink = z.strictObject({
  label: Line(32),
  href: z.url({ protocol: /^https$/, hostname: /^([a-z0-9-]+\.)*crawlfoundry\.com$/ }).refine((href) => {
    const url = new URL(href)
    return !url.username && !url.password && !url.port
  }),
})
export const Showcase = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{1,60}$/),
  locale: z.enum(['de', 'en']),
  audience: z.enum(['cloud', 'selfhost']),
  title: Line(60),
  text: Line(180),
  picture: z.strictObject({ light: ShowcasePicture, dark: ShowcasePicture }),
  link: ShowcaseLink.nullable(),
})
export type Showcase = z.infer<typeof Showcase>
