/** Loại sự kiện webhook mà workspace có thể đăng ký. */
export const WEBHOOK_EVENTS = [
  'card.created', 'card.updated', 'card.moved', 'card.archived', 'card.restored', 'card.deleted',
  'comment.created', 'comment.updated', 'comment.deleted',
  'member.joined', 'member.role_changed', 'member.removed', 'member.left',
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];
export const isWebhookEvent = (t: string): t is WebhookEvent => (WEBHOOK_EVENTS as readonly string[]).includes(t);
