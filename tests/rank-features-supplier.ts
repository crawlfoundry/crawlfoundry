import { rankings } from './keyword-supplier.ts'

export function featureResults(offset = 0) {
  return rankings(
    offset,
    offset < 0
      ? {
          extra: [
            {
              type: 'ai_overview',
              items: [{ references: [{ url: 'https://blog.garten.example/secret' }] }],
            },
            { type: 'featured_snippet', domain: 'other.example', html: 'private-snippet' },
            { type: 'local_pack', title: 'private-local' },
          ],
        }
      : {
          types: ['organic', 'featured_snippet'],
          extra: [{ type: 'featured_snippet', url: 'https://garten.example/secret?private' }],
        },
  )
}
