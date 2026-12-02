import {
  Check,
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  Unique,
} from 'typeorm';
import { Video } from './video.entity';

export enum UploadStatus {
  Open = 'OPEN',
  Completed = 'COMPLETED',
  Expired = 'EXPIRED',
}

export interface ManifestPart {
  partNumber: number;
  etag: string;
}

@Entity('video_uploads')
@Unique('uq_video_uploads_owner_key', ['channel_id', 'idempotency_key'])
@Check('ck_video_uploads_bytes', '"expected_bytes" BETWEEN 1 AND 10000000000')
export class VideoUpload {
  @PrimaryColumn('uuid')
  video_id: string;

  @Column('uuid')
  channel_id: string;

  @ManyToOne(() => Video, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn([
    { name: 'video_id', referencedColumnName: 'id' },
    { name: 'channel_id', referencedColumnName: 'channel_id' },
  ])
  video: Video;

  @Column('text')
  idempotency_key: string;

  @Column('text')
  request_fingerprint: string;

  @Column('text', { nullable: true })
  storage_upload_id: string | null;

  @Column('jsonb', { nullable: true })
  completion_parts: ManifestPart[] | null;

  @Column('text')
  object_key: string;

  @Column('bigint')
  expected_bytes: string;

  @Column({
    type: 'enum',
    enum: UploadStatus,
    enumName: 'video_upload_status',
    default: UploadStatus.Open,
  })
  status: UploadStatus;

  @Column('timestamptz')
  expires_at: Date;
}
