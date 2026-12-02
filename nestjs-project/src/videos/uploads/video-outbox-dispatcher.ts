import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { DataSource, IsNull, MoreThan, Not } from 'typeorm';
import { VideoOutbox } from '../entities/video-outbox.entity';
import { Video, VideoStatus } from '../entities/video.entity';
import { VIDEO_QUEUE } from '../videos.module';
import {
  UPLOAD_EVENT,
  VideoCompletionService,
} from './video-completion.service';

@Injectable()
export class VideoOutboxDispatcher
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly log = new Logger(VideoOutboxDispatcher.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private cursor?: string;

  constructor(
    private readonly db: DataSource,
    @InjectQueue(VIDEO_QUEUE) private readonly queue: Queue,
    private readonly completion: VideoCompletionService,
  ) {}

  private async publish(event: VideoOutbox) {
    const repo = this.db.getRepository(VideoOutbox);
    await repo.increment({ id: event.id }, 'attempts', 1);
    await this.queue.add(
      event.event_type,
      { eventId: event.id, videoId: event.video_id, version: event.version },
      {
        jobId: event.id,
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
      },
    );
    // A retry after add but before this update reuses the same BullMQ job ID.
    await repo.update(
      { id: event.id, sent_at: IsNull() },
      { sent_at: new Date() },
    );
    this.log.log(
      'Dispatched event ' + event.id + ' for video ' + event.video_id,
    );
  }

  async dispatch() {
    const repo = this.db.getRepository(VideoOutbox);
    const pending = await repo.find({
      where: { event_type: UPLOAD_EVENT, sent_at: IsNull() },
      order: { created_at: 'ASC' },
      take: 50,
    });
    for (const event of pending) await this.publish(event);
    // Also recover accepted work if Redis lost an already acknowledged job.
    const accepted = await repo.find({
      where: {
        event_type: UPLOAD_EVENT,
        sent_at: Not(IsNull()),
        video: { status: VideoStatus.Processing },
        ...(this.cursor ? { id: MoreThan(this.cursor) } : {}),
      },
      order: { id: 'ASC' },
      take: 50,
    });
    for (const event of accepted) {
      const state = await this.queue.getJobState(event.id);
      if (state === 'unknown') await this.publish(event);
      // Covers a process dying on its final attempt, or a failed DB commit.
      if (state === 'failed')
        await this.db
          .getRepository(Video)
          .update(
            { id: event.video_id, status: VideoStatus.Processing },
            { status: VideoStatus.Error, failure_reason: 'PROCESSING_FAILED' },
          );
      this.cursor = event.id;
    }
    if (accepted.length < 50) this.cursor = undefined;
  }

  onApplicationBootstrap() {
    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = this.tick()
        .catch(() =>
          this.log.warn('Video dispatch unavailable; retrying from PostgreSQL'),
        )
        .finally(() => {
          this.running = undefined;
        });
    }, 2000);
    this.timer.unref();
  }
  private async tick() {
    await this.completion.reconcile();
    await this.dispatch();
  }
  async onApplicationShutdown() {
    clearInterval(this.timer);
    await this.running;
  }
}
