import { Role } from '@prisma/client';
import { Policy } from './permissions';

const ROLES: Role[] = ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER'];

describe('Policy', () => {
  it('only Owner/Admin can view audit log', () => {
    expect(ROLES.filter(Policy.viewAuditLog)).toEqual(['OWNER', 'ADMIN']);
  });

  it('only Owner can delete workspace / transfer ownership; Owner cannot leave', () => {
    expect(ROLES.filter(Policy.deleteWorkspace)).toEqual(['OWNER']);
    expect(ROLES.filter(Policy.transferOwnership)).toEqual(['OWNER']);
    expect(ROLES.filter(Policy.leaveWorkspace)).toEqual(['ADMIN', 'MEMBER', 'VIEWER']);
  });

  it('Viewer cannot create boards or edit content but can comment', () => {
    expect(Policy.createBoard('VIEWER')).toBe(false);
    expect(Policy.editBoardContent('VIEWER')).toBe(false);
    expect(Policy.comment('VIEWER')).toBe(true);
    expect(Policy.createBoard('MEMBER')).toBe(true);
  });

  describe('canGrantRole', () => {
    it('nobody can grant OWNER', () => {
      for (const r of ROLES) expect(Policy.canGrantRole(r, 'OWNER')).toBe(false);
    });
    it('Owner grants Admin; Admin grants only Member/Viewer; Member grants nothing', () => {
      expect(Policy.canGrantRole('OWNER', 'ADMIN')).toBe(true);
      expect(Policy.canGrantRole('ADMIN', 'ADMIN')).toBe(false);
      expect(Policy.canGrantRole('ADMIN', 'MEMBER')).toBe(true);
      expect(Policy.canGrantRole('ADMIN', 'VIEWER')).toBe(true);
      expect(Policy.canGrantRole('MEMBER', 'VIEWER')).toBe(false);
    });
  });

  describe('canChangeRole', () => {
    it('cannot change own role or the Owner role', () => {
      expect(Policy.canChangeRole('OWNER', 'a', 'OWNER', 'a', 'ADMIN')).toBe(false);
      expect(Policy.canChangeRole('ADMIN', 'a', 'OWNER', 'o', 'MEMBER')).toBe(false);
    });
    it('Admin cannot touch other Admins nor promote to Admin', () => {
      expect(Policy.canChangeRole('ADMIN', 'a', 'ADMIN', 'b', 'MEMBER')).toBe(false);
      expect(Policy.canChangeRole('ADMIN', 'a', 'MEMBER', 'b', 'ADMIN')).toBe(false);
      expect(Policy.canChangeRole('ADMIN', 'a', 'MEMBER', 'b', 'VIEWER')).toBe(true);
    });
    it('Owner can demote Admin', () => {
      expect(Policy.canChangeRole('OWNER', 'o', 'ADMIN', 'b', 'VIEWER')).toBe(true);
    });
    it('Member cannot change roles', () => {
      expect(Policy.canChangeRole('MEMBER', 'm', 'VIEWER', 'v', 'MEMBER')).toBe(false);
    });
  });

  describe('canRemoveMember', () => {
    it('follows manage rules and excludes self', () => {
      expect(Policy.canRemoveMember('OWNER', 'o', 'ADMIN', 'a')).toBe(true);
      expect(Policy.canRemoveMember('ADMIN', 'a', 'ADMIN', 'b')).toBe(false);
      expect(Policy.canRemoveMember('ADMIN', 'a', 'VIEWER', 'v')).toBe(true);
      expect(Policy.canRemoveMember('OWNER', 'o', 'OWNER', 'o')).toBe(false);
    });
  });

  describe('boards', () => {
    const priv = { visibility: 'PRIVATE' as const, createdById: 'creator' };
    const shared = { visibility: 'WORKSPACE' as const, createdById: 'creator' };
    it('private board visible to creator and Admin+, not to other Members/Viewers', () => {
      expect(Policy.canViewBoard('MEMBER', 'creator', priv)).toBe(true);
      expect(Policy.canViewBoard('ADMIN', 'x', priv)).toBe(true);
      expect(Policy.canViewBoard('MEMBER', 'x', priv)).toBe(false);
      expect(Policy.canViewBoard('VIEWER', 'x', priv)).toBe(false);
      expect(Policy.canViewBoard('VIEWER', 'x', shared)).toBe(true);
    });
    it('creator demoted to Viewer can no longer manage their board', () => {
      expect(Policy.canManageBoard('MEMBER', 'creator', priv)).toBe(true);
      expect(Policy.canManageBoard('VIEWER', 'creator', priv)).toBe(false);
      expect(Policy.canManageBoard('MEMBER', 'x', priv)).toBe(false);
      expect(Policy.canManageBoard('ADMIN', 'x', priv)).toBe(true);
    });
  });

  it('comments: author edits; author or Admin+ deletes', () => {
    expect(Policy.canEditComment('u', { authorId: 'u' })).toBe(true);
    expect(Policy.canEditComment('x', { authorId: 'u' })).toBe(false);
    expect(Policy.canDeleteComment('MEMBER', 'x', { authorId: 'u' })).toBe(false);
    expect(Policy.canDeleteComment('ADMIN', 'x', { authorId: 'u' })).toBe(true);
  });
});
