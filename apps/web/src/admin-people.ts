import { useEffect, useState } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { hc } from 'hono/client'
import type { OperatorUserApi } from '@crawlfoundry/server/operator-users'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import {
  OperatorCredited,
  OperatorInvited,
  OperatorOrganizations,
  OperatorUser,
  OperatorUserResult,
  OperatorUsers,
  type OperatorCredit,
  type OperatorInvite,
  type OperatorOrganizationSearch,
  type OperatorUserCommand,
  type OperatorUserSearch,
} from '@crawlfoundry/contracts/operator-users'
import { read } from './api.ts'
import type { Check } from './admin-checks.ts'
import { useSessionPage } from './context.ts'

export const peoplePageSize = 50
const operator = hc<OperatorUserApi>('/').api.v1.operator
const people = 'operator-people'

export const signIn = (state: 'active' | 'blocked'): Check =>
  state === 'blocked' ? { state: 'adBlocked', tone: 'red' } : { state: 'adAllowed', tone: 'teal' }

// The search waits for a pause in typing. A new search or order starts on the first
// page. The server sorts, because the list comes in pages.
export function useSearch<Sort extends string>(columns: readonly Sort[]) {
  const [text, setText] = useState('')
  const [term, setTerm] = useState('')
  const [page, setPage] = useState(1)
  const [order, setOrder] = useState<{ sort?: Sort; descending: boolean }>({ descending: false })
  useEffect(() => {
    const timer = setTimeout(() => {
      setTerm(text.trim())
      setPage(1)
    }, 250)
    return () => clearTimeout(timer)
  }, [text])
  return {
    text,
    setText,
    page,
    setPage,
    input: { ...(term ? { term } : {}), ...order, page },
    serverSort: {
      column: order.sort ?? 'name',
      descending: order.descending,
      change: (column: string, descending: boolean) => {
        const sort = columns.find((item) => item === column)
        if (!sort) return
        setOrder({ sort, descending })
        setPage(1)
      },
    },
  }
}

function useAccess() {
  const session = useSessionPage().data.identity.session
  const headers = { 'X-Crawl-Session': session }
  return { session, headers, options: (signal: AbortSignal) => ({ headers, init: { signal } }) }
}

export function useUsers(search: OperatorUserSearch) {
  const { session, options } = useAccess()
  return useQuery({
    queryKey: [people, session, 'users', search],
    queryFn: ({ signal }) =>
      read(operator.users.search.$post({ json: search }, options(signal)), OperatorUsers),
    placeholderData: keepPreviousData,
    retry: false,
    gcTime: 0,
  })
}

export function useUser(userId: string) {
  const { session, options } = useAccess()
  return useQuery({
    queryKey: [people, session, 'user', userId],
    queryFn: ({ signal }) =>
      read(operator.users[':userId'].$get({ param: { userId } }, options(signal)), OperatorUser),
    retry: false,
    gcTime: 0,
  })
}

export function useOrganizations(search: OperatorOrganizationSearch) {
  const { session, options } = useAccess()
  return useQuery({
    queryKey: [people, session, 'organizations', search],
    queryFn: ({ signal }) =>
      read(
        operator.organizations.search.$post({ json: search }, options(signal)),
        OperatorOrganizations,
      ),
    placeholderData: keepPreviousData,
    retry: false,
    gcTime: 0,
  })
}

// Every change refreshes all lists, because one person or booking shows in several.
export function usePeopleActions() {
  const { headers } = useAccess()
  const queries = useQueryClient()
  const refresh = () => queries.invalidateQueries({ queryKey: [people] })
  const settle = async <T>(request: Promise<T>) => {
    const result = await request
    await refresh()
    return result
  }
  return {
    refresh,
    change: (userId: string, json: OperatorUserCommand) =>
      settle(
        read(
          operator.users[':userId'].change.$post({ param: { userId }, json }, { headers }),
          OperatorUserResult,
        ),
      ),
    invite: (json: OperatorInvite) =>
      settle(read(operator.users.invite.$post({ json }, { headers }), OperatorInvited)),
    credit: (organizationId: OrganizationId, json: OperatorCredit) =>
      settle(
        read(
          operator.organizations[':organizationId'].credit.$post(
            { param: { organizationId }, json },
            { headers },
          ),
          OperatorCredited,
        ),
      ),
  }
}
