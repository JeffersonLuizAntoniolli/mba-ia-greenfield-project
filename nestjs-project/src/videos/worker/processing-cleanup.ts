import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { DataSource, IsNull, Not, MoreThan } from 'typeorm';
import { readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ListObjectsV2Command,
  ListMultipartUploadsCommand,
} from '@aws-sdk/client-s3';
import { VideoStorage } from '../video-storage';
import { Video, VideoStatus } from '../entities/video.entity';
import { ProcessingStorage } from './processing-storage';
import { attemptPrefix } from './video-processing.service';

@Injectable()
export class ProcessingCleanup
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private cursor?: string;
  private readonly log = new Logger(ProcessingCleanup.name);
  constructor(
    private readonly db: DataSource,
    private readonly storage: VideoStorage,
    private readonly files: ProcessingStorage,
  ) {}
  async sweep() {
    const videos = await this.db.getRepository(Video).find({
      where: {
        attempt_id: Not(IsNull()),
        ...(this.cursor ? { id: MoreThan(this.cursor) } : {}),
      },
      order: { id: 'ASC' },
      take: 50,
    });
    for (const video of videos) {
      const Prefix = 'videos/' + video.id + '/attempts/';
      const candidates = new Set<string>();
      let ContinuationToken: string | undefined;
      do {
        const page = await this.storage.internal.send(
          new ListObjectsV2Command({
            Bucket: this.storage.bucket,
            Prefix,
            Delimiter: '/',
            ContinuationToken,
          }),
          { abortSignal: AbortSignal.timeout(10000) },
        );
        for (const item of page.CommonPrefixes ?? [])
          if (item.Prefix) candidates.add(item.Prefix);
        ContinuationToken = page.IsTruncated
          ? page.NextContinuationToken
          : undefined;
      } while (ContinuationToken);
      let KeyMarker: string | undefined;
      let UploadIdMarker: string | undefined;
      do {
        const page = await this.storage.internal.send(
          new ListMultipartUploadsCommand({
            Bucket: this.storage.bucket,
            Prefix,
            KeyMarker,
            UploadIdMarker,
          }),
          { abortSignal: AbortSignal.timeout(10000) },
        );
        for (const item of page.Uploads ?? []) {
          if (item.Key)
            candidates.add(
              item.Key.substring(0, item.Key.lastIndexOf('/') + 1),
            );
        }
        KeyMarker = page.IsTruncated ? page.NextKeyMarker : undefined;
        UploadIdMarker = page.NextUploadIdMarker;
      } while (KeyMarker);
      for (const prefix of candidates) {
        // Re-read after listing: a new attempt may have claimed the video during the scan.
        const current = await this.db
          .getRepository(Video)
          .findOneBy({ id: video.id });
        if (
          current?.playback_key?.startsWith(prefix) ||
          current?.thumbnail_key?.startsWith(prefix) ||
          (current?.status === VideoStatus.Processing &&
            current.attempt_id &&
            prefix === attemptPrefix(current.id, current.attempt_id))
        )
          continue;
        await this.files.cleanPrefix(prefix);
      }
      this.cursor = video.id;
    }
    if (videos.length < 50) this.cursor = undefined;
    // UUID-scoped directories only; do not touch any other application's temporary files.
    for (const name of await readdir(tmpdir())) {
      const match =
        /^streamtube-video-([a-f0-9-]{36})-([a-f0-9-]{36})-[A-Za-z0-9]+$/.exec(
          name,
        );
      if (!match) continue;
      const video = await this.db
        .getRepository(Video)
        .findOneBy({ id: match[1] });
      if (
        video?.status === VideoStatus.Processing &&
        video.attempt_id === match[2]
      )
        continue;
      await rm(join(tmpdir(), name), { recursive: true, force: true });
    }
  }
  onApplicationBootstrap() {
    this.timer = setInterval(() => {
      if (!this.running)
        this.running = this.sweep()
          .catch(() => this.log.warn('Video cleanup unavailable; retrying'))
          .finally(() => {
            this.running = undefined;
          });
    }, 60000);
    this.timer.unref();
  }
  async onApplicationShutdown() {
    clearInterval(this.timer);
    await this.running;
  }
}
