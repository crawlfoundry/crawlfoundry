import { useEffect } from 'react'
import { routes, searchSchema, type Route, type Search, type SessionPage } from './context.ts'

// The page of the app somebody came from. The admin area leads back to it.
const key = (subject: string) => 'cf.app.' + subject

export function useAppReturn({ path, search, data }: Pick<SessionPage, 'path' | 'search' | 'data'>) {
  const { subject } = data.identity
  useEffect(() => {
    if (path !== '/betreiber') sessionStorage.setItem(key(subject), JSON.stringify([path, search]))
  }, [path, search, subject])
}

export function appReturn(subject: string): [Route, Search] {
  try {
    const [path, search] = JSON.parse(sessionStorage.getItem(key(subject)) ?? '[]') as unknown[]
    const route = routes.find((item) => item === path && item !== '/betreiber')
    if (route) return [route, searchSchema.parse(search)]
  } catch {
    // A damaged entry leads to the dashboard.
  }
  return ['/dashboard', {}]
}
