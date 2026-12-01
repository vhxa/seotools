'use client'

import { useFormatter, useTranslations } from 'next-intl'
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from 'recharts'
import { ChartContainer, ChartTooltip, ChartTooltipContent } from '@/components/ui/chart'
import type { dailyTrend } from '@/lib/search-console-checks'

export function SearchConsoleTrend({ days }: { days: ReturnType<typeof dailyTrend> }) {
  const t = useTranslations('SearchConsole')
  const format = useFormatter()
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      {(['clicks', 'impressions'] as const).map((metric, i) => {
        const color = i === 0 ? 'var(--chart-1)' : 'var(--chart-3)'
        return (
          <section key={metric} className="min-w-0">
            <h3 className="mb-1 text-sm font-medium">{t(`metrics.${metric}`)}</h3>
            <ChartContainer
              className="h-44 w-full"
              config={{ [metric]: { label: t(`metrics.${metric}`), color } }}
            >
              <LineChart accessibilityLayer data={days} margin={{ left: 4, right: 12, top: 8 }}>
                <CartesianGrid vertical={false} />
                <XAxis
                  dataKey="day"
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(day: string) => day.slice(5)}
                  minTickGap={24}
                />
                <YAxis
                  tickLine={false}
                  axisLine={false}
                  allowDecimals={false}
                  tickFormatter={(value: number) => format.number(value, { notation: 'compact' })}
                />
                <ChartTooltip content={<ChartTooltipContent />} />
                <Line
                  type="linear"
                  dataKey={metric}
                  stroke={color}
                  strokeWidth={2}
                  dot={{ r: 2, stroke: color }}
                  connectNulls={false}
                  isAnimationActive={false}
                />
              </LineChart>
            </ChartContainer>
          </section>
        )
      })}
    </div>
  )
}
