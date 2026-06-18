'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation } from '@tanstack/react-query';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { ChevronsUpDown, Check, Plus, Settings, FolderKanban } from 'lucide-react';
import { api } from '../lib/api';
import { useProjects, type Project } from '../lib/project-context';
import { cn } from '../lib/cn';
import { Button } from './ui/Button';
import { Modal } from './ui/Modal';
import { Input } from './ui/Input';
import { Badge } from './ui/Badge';
import { useToast } from './ui/Toast';

function slugify(s: string): string {
  return s
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

export function ProjectSwitcher() {
  const router = useRouter();
  const { projects, current, currentId, setCurrentId, refetch } = useProjects();
  const { success, error: toastError } = useToast();
  const [modalOpen, setModalOpen] = useState(false);
  const [name, setName] = useState('');

  const slug = slugify(name);

  const createProject = useMutation({
    mutationFn: () =>
      api<{ project: Project }>('/api/projects', {
        method: 'POST',
        body: JSON.stringify({ name: name.trim(), slug }),
      }),
    onSuccess: async (res) => {
      success(`Created “${res.project.name}”`);
      await refetch();
      setCurrentId(res.project.id);
      setModalOpen(false);
      setName('');
      router.push('/dashboard');
    },
    onError: (err) => {
      toastError(err instanceof Error ? err.message : 'Could not create project');
    },
  });

  return (
    <>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger
          className="flex w-full items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-2 text-sm font-medium outline-none transition-colors hover:bg-secondary focus-visible:ring-[3px] focus-visible:ring-ring/40 data-[state=open]:bg-secondary"
          aria-label="Switch project"
        >
          <FolderKanban className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-left">
            {current?.name ?? 'Select project'}
          </span>
          <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="start"
            sideOffset={8}
            className="z-50 w-64 rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-float data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
          >
            <div className="px-2.5 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              Projects
            </div>
            <div className="max-h-72 overflow-y-auto">
              {projects.map((p) => (
                <DropdownMenu.Item
                  key={p.id}
                  onSelect={() => {
                    setCurrentId(p.id);
                  }}
                  className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-sm outline-none data-[highlighted]:bg-secondary"
                >
                  <Check
                    className={cn(
                      'size-4 shrink-0',
                      p.id === currentId ? 'text-primary' : 'text-transparent',
                    )}
                  />
                  <span className="min-w-0 flex-1 truncate">{p.name}</span>
                  <Badge
                    tone={p.role === 'admin' ? 'brand' : 'neutral'}
                    className="shrink-0 capitalize"
                  >
                    {p.role}
                  </Badge>
                </DropdownMenu.Item>
              ))}
            </div>
            <DropdownMenu.Separator className="my-1 h-px bg-border" />
            <DropdownMenu.Item
              onSelect={(e) => {
                e.preventDefault();
                setModalOpen(true);
              }}
              className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-sm outline-none data-[highlighted]:bg-secondary"
            >
              <Plus className="size-4 text-muted-foreground" />
              New project
            </DropdownMenu.Item>
            <DropdownMenu.Item asChild>
              <Link
                href="/settings"
                className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-sm outline-none data-[highlighted]:bg-secondary"
              >
                <Settings className="size-4 text-muted-foreground" />
                Project settings
              </Link>
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>

      <Modal
        open={modalOpen}
        onClose={() => {
          setModalOpen(false);
        }}
        title="Create a new project"
        description="Projects isolate flows, connections, environments, and members."
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setModalOpen(false);
              }}
            >
              Cancel
            </Button>
            <Button
              loading={createProject.isPending}
              disabled={!name.trim() || slug.length === 0}
              onClick={() => {
                createProject.mutate();
              }}
            >
              Create project
            </Button>
          </>
        }
      >
        <Input
          label="Project name"
          autoFocus
          placeholder="e.g. Marketing automation"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && name.trim() && slug.length > 0) createProject.mutate();
          }}
          hint={slug ? `Slug: ${slug}` : 'Letters, numbers and dashes.'}
        />
      </Modal>
    </>
  );
}
