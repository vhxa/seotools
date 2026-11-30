'use client'

import { useFormatter, useTranslations } from 'next-intl'
import Link from 'next/link'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { describeBasisChange } from '@/lib/basis-change-text'
import type { BasisChange } from '@/lib/dashboard'
import { dynamicTranslator } from '@/lib/dynamic-translator'

/** The words for what changed between two crawls, the same in the trend chart and the tiles. */
export function useDescribeBasisChange(): (change: BasisChange) => string {
  const t = useTranslations('Dashboard')
  const format = useFormatter()
  return (change) =>
    describeBasisChange(change, dynamicTranslator(t), (items) => format.list(items))
}

/**
 * Where a tile's difference would be, when the two crawls did not measure the same thing: no
 * figure, only the fact, what changed (as the trend says it) and a link to the comparison.
 */
export function NotComparable({ changes, href }: { changes: BasisChange[]; href: string }) {
  const t = useTranslations('Dashboard')
  const describe = useDescribeBasisChange()
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Link
            href={href}
            className="rounded-sm text-sm text-muted-foreground underline decoration-dotted underline-offset-4 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          />
        }
      >
        {t('notComparable')}
      </TooltipTrigger>
      <TooltipContent className="grid max-w-xs gap-1">
        <span className="font-medium">{t('notComparableTitle')}</span>
        {changes.map((change) => (
          <span key={change.kind}>{describe(change)}</span>
        ))}
        <span className="opacity-80">{t('notComparableLink')}</span>
      </TooltipContent>
    </Tooltip>
  )
}
