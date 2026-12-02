import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsInt,
  IsString,
  MaxLength,
  Min,
  Matches,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ValidateNested, IsDefined } from 'class-validator';

export class CompletionPartDto {
  @ApiProperty() @IsInt() @Min(1) partNumber: number;
  @ApiProperty()
  @IsString()
  @MaxLength(256)
  @Matches(/^"[^"\r\n]+"$/)
  etag: string;
}
export class CompleteUploadDto {
  @ApiProperty({ type: [CompletionPartDto] })
  @IsDefined()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(597)
  @ValidateNested({ each: true })
  @Type(() => CompletionPartDto)
  parts: CompletionPartDto[];
}
export class AcceptedUploadDto {
  @ApiProperty() id: string;
  @ApiProperty() statusUrl: string;
}

export class StartUploadDto {
  @IsString()
  @Matches(/\S/)
  @MaxLength(255)
  @ApiProperty()
  title: string;

  @IsString()
  @ApiProperty({ example: 'video/mp4' })
  contentType: string;

  @IsInt()
  @Min(1)
  @ApiProperty({ minimum: 1, maximum: 10000000000 })
  sizeBytes: number;
}

export class SignPartsDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  @ApiProperty({ type: [Number], maxItems: 50, uniqueItems: true })
  partNumbers: number[];
}

export class UploadSessionDto {
  @ApiProperty() id: string;
  @ApiProperty({ enum: ['DRAFT'] }) status: string;
  @ApiProperty() partSize: number;
  @ApiProperty() partCount: number;
  @ApiProperty({ format: 'date-time' }) expiresAt: Date;
}

class SignedPartDto {
  @ApiProperty() partNumber: number;
  @ApiProperty() sizeBytes: number;
  @ApiProperty({ format: 'uri' }) url: string;
  @ApiProperty({ format: 'date-time' }) expiresAt: Date;
}

export class SignedPartsDto {
  @ApiProperty({ type: [SignedPartDto] }) parts: SignedPartDto[];
}

class StoredPartDto {
  @ApiProperty() partNumber: number;
  @ApiProperty() sizeBytes: number;
  @ApiProperty() etag: string;
}

export class ConfirmedPartsDto {
  @ApiProperty() id: string;
  @ApiProperty() partSize: number;
  @ApiProperty() partCount: number;
  @ApiProperty({ format: 'date-time' }) expiresAt: Date;
  @ApiProperty({ type: [StoredPartDto] }) parts: StoredPartDto[];
}
