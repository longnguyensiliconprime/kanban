import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Board, Membership } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { Policy } from './permissions';
import { currentRequest, SAFE_METHODS } from './request-context';

/** Chặn thao tác ghi bằng API token trong workspace mà chủ token chỉ là Viewer. */
export function assertTokenWriteAllowed(m: Pick<Membership, 'role' | 'userId'>) {
  const store = currentRequest();
  // Chỉ áp dụng cho chính chủ token: các kiểm tra quyền cho người KHÁC trong cùng request
  // (kiểm tra lại phòng real-time, thông báo ghi đè…) không bị ảnh hưởng.
  if (store?.user?.tokenId && store.user.id === m.userId && !SAFE_METHODS.has(store.method) && !Policy.tokenMayWrite(m.role)) {
    throw new ForbiddenException('API token của Viewer chỉ có quyền đọc');
  }
}

/**
 * Tra cứu quyền truy cập. Không phải thành viên / không thấy board → 404
 * (không tiết lộ sự tồn tại của tài nguyên). Thấy nhưng không đủ quyền → 403.
 */
@Injectable()
export class AccessService {
  constructor(private readonly prisma: PrismaService) {}

  async membership(userId: string, workspaceId: string): Promise<Membership> {
    const m = await this.prisma.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId } } });
    if (!m) throw new NotFoundException('Workspace không tồn tại');
    assertTokenWriteAllowed(m);
    return m;
  }

  async board(userId: string, boardId: string): Promise<{ board: Board; membership: Membership }> {
    const board = await this.prisma.board.findUnique({ where: { id: boardId } });
    if (!board) throw new NotFoundException('Board không tồn tại');
    const membership = await this.prisma.membership.findUnique({
      where: { workspaceId_userId: { workspaceId: board.workspaceId, userId } },
    });
    if (!membership || !Policy.canViewBoard(membership.role, userId, board)) {
      throw new NotFoundException('Board không tồn tại');
    }
    assertTokenWriteAllowed(membership);
    return { board, membership };
  }

  async boardForEdit(userId: string, boardId: string) {
    const r = await this.board(userId, boardId);
    if (!Policy.editBoardContent(r.membership.role)) throw new ForbiddenException('Bạn chỉ có quyền xem');
    if (r.board.archivedAt) throw new ForbiddenException('Board đã được lưu trữ');
    return r;
  }

  async card(userId: string, cardId: string) {
    const card = await this.prisma.card.findUnique({ where: { id: cardId } });
    if (!card) throw new NotFoundException('Thẻ không tồn tại');
    return { card, ...(await this.board(userId, card.boardId)) };
  }

  async cardForEdit(userId: string, cardId: string) {
    const r = await this.card(userId, cardId);
    if (!Policy.editBoardContent(r.membership.role)) throw new ForbiddenException('Bạn chỉ có quyền xem');
    if (r.board.archivedAt) throw new ForbiddenException('Board đã được lưu trữ');
    return r;
  }
}
