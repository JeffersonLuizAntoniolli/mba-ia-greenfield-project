import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { Video } from './video.entity';

@Entity('video_outbox')
@Unique('uq_video_outbox_event', ['video_id', 'event_type', 'version'])
@Index('idx_video_outbox_pending', ['created_at'], {
  where: '"sent_at" IS NULL',
})
@Check('ck_video_outbox_attempts', '"attempts" >= 0')
@Check('ck_video_outbox_version', '"version" > 0')
export class VideoOutbox {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column('uuid')
  video_id: string;

  @ManyToOne(() => Video, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'video_id' })
  video: Video;

  @Column('text')
  event_type: string;

  @Column('integer')
  version: number;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  @Column('timestamptz', { nullable: true })
  sent_at: Date | null;

  @Column('integer', { default: 0 })
  attempts: number;
}
