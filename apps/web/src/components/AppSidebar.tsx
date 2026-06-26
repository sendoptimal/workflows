'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Workflow, Settings, Plug, type LucideIcon } from 'lucide-react';
import { cn } from '../lib/cn';
import { ProjectSwitcher } from './ProjectSwitcher';
import { UserMenu } from './UserMenu';

interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
}

const NAV: NavItem[] = [
  { href: '/dashboard', label: 'Flows', icon: Workflow },
  { href: '/connections', label: 'Connections', icon: Plug },
  { href: '/settings', label: 'Project settings', icon: Settings },
];

function Logo() {
  return (
    <Link
      href="/dashboard"
      className="flex items-center gap-2.5 text-[15px] font-semibold tracking-tight"
    >
      <span className="grid size-7 place-items-center rounded-lg bg-brand-gradient text-white shadow-brand">
        <span className="text-xs font-bold">WF</span>
      </span>
      Workflows
    </Link>
  );
}

function NavLinks() {
  const pathname = usePathname();
  return (
    <nav className="flex flex-1 flex-col gap-1 px-3 py-4">
      <p className="px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        Workspace
      </p>
      {NAV.map((item) => {
        const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
        const Icon = item.icon;
        return (
          <Link
            key={item.href}
            href={item.href}
            className={cn(
              'flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors',
              active
                ? 'bg-sidebar-accent text-sidebar-accent-foreground'
                : 'text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
            )}
          >
            <Icon className="size-4 shrink-0" />
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}

/** Persistent left sidebar (desktop) — the unified app shell. */
export function AppSidebar() {
  return (
    <aside className="hidden w-64 shrink-0 flex-col border-r border-sidebar-border bg-sidebar md:flex">
      <div className="flex h-14 items-center px-4">
        <Logo />
      </div>
      <div className="px-3 pb-2">
        <ProjectSwitcher />
      </div>
      <NavLinks />
      <div className="border-t border-sidebar-border p-2">
        <UserMenu variant="full" />
      </div>
    </aside>
  );
}

/** Compact top bar shown on small screens where the sidebar is hidden. */
export function MobileTopBar() {
  return (
    <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border bg-card/70 px-4 backdrop-blur-xl md:hidden">
      <Logo />
      <div className="flex items-center gap-2">
        <div className="w-40">
          <ProjectSwitcher />
        </div>
        <UserMenu variant="compact" />
      </div>
    </header>
  );
}
