import type { ReactNode } from 'react';

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className="relative flex min-h-screen flex-col items-center justify-center overflow-hidden px-4 py-10">
      {/* Ambient background */}
      <div className="pointer-events-none absolute inset-0 -z-10 bg-dot-grid mask-[radial-gradient(ellipse_60%_50%_at_50%_40%,black,transparent)]" />
      <div className="pointer-events-none absolute -top-32 left-1/2 -z-10 h-112 w-3xl -translate-x-1/2 rounded-full bg-primary/15 blur-3xl" />

      <div className="mb-7 flex items-center gap-2.5">
        <div className="grid size-9 place-items-center rounded-xl bg-brand-gradient text-white shadow-brand">
          <span className="text-sm font-bold tracking-tight">Wf</span>
        </div>
        <span className="text-lg font-semibold tracking-tight">WishupFlow</span>
      </div>
      {children}

      <p className="mt-8 text-center text-xs text-muted-foreground">
        Build, test, and ship automation flows.
      </p>
    </main>
  );
}
