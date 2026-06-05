'use client';

import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';

export interface Project {
  id: string;
  orgId: string;
  name: string;
  slug: string;
  role: 'admin' | 'editor' | 'viewer';
  createdAt: string;
}

interface BootstrapResult {
  organizationId: string;
  projectId: string;
  projectSlug: string;
  envIds: { test: string; live: string };
}

interface ProjectContextValue {
  projects: Project[];
  current: Project | null;
  currentId: string | null;
  setCurrentId: (id: string) => void;
  isLoading: boolean;
  refetch: () => Promise<void>;
}

const Ctx = createContext<ProjectContextValue | null>(null);
const LS_KEY = 'ncb.currentProjectId';

export function ProjectProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();

  // Ensure the user has an org + at least one project (idempotent first-run).
  const bootstrap = useQuery({
    queryKey: ['bootstrap'],
    queryFn: () => api<BootstrapResult>('/api/bootstrap', { method: 'POST' }),
    staleTime: 5 * 60_000,
  });

  const projectsQuery = useQuery({
    queryKey: ['projects'],
    enabled: bootstrap.isSuccess,
    queryFn: () => api<{ projects: Project[] }>('/api/projects').then((r) => r.projects),
  });

  const projects = projectsQuery.data ?? [];
  const [currentId, setCurrentIdState] = useState<string | null>(null);

  // Initialize the selection once projects are known: prefer the persisted
  // choice, else the bootstrap default, else the first project.
  useEffect(() => {
    if (currentId !== null || projects.length === 0) return;
    const stored =
      typeof window !== 'undefined' ? window.localStorage.getItem(LS_KEY) : null;
    const valid = stored && projects.some((p) => p.id === stored) ? stored : null;
    const bootstrapId =
      bootstrap.data && projects.some((p) => p.id === bootstrap.data.projectId)
        ? bootstrap.data.projectId
        : null;
    setCurrentIdState(valid ?? bootstrapId ?? projects[0]?.id ?? null);
  }, [projects, currentId, bootstrap.data]);

  // If the current project disappears (e.g. left/removed), fall back.
  useEffect(() => {
    if (currentId && projects.length > 0 && !projects.some((p) => p.id === currentId)) {
      setCurrentIdState(projects[0]?.id ?? null);
    }
  }, [projects, currentId]);

  function setCurrentId(id: string): void {
    setCurrentIdState(id);
    if (typeof window !== 'undefined') window.localStorage.setItem(LS_KEY, id);
  }

  const current = projects.find((p) => p.id === currentId) ?? null;

  const value: ProjectContextValue = {
    projects,
    current,
    currentId,
    setCurrentId,
    isLoading: bootstrap.isPending || projectsQuery.isPending,
    refetch: async () => {
      await queryClient.invalidateQueries({ queryKey: ['projects'] });
    },
  };

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useProjects(): ProjectContextValue {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useProjects must be used inside <ProjectProvider>');
  return ctx;
}
