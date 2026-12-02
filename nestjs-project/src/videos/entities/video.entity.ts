import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import { Channel } from '../../channels/entities/channel.entity';

export enum VideoStatus {
  Draft = 'DRAFT',
  Processing = 'PROCESSING',
  Ready = 'READY',
  Error = 'ERROR',
}

@Entity('videos')
@Index('idx_videos_channel', ['channel_id'])
@Unique('uq_videos_id_channel', ['id', 'channel_id'])
export class Video {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column('uuid')
  channel_id: string;

  @ManyToOne(() => Channel, { nullable: false })
  @JoinColumn({ name: 'channel_id' })
  channel: Channel;

  @Column('text')
  title: string;

  @Column({
    type: 'enum',
    enum: VideoStatus,
    enumName: 'video_status',
    default: VideoStatus.Draft,
  })
  status: VideoStatus;

  @Column('text', { nullable: true })
  original_key: string | null;

  @Column('text', { nullable: true })
  playback_key: string | null;

  @Column('text', { nullable: true })
  thumbnail_key: string | null;

  @Column('bigint', { nullable: true })
  size_bytes: string | null;

  @Column('bigint', { nullable: true })
  duration_ms: string | null;

  @Column('integer', { nullable: true })
  width: number | null;

  @Column('integer', { nullable: true })
  height: number | null;

  @Column('text', { nullable: true })
  container: string | null;

  @Column('text', { nullable: true })
  video_codec: string | null;

  @Column('text', { nullable: true })
  audio_codec: string | null;

  @Column('text', { nullable: true })
  failure_reason: string | null;

  @Column('uuid', { nullable: true })
  attempt_id: string | null;

  @Column('integer', { default: 0 })
  processing_attempts: number;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at: Date;

  get publicPath(): string {
    return (
      '/videos/' +
      Buffer.from(this.id.replaceAll('-', ''), 'hex').toString('base64url')
    );
  }
}
