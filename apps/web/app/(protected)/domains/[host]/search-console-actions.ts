'use server'

import {
  createSearchConsoleClient,
  eligibleProperties,
  SearchConsoleError,
  type SearchConsoleFailure,
} from '@seotools/core'
import { DomainArchivedError } from '@seotools/db'
import { revalidatePath } from 'next/cache'
import { getDb } from '@/lib/db'
import { getEnv } from '@/lib/env'
import { searchConsoleSettings } from '@/lib/search-console'
import { requireDomainEditor } from '@/lib/workspace'

type Result =
  | SearchConsoleFailure
  | 'archived'
  | 'paused'
  | 'invalid'
  | 'busy'
  | 'throttled'
  | 'saved'
  | 'changed'
  | 'queued'
export interface SearchConsoleActionState {
  result?: Result
}
export interface SearchConsolePropertyState extends SearchConsoleActionState {
  properties?: string[]
}

async function propertiesOf(host: string) {
  const { token } = await (await searchConsoleSettings()).token()
  return eligibleProperties(host, await createSearchConsoleClient().sites(token))
}

function resultOf(error: unknown): SearchConsoleActionState {
  if (error instanceof SearchConsoleError) return { result: error.category }
  if (error instanceof DomainArchivedError) return { result: 'archived' }
  throw error
}

export async function listSearchConsolePropertiesAction(
  host: string,
): Promise<SearchConsolePropertyState> {
  const { domain } = await requireDomainEditor(host)
  if (domain.archivedAt) return { result: 'archived' }
  try {
    return { properties: await propertiesOf(domain.host) }
  } catch (error) {
    return resultOf(error)
  }
}

export async function saveSearchConsolePropertyAction(
  host: string,
  _state: SearchConsoleActionState,
  form: FormData,
): Promise<SearchConsoleActionState> {
  const { domain } = await requireDomainEditor(host)
  if (domain.archivedAt) return { result: 'archived' }
  const property = form.get('property')
  const rawBudget = form.get('budget')
  if (
    typeof property !== 'string' ||
    property.length > 4096 ||
    typeof rawBudget !== 'string' ||
    !/^\d{1,4}$/.test(rawBudget) ||
    Number(rawBudget) > 2000
  ) {
    return { result: 'invalid' }
  }
  const { searchConsole } = await getDb()
  try {
    const budget = Number(rawBudget)
    // Only a newly chosen property is checked with Google: changing the budget of the linked one,
    // or unlinking it, needs no request and works while the account is disconnected. The budget
    // is saved only while that property is still linked, so it never undoes another editor's
    // unlink or change made since this was read.
    const linked = (await searchConsole.link(domain.id))?.property
    if (property && property === linked) {
      const result = await searchConsole.setBudget(domain.id, property, budget)
      revalidatePath(`/domains/${host}`, 'layout')
      return { result: result === 'missing' ? 'invalid' : result }
    }
    if (property && !(await propertiesOf(domain.host)).includes(property)) {
      return { result: 'forbidden' }
    }
    const result = await searchConsole.configure(domain.id, property || null, budget)
    revalidatePath(`/domains/${host}`, 'layout')
    return { result: result === 'missing' ? 'invalid' : result }
  } catch (error) {
    return resultOf(error)
  }
}

export async function syncSearchConsoleAction(host: string): Promise<SearchConsoleActionState> {
  const { domain } = await requireDomainEditor(host)
  if (domain.archivedAt) return { result: 'archived' }
  if (getEnv().SEOTOOLS_PAUSE_AUTOMATION) return { result: 'paused' }
  const { state } = await (await searchConsoleSettings()).status()
  if (state !== 'connected') return { result: state }
  try {
    const result = await (await getDb()).searchConsole.queue(domain.id, 3600_000)
    revalidatePath(`/domains/${host}`, 'layout')
    return { result: result === 'missing' ? 'invalid' : result }
  } catch (error) {
    return resultOf(error)
  }
}
