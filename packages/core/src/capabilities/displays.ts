import { z } from 'zod'

// Beside an answer: the called tool and the tools its display may call.
export const allowanceKey = 'crawl-foundry/display'
// Stands for every tool that names a price and buys nothing.
export const previews = 'previews'
const names = z.array(z.string().min(1).max(40)).max(40)
export const Built = z.array(
  z.strictObject({ name: z.string().regex(/^[a-z][a-z-]{0,39}$/), shows: names, calls: names }),
)
export type Display = z.infer<typeof Built>[number] & { uri: string; html: string }

export const displayOf = (displays: Display[], tool: { name: string; prices: boolean }) =>
  displays.find(({ shows }) => shows.includes(tool.name)) ??
  (tool.prices ? displays.find(({ shows }) => shows.includes(previews)) : undefined)
