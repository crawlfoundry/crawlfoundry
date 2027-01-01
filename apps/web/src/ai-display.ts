import { useSessionPage } from './context.ts'

// Whether this person wants anything that lets an AI write or work for them. Every such control
// asks here. The measurements of AI answers and what others had made stay without it.
export const useAi = () => useSessionPage().data.aiHidden !== true
