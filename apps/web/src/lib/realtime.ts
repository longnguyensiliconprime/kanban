import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { io, Socket } from 'socket.io-client';
import { clientId, getAccessToken, refreshOnce } from './api';
import { qk } from './queries';

/**
 * Một kết nối Socket.IO cho cả app. Xác thực bằng access token trong handshake (không dùng cookie).
 * Token hết hạn/bị từ chối → làm mới phiên rồi kết nối lại. Mất mạng → Socket.IO tự kết nối lại;
 * khi kết nối lại, các board đang mở vào lại phòng và tải lại dữ liệu (đồng bộ phần bị lỡ).
 */
let socket: Socket | null = null;

export function getSocket(): Socket {
  if (!socket) {
    socket = io({
      path: '/api/socket.io',
      transports: ['websocket'],
      autoConnect: false,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 10_000,
      auth: (cb) => cb({ token: getAccessToken() ?? '' }),
    });
    // Chỉ ở chế độ dev: cho test E2E mô phỏng rớt kết nối (không có trong bản build production).
    if (import.meta.env.DEV) (window as unknown as { __tfSocket?: Socket }).__tfSocket = socket;
    let refreshTries = 0;
    socket.on('connect', () => { refreshTries = 0; });
    socket.on('connect_error', async (err) => {
      // Lỗi xác thực từ middleware không được tự kết nối lại → làm mới token rồi thử lại (có giới hạn).
      if (err.message !== 'unauthorized' || refreshTries++ > 2) return;
      if (await refreshOnce()) socket?.connect();
    });
    socket.on('disconnect', (reason) => {
      // Server ngắt (vd. phiên bị thu hồi): thử lại sau khi làm mới phiên; nếu phiên đã mất, refresh thất bại và dừng.
      if (reason === 'io server disconnect') setTimeout(async () => { if (await refreshOnce()) socket?.connect(); }, 500);
    });
  }
  return socket;
}

export const connectRealtime = () => { const s = getSocket(); if (!s.connected) s.connect(); };
export const disconnectRealtime = () => { socket?.disconnect(); };

export type ConnState = 'connecting' | 'online' | 'reconnecting' | 'offline';
export interface PresenceUser { id: string; name: string }
export interface BoardEvent {
  type: string; boardId: string; actorId: string | null; originClientId?: string; at: string;
  data: { card?: { id: string }; comment?: { cardId: string }; cardId?: string; changed?: string[]; [k: string]: unknown };
}

/** Mã thẻ mà sự kiện liên quan tới (để làm mới chi tiết thẻ đang mở). */
export const eventCardId = (e: BoardEvent) => e.data.card?.id ?? e.data.comment?.cardId ?? e.data.cardId;

/**
 * Sự kiện do chính tab này gây ra (đã tự làm mới sau khi gọi API). Phải khớp CẢ người thực hiện lẫn mã tab:
 * mã tab được phát cho cả phòng, nên người khác có thể chép lại để làm tab này bỏ qua thay đổi của họ.
 */
export const isOwnEcho = (e: BoardEvent, myId: string | undefined) => !!myId && e.actorId === myId && e.originClientId === clientId;

export function useBoardRealtime(boardId: string, myId: string | undefined, handlers: { onEvent?: (e: BoardEvent) => void; onAccessLost?: (deleted: boolean) => void }) {
  const qc = useQueryClient();
  const [state, setState] = useState<ConnState>('connecting');
  const [presence, setPresence] = useState<PresenceUser[]>([]);
  const h = useRef(handlers);
  h.current = handlers;
  const myIdRef = useRef(myId);
  myIdRef.current = myId;

  useEffect(() => {
    const s = getSocket();
    let joinedOnce = false;
    const resync = () => {
      qc.invalidateQueries({ queryKey: qk.board(boardId) });
      qc.invalidateQueries({ queryKey: ['card'] });
      qc.invalidateQueries({ queryKey: qk.archivedCards(boardId) });
    };
    const join = () => {
      s.emit('board:join', { boardId }, (r: { ok: boolean; presence?: PresenceUser[] }) => {
        if (!r?.ok) return;
        setState('online');
        setPresence(r.presence ?? []);
        if (joinedOnce) resync(); // vừa kết nối lại: tải lại phần có thể đã lỡ
        joinedOnce = true;
      });
    };
    const onEvent = (e: BoardEvent) => {
      if (e.boardId !== boardId) return;
      h.current.onEvent?.(e);
      if (isOwnEcho(e, myIdRef.current)) return; // tab này đã tự làm mới sau khi gọi API
      qc.invalidateQueries({ queryKey: qk.board(boardId) });
      if (/^card\.(archived|restored|deleted)$/.test(e.type)) qc.invalidateQueries({ queryKey: qk.archivedCards(boardId) });
      const cid = eventCardId(e);
      if (cid) qc.invalidateQueries({ queryKey: qk.card(cid) });
    };
    const onPresence = (p: { boardId: string; users: PresenceUser[] }) => { if (p.boardId === boardId) setPresence(p.users); };
    const onLost = (p: { boardId: string; deleted?: boolean }) => { if (p.boardId === boardId) h.current.onAccessLost?.(!!p.deleted); };
    const onDisconnect = () => setState('reconnecting');
    const onConnectError = () => setState(s.active ? 'reconnecting' : 'offline');

    s.on('connect', join);
    s.on('board:event', onEvent);
    s.on('board:presence', onPresence);
    s.on('board:access_lost', onLost);
    s.on('disconnect', onDisconnect);
    s.on('connect_error', onConnectError);
    if (s.connected) join(); else connectRealtime();

    return () => {
      if (s.connected) s.emit('board:leave', { boardId });
      s.off('connect', join);
      s.off('board:event', onEvent);
      s.off('board:presence', onPresence);
      s.off('board:access_lost', onLost);
      s.off('disconnect', onDisconnect);
      s.off('connect_error', onConnectError);
    };
  }, [boardId, qc]);

  return { state, presence };
}
