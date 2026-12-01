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
  // A 401 gets a new access token and one more try, then asks an administrator to reconnect.
  const sites = await (
    await searchConsoleSettings()
  ).withAccess(({ token }) => createSearchConsoleClient().sites(token))
  return eligibleProperties(host, sites)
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
  // The link the form showed, property and budget: every save applies only while it is unchanged.
  const expected = form.get('expectedProperty')
  const rawBudget = form.get('budget')
  const rawExpectedBudget = form.get('expectedBudget')
  const isBudget = (value: FormDataEntryValue | null): value is string =>
    typeof value === 'string' && /^\d{1,4}$/.test(value) && Number(value) <= 2000
  if (
    typeof property !== 'string' ||
    property.length > 4096 ||
    typeof expected !== 'string' ||
    expected.length > 4096 ||
    !isBudget(rawBudget) ||
    !isBudget(rawExpectedBudget)
  ) {
    return { result: 'invalid' }
  }
  const expectedBudget = Number(rawExpectedBudget)
  const { searchConsole } = await getDb()
  try {
    const budget = Number(rawBudget)
    // The same property as the form showed: only its budget changes, with no request to Google
    // (it works while the account is disconnected), and only while it is still linked with the
    // budget the form showed: another editor's newer budget is never overwritten.
    if (property && property === expected) {
      const result = await searchConsole.setBudget(
        domain.id,
        property,
        budget,
        undefined,
        expectedBudget,
      )
      revalidatePath(`/domains/${host}`, 'layout')
      return { result: result === 'missing' ? 'invalid' : result }
    }
    // A change of property: a new one is checked with Google first (unlinking needs no request),
    // and the change applies only if the link is still the one the form showed. A save from a
    // form opened before another editor's change never undoes that change.
    if (property && !(await propertiesOf(domain.host)).includes(property)) {
      return { result: 'forbidden' }
    }
    const result = await searchConsole.configure(domain.id, property || null, budget, undefined, {
      property: expected || null,
      budget: expectedBudget,
    })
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
