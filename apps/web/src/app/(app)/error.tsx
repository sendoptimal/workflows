'use client';

import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';

export default function AppError({ error, reset }: { error: Error; reset: () => void }) {
  return (
    <main className="mx-auto w-full max-w-md px-6 py-12">
      <Card className="space-y-3 p-8 text-center">
        <h1 className="text-lg font-semibold">Something went wrong</h1>
        <p className="text-sm text-slate-500 break-words">{error.message}</p>
        <div className="flex justify-center gap-2">
          <Button onClick={reset}>Try again</Button>
        </div>
      </Card>
    </main>
  );
}
