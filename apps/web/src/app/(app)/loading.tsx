import { Skeleton } from '../../components/ui/Card';

export default function AppLoading() {
  return (
    <main className="mx-auto w-full max-w-5xl px-6 py-8">
      <Skeleton className="mb-2 h-7 w-48" />
      <Skeleton className="mb-6 h-4 w-72" />
      <div className="space-y-3">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    </main>
  );
}
