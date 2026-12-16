import { createHash } from 'node:crypto'
export const digest = (input: string) => createHash('sha256').update(input).digest('hex')
