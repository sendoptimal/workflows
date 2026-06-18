'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { authClient } from '@ncb/auth/client';
import { useSession } from '../../lib/session';
import { AppSidebar, MobileTopBar } from '../../components/AppSidebar';
import { Skeleton } from '../../components/ui/Card';
import { ProjectProvider } from '../../lib/project-context';

export default function AppLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const { data: session, isPending } = useSession();
  const handledStale = useRef(false);

  // We only reach this layout when proxy.ts saw a session cookie. If the server
  // then reports no valid session, the cookie is STALE. We must clear it (sign
  // out) before redirecting — otherwise proxy.ts keeps routing /sign-in →
  // /dashboard on the lingering cookie and we ping-pong forever, hammering
  // /api/auth/get-session. The one-shot ref guards against repeated sign-outs.
  useEffect(() => {
    if (isPending || session || handledStale.current) return;
    handledStale.current = true;
    void authClient
      .signOut()
      .catch(() => undefined)
      .finally(() => {
        router.replace('/sign-in');
      });
  }, [isPending, session, router]);

  if (isPending) {
    return (
      <div className="flex h-screen w-full overflow-hidden">
        <aside className="hidden w-64 shrink-0 flex-col border-r border-sidebar-border bg-sidebar p-3 md:flex">
          <Skeleton className="mb-4 mt-2 h-7 w-32" />
          <Skeleton className="mb-4 h-9 w-full rounded-lg" />
          <Skeleton className="h-8 w-full rounded-lg" />
        </aside>
        <main className="flex-1 px-6 py-10">
          <Skeleton className="mb-3 h-5 w-28 rounded-full" />
          <Skeleton className="mb-8 h-9 w-48" />
          <Skeleton className="h-64 w-full rounded-2xl" />
        </main>
      </div>
    );
  }
  if (!session) return null;

  return (
    <ProjectProvider>
      <div className="flex h-screen w-full overflow-hidden bg-background">
        <AppSidebar />
        <div className="flex min-w-0 flex-1 flex-col">
          <MobileTopBar />
          <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        </div>
      </div>
    </ProjectProvider>
  );
}
