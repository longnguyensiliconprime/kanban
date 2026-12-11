import { Transform } from 'class-transformer';
import { IsEmail, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

const normEmail = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class RegisterDto {
  @Transform(normEmail) @IsEmail() @MaxLength(254) email: string;
  @Transform(trim) @IsString() @MinLength(1) @MaxLength(80) name: string;
  /** 8–128 ký tự */
  @IsString() @MinLength(8) @MaxLength(128) password: string;
  @IsOptional() @IsIn(['vi', 'en']) locale?: 'vi' | 'en';
}

export class LoginDto {
  @Transform(normEmail) @IsEmail() @MaxLength(254) email: string;
  @IsString() @MaxLength(128) password: string;
}

export class ChangePasswordDto {
  @IsString() @MaxLength(128) currentPassword: string;
  @IsString() @MinLength(8) @MaxLength(128) newPassword: string;
}

export class UpdateProfileDto {
  @IsOptional() @Transform(trim) @IsString() @MinLength(1) @MaxLength(80) name?: string;
  @IsOptional() @IsIn(['vi', 'en']) locale?: 'vi' | 'en';
}

export class EmailDto {
  @Transform(normEmail) @IsEmail() @MaxLength(254) email: string;
}

export class TokenDto {
  @IsString() @MinLength(20) @MaxLength(100) token: string;
}

export class ResetPasswordDto {
  @IsString() @MinLength(20) @MaxLength(100) token: string;
  @IsString() @MinLength(8) @MaxLength(128) password: string;
}
