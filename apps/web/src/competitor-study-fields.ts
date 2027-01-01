import { z } from 'zod'

// What the address keeps: the view of the competitor analysis and the state of its deep analysis.
export const studyFields = {
  cpView: z.enum(['topics', 'keywords', 'duel', 'studies']).optional().catch(undefined),
  // The deep analysis: one run by its number (path), the competitor, and topic, quick filter
  // and sort column (minus: descending) of its articles.
  cpStudy: z.coerce.number().int().min(1).max(2147483647).optional().catch(undefined),
  cpHost: z.string().max(253).optional().catch(undefined),
  cpTopic: z.string().max(80).optional().catch(undefined),
  cpShow: z.enum(['strong', 'weak', 'rising', 'falling', 'lacking']).optional().catch(undefined),
  cpFind: z.string().max(200).optional().catch(undefined),
  cpOrder: z
    .string()
    .regex(/^-?(title|topic|visits|keywords|top|course)$/)
    .optional()
    .catch(undefined),
}
