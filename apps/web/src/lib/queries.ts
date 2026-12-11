import { useQuery } from '@tanstack/react-query';
import { get } from './api';
import type { Board, BoardSummary, Member, Workspace, WorkspaceSummary } from './types';

export const qk = {
  workspaces: ['workspaces'] as const,
  workspace: (id: string) => ['workspace', id] as const,
  members: (id: string) => ['workspace', id, 'members'] as const,
  invites: (id: string) => ['workspace', id, 'invites'] as const,
  boards: (id: string, archived: boolean) => ['workspace', id, 'boards', archived] as const,
  audit: (id: string, filters: object) => ['workspace', id, 'audit', filters] as const,
  board: (id: string) => ['board', id] as const,
  archivedCards: (id: string) => ['board', id, 'archived'] as const,
  card: (id: string) => ['card', id] as const,
  sessions: ['sessions'] as const,
  tokens: ['api-tokens'] as const,
  webhooks: (id: string) => ['workspace', id, 'webhooks'] as const,
  deliveries: (id: string) => ['webhook', id, 'deliveries'] as const,
  storage: (id: string) => ['workspace', id, 'storage'] as const,
  securityEvents: ['security-events'] as const,
};

export const useWorkspaces = () => useQuery({ queryKey: qk.workspaces, queryFn: () => get<WorkspaceSummary[]>('/workspaces') });
export const useWorkspace = (id: string) => useQuery({ queryKey: qk.workspace(id), queryFn: () => get<Workspace>(`/workspaces/${id}`) });
export const useMembers = (id: string) => useQuery({ queryKey: qk.members(id), queryFn: () => get<Member[]>(`/workspaces/${id}/members`) });
export const useBoards = (id: string, archived: boolean) =>
  useQuery({ queryKey: qk.boards(id, archived), queryFn: () => get<BoardSummary[]>(`/workspaces/${id}/boards?archived=${archived}`) });
export const useBoard = (id: string) => useQuery({ queryKey: qk.board(id), queryFn: () => get<Board>(`/boards/${id}`) });
