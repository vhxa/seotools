'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'

export function CopyValueButton({
  value,
  label,
  copied,
}: {
  value: string
  label: string
  copied: string
}) {
  const [done, setDone] = useState(false)
  return (
    <Button
      type="button"
      variant="outline"
      aria-live="polite"
      onClick={async () => {
        await navigator.clipboard.writeText(value)
        setDone(true)
      }}
    >
      {done ? copied : label}
    </Button>
  )
}
