import { Transform } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';
import { Role } from '@prisma/client';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const ASSIGNABLE = ['ADMIN', 'MEMBER', 'VIEWER'] as const;

export class CreateWorkspaceDto {
  @Transform(trim) @IsString() @MinLength(1) @MaxLength(80) name: string;
}
export class UpdateWorkspaceDto extends CreateWorkspaceDto {}

export class DeleteWorkspaceDto {
  /** Phải nhập đúng tên workspace để xác nhận xóa. */
  @IsString() confirmName: string;
}

export class ChangeRoleDto {
  @IsIn(ASSIGNABLE) role: Exclude<Role, 'OWNER'>;
}

export class TransferOwnershipDto {
  @IsUUID() userId: string;
}

export class CreateInviteDto {
  @IsIn(ASSIGNABLE) role: Exclude<Role, 'OWNER'>;
  /** Số ngày hiệu lực, 1–30 (mặc định 7). */
  @IsOptional() @IsInt() @Min(1) @Max(30) expiresInDays?: number;
  /** Số lần dùng tối đa; bỏ trống = không giới hạn. */
  @IsOptional() @IsInt() @Min(1) @Max(1000) maxUses?: number;
}
