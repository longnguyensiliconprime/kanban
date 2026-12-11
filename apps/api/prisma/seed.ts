/**
 * Dữ liệu demo cho môi trường phát triển: 1 workspace, 4 tài khoản (mỗi vai trò một người).
 * Chạy lại an toàn (idempotent). KHÔNG dùng cho production.
 */
import 'dotenv/config';
import { PrismaClient, Role } from '@prisma/client';
import * as argon2 from 'argon2';

const prisma = new PrismaClient();
const PASSWORD = 'demo12345';
const USERS: [string, string, Role][] = [
  ['owner@demo.local', 'Nguyễn Chủ', 'OWNER'],
  ['admin@demo.local', 'Trần Quản', 'ADMIN'],
  ['member@demo.local', 'Lê Thành', 'MEMBER'],
  ['viewer@demo.local', 'Phạm Xem', 'VIEWER'],
];

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('Không seed dữ liệu demo trên production');
  const passwordHash = await argon2.hash(PASSWORD, { type: argon2.argon2id });
  const users = await Promise.all(
    USERS.map(([email, name]) => prisma.user.upsert({ where: { email }, update: {}, create: { email, name, passwordHash, emailVerifiedAt: new Date() } })),
  );
  const existing = await prisma.membership.findFirst({ where: { userId: users[0].id, role: 'OWNER', workspace: { name: 'Demo Team' } } });
  if (existing) return console.log('Demo data đã tồn tại.');

  const ws = await prisma.workspace.create({
    data: { name: 'Demo Team', memberships: { create: USERS.map(([, , role], i) => ({ userId: users[i].id, role })) } },
  });
  const board = await prisma.board.create({
    data: {
      workspaceId: ws.id, name: 'Sprint 1', createdById: users[0].id,
      columns: { create: ['Cần làm', 'Đang làm', 'Hoàn thành'].map((name, position) => ({ name, position })) },
    },
    include: { columns: { orderBy: { position: 'asc' } } },
  });
  const cards = [
    { title: 'Thiết kế màn hình đăng nhập', col: 0, priority: 'HIGH', assignee: 2 },
    { title: 'Viết tài liệu API', col: 0, priority: 'LOW', assignee: 1 },
    { title: 'Cấu hình CI', col: 1, priority: 'MEDIUM', assignee: 2 },
    { title: 'Khởi tạo dự án', col: 2, priority: 'MEDIUM', assignee: 0 },
  ] as const;
  for (const [i, c] of cards.entries()) {
    await prisma.card.create({
      data: {
        boardId: board.id, columnId: board.columns[c.col].id, title: c.title, priority: c.priority,
        assigneeId: users[c.assignee].id, createdById: users[0].id,
        position: cards.slice(0, i).filter((x) => x.col === c.col).length,
      },
    });
  }
  await prisma.board.create({
    data: {
      workspaceId: ws.id, name: 'Kế hoạch riêng của Lê Thành', visibility: 'PRIVATE', createdById: users[2].id,
      columns: { create: [{ name: 'Ý tưởng', position: 0 }] },
    },
  });
  await prisma.auditLog.create({
    data: { workspaceId: ws.id, category: 'DATA', action: 'workspace.created', entityType: 'workspace', entityId: ws.id, actorLabel: 'seed', metadata: { name: ws.name } },
  });
  console.log(`Đã tạo dữ liệu demo. Đăng nhập bằng ${USERS.map((u) => u[0]).join(', ')} — mật khẩu: ${PASSWORD}`);
}

main().finally(() => prisma.$disconnect());
