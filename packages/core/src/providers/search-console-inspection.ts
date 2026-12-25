import { z } from 'zod'

// What Google answers about one address. Unknown values of a field count as missing.
const verdict = z.object({
  verdict: z.enum(['PASS', 'PARTIAL', 'FAIL', 'NEUTRAL']).optional().catch(undefined),
})
export const inspected = z.object({
  error: z.never().optional(),
  inspectionResult: z.object({
    indexStatusResult: verdict
      .extend({
        coverageState: z.string().optional(),
        robotsTxtState: z.enum(['ALLOWED', 'DISALLOWED']).optional().catch(undefined),
        indexingState: z
          .enum([
            'INDEXING_ALLOWED',
            'BLOCKED_BY_META_TAG',
            'BLOCKED_BY_HTTP_HEADER',
            'BLOCKED_BY_ROBOTS_TXT',
          ])
          .optional()
          .catch(undefined),
        pageFetchState: z
          .enum([
            'SUCCESSFUL',
            'SOFT_404',
            'BLOCKED_ROBOTS_TXT',
            'NOT_FOUND',
            'ACCESS_DENIED',
            'SERVER_ERROR',
            'REDIRECT_ERROR',
            'ACCESS_FORBIDDEN',
            'BLOCKED_4XX',
            'INTERNAL_CRAWL_ERROR',
            'INVALID_URL',
          ])
          .optional()
          .catch(undefined),
        lastCrawlTime: z.string().optional(),
        userCanonical: z.string().optional(),
        googleCanonical: z.string().optional(),
        referringUrls: z.array(z.string()).optional(),
        sitemap: z.array(z.string()).optional(),
      })
      .optional(),
    richResultsResult: verdict
      .extend({
        detectedItems: z
          .array(
            z.object({
              richResultType: z.string(),
              items: z
                .array(
                  z.object({
                    name: z.string().optional(),
                    issues: z
                      .array(z.object({ severity: z.string(), issueMessage: z.string() }))
                      .optional(),
                  }),
                )
                .optional(),
            }),
          )
          .optional()
          .catch(undefined),
      })
      .optional(),
    ampResult: verdict.optional(),
  }),
})
