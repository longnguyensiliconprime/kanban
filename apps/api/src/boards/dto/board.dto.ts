import { BoardVisibility, Priority } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDate, IsEnum, IsInt, IsOptional, IsString, IsUUID,
  Max, MaxLength, Min, MinLength, ValidateIf,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateBoardDto {
  @Transform(trim) @IsString() @MinLength(1) @MaxLength(100) name: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @IsOptional() @IsEnum(BoardVisibility) visibility?: BoardVisibility;
  /** Tên các cột khởi tạo (client gửi theo ngôn ngữ người dùng). */
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) @MaxLength(60, { each: true })
  columns?: string[];
}

export class UpdateBoardDto {
  @IsOptional() @Transform(trim) @IsString() @MinLength(1) @MaxLength(100) name?: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @IsOptional() @IsEnum(BoardVisibility) visibility?: BoardVisibility;
}

export class ListBoardsQuery {
  @IsOptional() @Transform(({ value }) => value === 'true' || value === true) @IsBoolean() archived?: boolean;
}

export class ColumnDto {
  @Transform(trim) @IsString() @MinLength(1) @MaxLength(60) name: string;
}

export class ReorderColumnsDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @IsUUID('all', { each: true }) columnIds: string[];
}

export class CreateCardDto {
  @Transform(trim) @IsString() @MinLength(1) @MaxLength(200) title: string;
  @IsOptional() @IsString() @MaxLength(20000) description?: string;
  @IsOptional() @IsEnum(Priority) priority?: Priority;
  @IsOptional() @IsUUID() assigneeId?: string;
  @IsOptional() @Type(() => Date) @IsDate() dueDate?: Date;
}

export class UpdateCardDto {
  @IsOptional() @Transform(trim) @IsString() @MinLength(1) @MaxLength(200) title?: string;
  @IsOptional() @IsString() @MaxLength(20000) description?: string;
  @IsOptional() @IsEnum(Priority) priority?: Priority;
  /** null = bỏ phân công */
  @ValidateIf((_, v) => v !== null && v !== undefined) @IsUUID() assigneeId?: string | null;
  /** null = xóa hạn chót */
  @ValidateIf((_, v) => v !== null && v !== undefined) @Type(() => Date) @IsDate() dueDate?: Date | null;
  /**
   * Phiên bản thẻ mà client đang nhìn thấy (tùy chọn). Có giá trị → server phát hiện khi request này
   * ghi đè thay đổi của người khác, báo cho cả hai bên. Không chặn ghi (last-write-wins).
   */
  @IsOptional() @IsInt() @Min(0) baseVersion?: number;
}

export class MoveCardDto {
  @IsUUID() columnId: string;
  @IsInt() @Min(0) @Max(100000) index: number;
  @IsOptional() @IsInt() @Min(0) baseVersion?: number;
}

export class CommentDto {
  @IsString() @MinLength(1) @MaxLength(5000) body: string;
}
