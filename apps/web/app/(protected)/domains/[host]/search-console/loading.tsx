import {
  BlockCardSkeleton,
  SectionTitleSkeleton,
  SkeletonPage,
  StatCardsSkeleton,
  TitleSkeleton,
} from '@/components/skeletons'

export default function Loading() {
  return (
    <SkeletonPage>
      <TitleSkeleton />
      <StatCardsSkeleton count={4} columns="grid-cols-2 lg:grid-cols-4" />
      <BlockCardSkeleton height="h-44" />
      <section className="grid gap-3">
        <SectionTitleSkeleton />
        <BlockCardSkeleton height="h-36" />
      </section>
    </SkeletonPage>
  )
}
