import { BoardVisibility, Role } from '@prisma/client';

/**
 * Chính sách phân quyền tập trung, thuần (không I/O) để dễ unit test.
 *
 * Owner  > Admin > Member > Viewer
 * - Owner:  toàn quyền; duy nhất được chuyển quyền sở hữu, xóa workspace, quản lý Admin.
 * - Admin:  quản lý thành viên cấp Member/Viewer, mời, quản lý mọi board, xem audit log.
 * - Member: tạo board, làm việc trên thẻ/cột.
 * - Viewer: chỉ xem và bình luận.
 */
export const ROLE_RANK: Record<Role, number> = { OWNER: 4, ADMIN: 3, MEMBER: 2, VIEWER: 1 };

export const atLeast = (role: Role, min: Role) => ROLE_RANK[role] >= ROLE_RANK[min];

export const Policy = {
  viewAuditLog: (r: Role) => atLeast(r, 'ADMIN'),
  renameWorkspace: (r: Role) => atLeast(r, 'ADMIN'),
  deleteWorkspace: (r: Role) => r === 'OWNER',
  transferOwnership: (r: Role) => r === 'OWNER',
  leaveWorkspace: (r: Role) => r !== 'OWNER',
  manageInvites: (r: Role) => atLeast(r, 'ADMIN'),
  createBoard: (r: Role) => atLeast(r, 'MEMBER'),
  editBoardContent: (r: Role) => atLeast(r, 'MEMBER'),
  comment: (_r: Role) => true,
  manageWebhooks: (r: Role) => atLeast(r, 'ADMIN'),
  uploadAttachment: (r: Role) => atLeast(r, 'MEMBER'),

  /** Vai trò mà actor được phép gán qua link mời. Không ai mời được OWNER. */
  canGrantRole(actor: Role, target: Role): boolean {
    if (target === 'OWNER') return false;
    if (actor === 'OWNER') return true;
    if (actor === 'ADMIN') return target === 'MEMBER' || target === 'VIEWER';
    return false;
  },

  /** Đổi vai trò của người khác (không dùng để tạo Owner — dùng transferOwnership). */
  canChangeRole(actor: Role, actorId: string, targetRole: Role, targetId: string, newRole: Role): boolean {
    if (actorId === targetId) return false;
    if (targetRole === 'OWNER') return false;
    return Policy.canManageMember(actor, targetRole) && Policy.canGrantRole(actor, newRole);
  },

  canRemoveMember(actor: Role, actorId: string, targetRole: Role, targetId: string): boolean {
    if (actorId === targetId) return false; // dùng "rời workspace"
    return Policy.canManageMember(actor, targetRole);
  },

  canManageMember(actor: Role, targetRole: Role): boolean {
    if (targetRole === 'OWNER') return false;
    if (actor === 'OWNER') return true;
    if (actor === 'ADMIN') return targetRole === 'MEMBER' || targetRole === 'VIEWER';
    return false;
  },

  /** Board riêng tư: chỉ người tạo và Owner/Admin thấy. Board chia sẻ: mọi thành viên. */
  canViewBoard(role: Role, userId: string, board: { visibility: BoardVisibility; createdById: string }): boolean {
    if (board.visibility === 'WORKSPACE') return true;
    return board.createdById === userId || atLeast(role, 'ADMIN');
  },

  /** Sửa thuộc tính board, lưu trữ, xóa: người tạo (nếu vẫn ≥ Member) hoặc Admin+. */
  canManageBoard(role: Role, userId: string, board: { createdById: string }): boolean {
    if (atLeast(role, 'ADMIN')) return true;
    return board.createdById === userId && atLeast(role, 'MEMBER');
  },

  /** Xóa vĩnh viễn thẻ: người tạo thẻ (≥ Member) hoặc Admin+. Lưu trữ thì Member+ đều được. */
  canDeleteCard(role: Role, userId: string, card: { createdById: string }): boolean {
    if (atLeast(role, 'ADMIN')) return true;
    return card.createdById === userId && atLeast(role, 'MEMBER');
  },

  /** Xóa tệp đính kèm: Admin+ xóa mọi tệp; Member chỉ xóa tệp mình tải lên; Viewer không xóa. */
  canDeleteAttachment(role: Role, userId: string, a: { uploaderId: string }): boolean {
    if (atLeast(role, 'ADMIN')) return true;
    return a.uploaderId === userId && atLeast(role, 'MEMBER');
  },

  /**
   * API token: quyền không vượt quá vai trò hiện tại. Trong workspace mà chủ token là Viewer,
   * token (kể cả scope WRITE) chỉ được đọc — kể cả bình luận.
   */
  tokenMayWrite: (role: Role) => atLeast(role, 'MEMBER'),

  canEditComment: (userId: string, comment: { authorId: string }) => comment.authorId === userId,

  canDeleteComment(role: Role, userId: string, comment: { authorId: string }): boolean {
    return comment.authorId === userId || atLeast(role, 'ADMIN');
  },
};
