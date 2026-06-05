'use client';

import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';

export default function AuthError({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="flex min-h-screen items-center justify-center px-4">
      <Card className="w-full max-w-sm space-y-3 p-8 text-center">
        <h1 className="text-lg font-semibold">Something went wrong</h1>
        <p className="text-sm text-slate-500">Please try again.</p>
        <Button onClick={reset}>Retry</Button>
      </Card>
    </main>
  );
}
