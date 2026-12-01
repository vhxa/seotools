import { createSearchConsoleSettings, GOOGLE_CALLBACK, settingsKeyFrom } from '@seotools/core'
import { getDb } from './db'
import { getEnv } from './env'

let settings: ReturnType<typeof createSearchConsoleSettings> | undefined

export async function searchConsoleSettings() {
  const db = await getDb()
  return (settings ??= createSearchConsoleSettings(db.settings, settingsKeyFrom(getEnv())))
}

export function googleCallbackUri() {
  return new URL(GOOGLE_CALLBACK, getEnv().BETTER_AUTH_URL).href
}
