import type { RouteRequest } from './route-access-requests.ts'

// Conversations of one person. `absent` names one that does not exist.
export const chatRequests = (absent: string): Record<string, RouteRequest> => ({
  'POST site/chats': { body: { title: 'Garden', area: 'audit', tier: 'fast' } },
  'GET site/chats/:chat': { at: { chat: absent } },
  'GET site/chats/:chat/stream': { at: { chat: absent }, query: '?turn=1&part=0&textLength=0' },
  'POST site/chats/:chat/quote': { at: { chat: absent } },
  'POST site/chats/:chat/delete': { at: { chat: absent } },
  'POST site/chats/:chat/turns': {
    at: { chat: absent },
    body: { question: 'How many?', view: null, number: 1, priceReceipt: absent },
  },
  'POST site/chats/:chat/turns/:turn/stop': {
    at: { chat: absent, turn: absent },
    body: { generation: 1 },
  },
  'GET site/chats/:chat/turns/:turn/parts/:part/figures': {
    at: { chat: absent, turn: absent, part: '1' },
  },
  'POST site/chats/:chat/turns/:turn/feedback': {
    at: { chat: absent, turn: absent },
    body: { feedback: 'up', feedbackReason: null },
  },
})
