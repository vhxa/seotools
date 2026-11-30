'use client'

import { useCallback, useSyncExternalStore } from 'react'
import { issuesPanelCookie, issuesPanelFoldedIn } from '@/lib/issues-panel'

const CHANGED = 'seotools:issues-panel'

function subscribe(onChange: () => void) {
  window.addEventListener(CHANGED, onChange)
  return () => window.removeEventListener(CHANGED, onChange)
}

/**
 * Whether the issues panel is folded, and how to change it. `served` is what the server read from
 * the request: hydration repeats its render, and from then on the cookie itself answers, because a
 * page the router kept may have been rendered before the last change.
 */
export function useIssuesPanel(served: boolean) {
  const folded = useSyncExternalStore(
    subscribe,
    () => issuesPanelFoldedIn(document.cookie),
    () => served,
  )
  const save = useCallback((next: boolean) => {
    document.cookie = issuesPanelCookie(next)
    window.dispatchEvent(new Event(CHANGED))
  }, [])
  return [folded, save] as const
}
