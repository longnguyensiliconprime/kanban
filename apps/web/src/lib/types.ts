export type Role = 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER';
export type Priority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
export type Visibility = 'PRIVATE' | 'WORKSPACE';

export interface User { id: string; email: string; name: string; locale: 'vi' | 'en' }
export interface UserBrief { id: string; name: string; email: string }

export interface WorkspaceSummary { id: string; name: string; role: Role; memberCount: number }
export interface Workspace { id: string; name: string; role: Role; createdAt: string }
export interface Member extends UserBrief { role: Role; joinedAt: string }
export interface Invite {
  id: string; role: Role; expiresAt: string; maxUses: number | null; uses: number; createdAt: string;
  createdBy?: { id: string; name: string }; token?: string;
}

export interface BoardSummary {
  id: string; name: string; description: string; visibility: Visibility; archivedAt: string | null;
  createdBy: UserBrief; cardCount: number; canManage: boolean;
}
export interface CardSummary {
  id: string; columnId: string; title: string; priority: Priority; dueDate: string | null; position: number;
  archivedAt: string | null; createdById: string; updatedAt: string; assignee: UserBrief | null;
  _count: { comments: number }; column?: { id: string; name: string };
}
export interface Column { id: string; name: string; position: number; cards: CardSummary[] }
export interface Board {
  id: string; workspaceId: string; name: string; description: string; visibility: Visibility;
  archivedAt: string | null; createdById: string; columns: Column[]; assignableUsers: UserBrief[];
  permissions: { role: Role; canEdit: boolean; canManage: boolean; canComment: boolean };
}
export interface Comment {
  id: string; body: string; createdAt: string; updatedAt: string; author: UserBrief; canEdit: boolean; canDelete: boolean;
}
export interface CardDetail extends Omit<CardSummary, '_count'> {
  description: string; boardId: string; createdBy: UserBrief; createdAt: string;
  column: { id: string; name: string }; comments: Comment[];
  permissions: { canEdit: boolean; canDelete: boolean; canComment: boolean };
}
export interface Session { id: string; userAgent: string | null; ip: string | null; createdAt: string; lastUsedAt: string; current: boolean }
export interface AuditEntry {
  id: string; workspaceId: string | null; actorId: string | null; actorLabel: string | null; category: 'DATA' | 'SECURITY';
  action: string; entityType: string; entityId: string | null; metadata: Record<string, unknown> | null;
  ip: string | null; userAgent: string | null; createdAt: string;
}
export interface Page<T> { items: T[]; nextCursor: string | null }
