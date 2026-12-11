import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import {
  ConnectedSocket, MessageBody, OnGatewayConnection, OnGatewayInit, SubscribeMessage, WebSocketGateway, WebSocketServer,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { SessionVerifier } from '../auth/auth.guard';
import { AccessService } from '../common/access.service';
import { PrismaService } from '../prisma/prisma.service';

export interface SocketUser { id: string; name: string; email: string; sessionId: string }
const boardRoom = (id: string) => `board:${id}`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_SWEEP_MS = 60_000;

export interface BoardEventMessage {
  type: string;
  boardId: string;
  actorId: string | null;
  originClientId?: string;
  data: Record<string, unknown>;
  at: string;
}

/**
 * Real-time qua Socket.IO (path /api/socket.io). Xác thực:
 * - Khi kết nối: access token (JWT) trong `auth.token` của handshake + phiên còn hiệu lực.
 *   Không dùng cookie → trang khác không thể mở socket thay người dùng (CSWSH).
 * - Khi vào board: kiểm tra quyền xem board như REST (riêng tư, thành viên…).
 * - Kiểm tra lại khi thành viên/board thay đổi, và định kỳ cho phiên bị thu hồi.
 * Nhiều instance: Redis adapter (xem redis-io.adapter.ts) phát sự kiện giữa các tiến trình.
 */
@Injectable()
@WebSocketGateway({ path: '/api/socket.io', serveClient: false })
export class RealtimeGateway implements OnGatewayInit, OnGatewayConnection, OnModuleDestroy {
  private readonly log = new Logger('Realtime');
  @WebSocketServer() server: Server;
  private sweep?: NodeJS.Timeout;

  constructor(
    private readonly sessions: SessionVerifier,
    private readonly access: AccessService,
    private readonly prisma: PrismaService,
  ) {}

  afterInit(server: Server) {
    server.use(async (socket, next) => {
      try {
        const token = socket.handshake.auth?.token;
        if (typeof token !== 'string' || !token) throw new Error('unauthorized');
        const u = await this.sessions.verify(token);
        socket.data.user = { id: u.id, name: u.name, email: u.email, sessionId: u.sessionId } satisfies SocketUser;
        next();
      } catch {
        next(new Error('unauthorized'));
      }
    });
    this.sweep = setInterval(() => this.sweepSessions().catch((e) => this.log.warn(e.message)), SESSION_SWEEP_MS);
    this.sweep.unref();
  }

  onModuleDestroy() {
    if (this.sweep) clearInterval(this.sweep);
  }

  handleConnection(socket: Socket) {
    const u = socket.data.user as SocketUser;
    socket.join([`user:${u.id}`, `session:${u.sessionId}`]);
    socket.on('disconnecting', () => {
      const boards = [...socket.rooms].filter((r) => r.startsWith('board:'));
      // Phòng chỉ được rời sau sự kiện này → phát presence ở tick sau.
      setImmediate(() => boards.forEach((r) => this.broadcastPresence(r.slice(6)).catch(() => undefined)));
    });
  }

  @SubscribeMessage('board:join')
  async join(@ConnectedSocket() socket: Socket, @MessageBody() body: { boardId?: unknown }) {
    const boardId = typeof body?.boardId === 'string' ? body.boardId : '';
    if (!UUID.test(boardId)) return { ok: false, error: 'invalid' };
    const u = socket.data.user as SocketUser;
    const room = boardRoom(boardId);
    const allowed = async () => {
      // Phiên có thể đã bị thu hồi sau khi kết nối.
      const s = await this.prisma.session.findUnique({ where: { id: u.sessionId }, select: { revokedAt: true, expiresAt: true } });
      if (!s || s.revokedAt || s.expiresAt < new Date()) {
        socket.disconnect(true);
        return false;
      }
      return this.access.board(u.id, boardId).then(() => true, () => false);
    };
    // Kiểm tra → vào phòng → kiểm tra lại. Lần kiểm tra thứ hai chạy sau khi đã ở trong phòng, nên nếu quyền bị
    // thu hồi giữa chừng thì hoặc revalidateBoard thấy socket này, hoặc lần kiểm tra này thấy thay đổi đã commit.
    if (!(await allowed())) {
      await socket.leave(room);
      return { ok: false, error: 'not_found' };
    }
    await socket.join(room);
    if (!(await allowed())) {
      await socket.leave(room);
      await this.broadcastPresence(boardId);
      return { ok: false, error: 'not_found' };
    }
    const presence = await this.broadcastPresence(boardId);
    return { ok: true, presence };
  }

  @SubscribeMessage('board:leave')
  async leave(@ConnectedSocket() socket: Socket, @MessageBody() body: { boardId?: unknown }) {
    const boardId = typeof body?.boardId === 'string' ? body.boardId : '';
    if (!socket.rooms.has(boardRoom(boardId))) return { ok: true };
    await socket.leave(boardRoom(boardId));
    await this.broadcastPresence(boardId);
    return { ok: true };
  }

  // ---- API cho các service ---------------------------------------------------

  emitToBoard(msg: BoardEventMessage) {
    this.server?.to(boardRoom(msg.boardId)).emit('board:event', msg);
  }

  emitToUser(userId: string, event: string, data: unknown) {
    this.server?.to(`user:${userId}`).emit(event, data);
  }

  /** Ngắt mọi socket của các phiên (đăng xuất, thu hồi phiên, đổi/đặt lại mật khẩu). */
  disconnectSessions(sessionIds: string[]) {
    if (!this.server || !sessionIds.length) return;
    this.server.in(sessionIds.map((id) => `session:${id}`)).disconnectSockets(true);
  }

  /** Kiểm tra lại quyền của mọi người đang ở phòng board; ai mất quyền bị đẩy ra. */
  async revalidateBoard(boardId: string) {
    if (!this.server) return;
    const sockets = await this.server.in(boardRoom(boardId)).fetchSockets();
    if (!sockets.length) return;
    const verdict = new Map<string, Promise<boolean>>();
    for (const s of sockets) {
      const uid = (s.data.user as SocketUser).id;
      if (!verdict.has(uid)) verdict.set(uid, this.access.board(uid, boardId).then(() => true, () => false));
    }
    let changed = false;
    for (const s of sockets) {
      if (!(await verdict.get((s.data.user as SocketUser).id))) {
        s.leave(boardRoom(boardId));
        s.emit('board:access_lost', { boardId });
        changed = true;
      }
    }
    if (changed) await this.broadcastPresence(boardId);
  }

  async revalidateWorkspace(workspaceId: string) {
    const boards = await this.prisma.board.findMany({ where: { workspaceId }, select: { id: true } });
    await Promise.all(boards.map((b) => this.revalidateBoard(b.id)));
  }

  /** Board/workspace bị xóa: báo và đẩy mọi người ra. */
  closeBoard(boardId: string) {
    if (!this.server) return;
    this.server.to(boardRoom(boardId)).emit('board:access_lost', { boardId, deleted: true });
    this.server.in(boardRoom(boardId)).socketsLeave(boardRoom(boardId));
  }

  async presence(boardId: string) {
    const sockets = await this.server.in(boardRoom(boardId)).fetchSockets();
    const users = new Map<string, { id: string; name: string }>();
    for (const s of sockets) {
      const u = s.data.user as SocketUser;
      users.set(u.id, { id: u.id, name: u.name });
    }
    return [...users.values()];
  }

  private async broadcastPresence(boardId: string) {
    if (!this.server) return [];
    const users = await this.presence(boardId);
    this.server.to(boardRoom(boardId)).emit('board:presence', { boardId, users });
    return users;
  }

  /** Lưới an toàn: ngắt socket có phiên đã bị thu hồi/hết hạn (trường hợp bỏ lỡ disconnectSessions). */
  private async sweepSessions() {
    if (!this.server) return;
    const sockets = await this.server.local.fetchSockets();
    const ids = [...new Set(sockets.map((s) => (s.data.user as SocketUser).sessionId))];
    if (!ids.length) return;
    const alive = await this.prisma.session.findMany({
      where: { id: { in: ids }, revokedAt: null, expiresAt: { gt: new Date() } }, select: { id: true },
    });
    const ok = new Set(alive.map((s) => s.id));
    this.disconnectSessions(ids.filter((id) => !ok.has(id)));
  }
}
