'use client';

import { authClient } from '@ncb/auth/client';
import { useRouter } from 'next/navigation';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { LogOut, ChevronsUpDown } from 'lucide-react';
import { useSession } from '../lib/session';
import { cn } from '../lib/cn';

function deriveInitials(name: string, email: string): string {
  return (name || email)
    .split(/[\s@.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('');
}

export function UserMenu({ variant = 'full' }: { variant?: 'full' | 'compact' }) {
  const router = useRouter();
  const { data: session } = useSession();

  async function signOut() {
    await authClient.signOut();
    router.replace('/sign-in');
  }

  const email = session?.user.email ?? '';
  const name = session?.user.name ?? '';
  const initials = deriveInitials(name, email) || 'U';

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        aria-label="Account menu"
        className={cn(
          'flex items-center gap-2 outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/40',
          variant === 'full'
            ? 'w-full rounded-lg p-2 text-left hover:bg-sidebar-accent data-[state=open]:bg-sidebar-accent'
            : 'rounded-full p-0.5 hover:bg-secondary data-[state=open]:bg-secondary',
        )}
      >
        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-brand-gradient text-xs font-semibold text-white">
          {initials}
        </span>
        {variant === 'full' ? (
          <>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{name || 'Account'}</span>
              <span className="block truncate text-xs text-muted-foreground">{email}</span>
            </span>
            <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
          </>
        ) : null}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align={variant === 'full' ? 'start' : 'end'}
          side={variant === 'full' ? 'top' : 'bottom'}
          sideOffset={8}
          className="z-50 w-60 rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-float data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
        >
          <div className="px-2.5 py-2">
            <p className="truncate text-sm font-medium">{name || 'Signed in'}</p>
            <p className="truncate text-xs text-muted-foreground">{email}</p>
          </div>
          <DropdownMenu.Separator className="my-1 h-px bg-border" />
          <DropdownMenu.Item
            onSelect={() => {
              void signOut();
            }}
            className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-sm outline-none data-[highlighted]:bg-secondary"
          >
            <LogOut className="size-4 text-muted-foreground" />
            Sign out
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
