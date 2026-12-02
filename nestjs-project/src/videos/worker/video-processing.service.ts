import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, statfs } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UnrecoverableError } from 'bullmq';
import { Video, VideoStatus } from '../entities/video.entity';
import { VideoOutbox } from '../entities/video-outbox.entity';
import { UPLOAD_EVENT } from '../uploads/video-completion.service';
import { InvalidMedia, VideoMedia } from './video-media';
import { ProcessingStorage } from './processing-storage';

export interface VideoJob {
  videoId: string;
  eventId: string;
  version: number;
}
export function attemptPrefix(videoId: string, attemptId: string) {
  return 'videos/' + videoId + '/attempts/' + attemptId + '/';
}

@Injectable()
export class VideoProcessingService {
  private readonly log = new Logger(VideoProcessingService.name);
  constructor(
    private readonly db: DataSource,
    private readonly storage: ProcessingStorage,
    private readonly media: VideoMedia,
  ) {}

  private async claim(data: VideoJob) {
    return this.db.transaction(async (manager) => {
      const event = await manager.findOneBy(VideoOutbox, {
        id: data.eventId,
        video_id: data.videoId,
        version: data.version,
        event_type: UPLOAD_EVENT,
      });
      if (!event || data.version !== 1)
        throw new UnrecoverableError('INVALID_VIDEO_EVENT');
      const video = await manager.findOne(Video, {
        where: { id: data.videoId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!video || video.status !== VideoStatus.Processing) return null;
      if (video.processing_attempts >= 3) {
        video.status = VideoStatus.Error;
        video.failure_reason = 'PROCESSING_FAILED';
        await manager.save(video);
        return { video, previous: video.attempt_id, exhausted: true };
      }
      const previous = video.attempt_id;
      video.attempt_id = randomUUID();
      video.processing_attempts += 1;
      await manager.save(video);
      return { video, previous, exhausted: false };
    });
  }

  private async cleanIfUnreferenced(videoId: string, attemptId: string) {
    const prefix = attemptPrefix(videoId, attemptId);
    // If commit acknowledgement was lost, never delete the successfully promoted outputs.
    const current = await this.db
      .getRepository(Video)
      .findOneBy({ id: videoId });
    if (
      current?.playback_key?.startsWith(prefix) ||
      current?.thumbnail_key?.startsWith(prefix)
    )
      return;
    await this.storage.cleanPrefix(prefix);
  }

  async process(data: VideoJob) {
    const started = Date.now();
    const claim = await this.claim(data);
    if (!claim) return 'already-terminal';
    const { video, previous } = claim;
    if (claim.exhausted) {
      if (previous) await this.cleanIfUnreferenced(video.id, previous);
      throw new UnrecoverableError('PROCESSING_FAILED');
    }
    const attemptId = video.attempt_id!;
    const prefix = attemptPrefix(video.id, attemptId);
    let directory: string | undefined;
    let result = 'retry';
    try {
      if (previous) await this.cleanIfUnreferenced(video.id, previous);
      if (!video.original_key || !video.size_bytes) throw new InvalidMedia();
      const size = Number(video.size_bytes);
      const space = await statfs(tmpdir());
      if (space.bavail * space.bsize < size * 2.2 + 100 * 1024 * 1024)
        throw new Error('INSUFFICIENT_DISK');
      directory = await mkdtemp(
        join(tmpdir(), 'streamtube-video-' + video.id + '-' + attemptId + '-'),
      );
      const input = join(directory, 'original.mp4');
      await this.storage.download(video.original_key, input, size);
      const { metadata, playback, thumbnail } = await this.media.prepare(
        input,
        directory,
        size,
      );
      const playbackKey = prefix + 'playback.mp4';
      const thumbnailKey = prefix + 'thumbnail.jpg';
      await this.storage.upload(playbackKey, playback, 'video/mp4');
      await this.storage.upload(thumbnailKey, thumbnail, 'image/jpeg');
      const saved = await this.db.getRepository(Video).update(
        {
          id: video.id,
          status: VideoStatus.Processing,
          attempt_id: attemptId,
        },
        {
          ...metadata,
          playback_key: playbackKey,
          thumbnail_key: thumbnailKey,
          status: VideoStatus.Ready,
          failure_reason: null,
        },
      );
      result = saved.affected === 1 ? 'ready' : 'superseded';
      return result;
    } catch (error) {
      const invalid = error instanceof InvalidMedia;
      const reason = invalid
        ? 'INVALID_MEDIA'
        : error instanceof Error &&
            ['PROCESSING_TIMEOUT', 'INSUFFICIENT_DISK'].includes(error.message)
          ? error.message
          : 'PROCESSING_FAILED';
      if (invalid || video.processing_attempts >= 3) {
        await this.db.getRepository(Video).update(
          {
            id: video.id,
            status: VideoStatus.Processing,
            attempt_id: attemptId,
          },
          { status: VideoStatus.Error, failure_reason: reason },
        );
        result = 'error';
        throw new UnrecoverableError(reason);
      }
      throw new Error(reason);
    } finally {
      // A cleanup failure is retried on the next attempt/reconciliation, never overwrites READY.
      await this.cleanIfUnreferenced(video.id, attemptId).catch(() =>
        this.log.warn(
          'Artifact cleanup deferred for video ' +
            video.id +
            ' attempt ' +
            attemptId,
        ),
      );
      if (directory) await rm(directory, { recursive: true, force: true });
      this.log.log(
        JSON.stringify({
          videoId: video.id,
          eventId: data.eventId,
          attemptId,
          attempt: video.processing_attempts,
          elapsedMs: Date.now() - started,
          result,
        }),
      );
    }
  }
}
