import type { Label } from './messages.ts'

// The services of a website in the dashboard grid, in column order.
export const services = ['audit', 'rankings', 'content', 'visibility', 'backlinks', 'reports'] as const
export type Service = (typeof services)[number]
export const serviceLabel = (service: Service): Label => (service === 'content' ? 'ctTitle' : service)
