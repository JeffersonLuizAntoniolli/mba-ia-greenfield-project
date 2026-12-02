import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { Video, VideoStatus } from '../entities/video.entity';
import { VideoStorage } from '../video-storage';
import {
  notFound,
  UploadError,
  uuidFromPublicId,
} from '../uploads/video-uploads.service';

export class InvalidRange extends Error {}
export function parseRange(header: string | undefined, size: number) {
  if (!header || !header.startsWith('bytes=') || header.includes(','))
    return undefined;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) throw new InvalidRange();
  let start: number;
  let end: number;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) throw new InvalidRange();
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Number(match[2]) : size - 1;
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      end < start
    )
      throw new InvalidRange();
    end = Math.min(end, size - 1);
  }
  if (start >= size || size === 0) throw new InvalidRange();
  return { start, end };
}
@Injectable()
export class VideoReader {
  constructor(
    private readonly db: DataSource,
    private readonly storage: VideoStorage,
  ) {}
  async owned(sub: string, publicId: string) {
    const video = await this.db.getRepository(Video).findOne({
      where: { id: uuidFromPublicId(publicId), channel: { user_id: sub } },
    });
    if (!video) throw notFound();
    return video;
  }
  async status(sub: string, publicId: string) {
    const video = await this.owned(sub, publicId);
    const ready = video.status === VideoStatus.Ready;
    return {
      id: publicId,
      title: video.title,
      status: video.status,
      failureReason: video.failure_reason,
      metadata: ready
        ? {
            sizeBytes: video.size_bytes,
            durationMs: video.duration_ms,
            width: video.width,
            height: video.height,
            container: video.container,
            videoCodec: video.video_codec,
            audioCodec: video.audio_codec,
          }
        : null,
      links: ready
        ? {
            thumbnail: video.publicPath + '/thumbnail',
            stream: video.publicPath + '/stream',
            download: video.publicPath + '/download',
          }
        : null,
    };
  }
  async media(
    sub: string,
    id: string,
    kind: 'thumbnail' | 'stream' | 'download',
    range: string | undefined,
    signal: AbortSignal,
  ) {
    const video = await this.owned(sub, id);
    if (video.status !== VideoStatus.Ready)
      throw new UploadError('VIDEO_NOT_READY', 409, 'Video is not ready');
    const key =
      kind === 'thumbnail'
        ? video.thumbnail_key
        : kind === 'stream'
          ? video.playback_key
          : video.original_key;
    if (!key)
      throw new UploadError('VIDEO_NOT_READY', 409, 'Video is not ready');
    const params = { Bucket: this.storage.bucket, Key: key };
    const head = await this.storage.internal.send(
      new HeadObjectCommand(params),
      { abortSignal: signal },
    );
    const size = head.ContentLength!;
    let interval: ReturnType<typeof parseRange>;
    try {
      interval = kind === 'stream' ? parseRange(range, size) : undefined;
    } catch (error) {
      if (error instanceof InvalidRange)
        return { invalidRange: true as const, size };
      throw error;
    }
    const object = await this.storage.internal.send(
      new GetObjectCommand({
        ...params,
        ...(interval
          ? { Range: 'bytes=' + interval.start + '-' + interval.end }
          : {}),
      }),
      { abortSignal: signal },
    );
    return {
      invalidRange: false as const,
      object,
      size,
      interval,
      type: kind === 'thumbnail' ? 'image/jpeg' : 'video/mp4',
    };
  }
}
