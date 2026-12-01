import {
  ListCardSkeleton,
  SectionTitleSkeleton,
  SkeletonPage,
  StatCardsSkeleton,
  TitleSkeleton,
} from '@/components/skeletons'
import { Skeleton } from '@/components/ui/skeleton'

export default function ReportLoading() {
  return (
    <SkeletonPage className="gap-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Skeleton className="h-4 w-80" />
        <Skeleton className="h-8 w-44" />
      </div>
      <TitleSkeleton />
      <section className="grid gap-3">
        <SectionTitleSkeleton />
        <StatCardsSkeleton count={5} columns="grid-cols-2 @2xl:grid-cols-3 @4xl:grid-cols-5" />
      </section>
      <section className="grid gap-3">
        <SectionTitleSkeleton />
        <ListCardSkeleton rows={3} />
      </section>
      <section className="grid gap-3">
        <SectionTitleSkeleton />
        <ListCardSkeleton rows={5} />
      </section>
    </SkeletonPage>
  )
}
