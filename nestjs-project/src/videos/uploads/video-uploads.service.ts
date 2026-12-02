import {
  BadRequestException,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DataSource, LessThanOrEqual, IsNull } from 'typeorm';
import { DomainException } from '../../common/exceptions/domain.exception';
import { Channel } from '../../channels/entities/channel.entity';
import { VideoPersistence } from '../video-persistence';
import { UploadStatus, VideoUpload } from '../entities/video-upload.entity';
import { VideoStatus } from '../entities/video.entity';
import { StartUploadDto } from './upload.dto';
import { MultipartStorage } from './multipart-storage';

export const PART_BYTES = 16 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
export class UploadError extends DomainException {}
export const notFound = () =>
  new UploadError('VIDEO_NOT_FOUND', 404, 'Video not found');
export const expired = () =>
  new UploadError('UPLOAD_EXPIRED', 410, 'Upload session expired');

export function uuidFromPublicId(id: string) {
  const bytes = Buffer.from(id, 'base64url');
  if (bytes.length !== 16 || bytes.toString('base64url') !== id)
    throw notFound();
  return bytes
    .toString('hex')
    .replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');
}

@Injectable()
export class VideoUploadsService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(VideoUploadsService.name);
  private timer?: NodeJS.Timeout;
  private cleaning?: Promise<void>;
  constructor(
    private readonly db: DataSource,
    private readonly drafts: VideoPersistence,
    private readonly storage: MultipartStorage,
  ) {}

  async start(sub: string, key: string | undefined, input: StartUploadDto) {
    if (!key || !key.trim() || key.length > 255)
      throw new BadRequestException(
        'Idempotency-Key is required (max 255 characters)',
      );
    if (!Number.isSafeInteger(input.sizeBytes) || input.sizeBytes < 1)
      throw new BadRequestException('Invalid sizeBytes');
    if (input.sizeBytes > 10000000000)
      throw new UploadError('VIDEO_TOO_LARGE', 413, 'Maximum size is 10 GB');
    if (input.contentType !== 'video/mp4')
      throw new UploadError(
        'VIDEO_FORMAT_UNSUPPORTED',
        415,
        'Expected video/mp4',
      );
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([input.title, input.contentType, input.sizeBytes]))
      .digest('hex');
    const reservation = await this.db.transaction(async (manager) => {
      const channel = await manager.findOne(Channel, {
        where: { user_id: sub },
        lock: { mode: 'pessimistic_write' },
      });
      if (!channel) throw notFound();
      const previous = await manager.findOneBy(VideoUpload, {
        channel_id: channel.id,
        idempotency_key: key,
      });
      if (previous) {
        if (previous.request_fingerprint !== fingerprint)
          throw new UploadError(
            'IDEMPOTENCY_CONFLICT',
            409,
            'Key already used with different parameters',
          );
        return { id: previous.video_id, created: false };
      }
      const video = await this.drafts.createDraft(
        { sub },
        input.title,
        manager,
      );
      await manager.insert(VideoUpload, {
        video_id: video.id,
        channel_id: channel.id,
        idempotency_key: key,
        request_fingerprint: fingerprint,
        expected_bytes: String(input.sizeBytes),
        object_key: 'videos/' + video.id + '/original.mp4',
        expires_at: new Date(Date.now() + DAY_MS),
      });
      return { id: video.id, created: true };
    });
    const session = await this.db.transaction(async (manager) => {
      const upload = await manager.findOneOrFail(VideoUpload, {
        where: { video_id: reservation.id },
        lock: { mode: 'pessimistic_write' },
      });
      this.assertOpen(upload);
      if (!upload.storage_upload_id) {
        upload.storage_upload_id = await this.storage.open(upload.object_key);
        await manager.save(upload);
      }
      return upload;
    });
    const id = Buffer.from(
      session.video_id.replaceAll('-', ''),
      'hex',
    ).toString('base64url');
    return {
      created: reservation.created,
      body: {
        id,
        status: VideoStatus.Draft,
        partSize: PART_BYTES,
        partCount: Math.ceil(input.sizeBytes / PART_BYTES),
        expiresAt: session.expires_at,
      },
    };
  }

  private assertOpen(upload: VideoUpload) {
    if (upload.completion_parts)
      throw new UploadError('VIDEO_NOT_READY', 409, 'Finalization has started');
    if (
      upload.status === UploadStatus.Expired ||
      upload.expires_at.getTime() <= Date.now()
    )
      throw expired();
    if (upload.status !== UploadStatus.Open)
      throw new UploadError('VIDEO_NOT_READY', 409, 'Upload session is closed');
  }

  private async owned(sub: string, id: string) {
    const upload = await this.db.manager.findOne(VideoUpload, {
      where: {
        video_id: uuidFromPublicId(id),
        video: { channel: { user_id: sub } },
      },
      relations: { video: true },
    });
    if (!upload) throw notFound();
    this.assertOpen(upload);
    if (upload.video.status !== VideoStatus.Draft || !upload.storage_upload_id)
      throw new UploadError('VIDEO_NOT_READY', 409, 'Upload is not ready');
    return { ...upload, storage_upload_id: upload.storage_upload_id };
  }

  async sign(sub: string, id: string, numbers: number[]) {
    const s = await this.owned(sub, id);
    const bytes = Number(s.expected_bytes),
      count = Math.ceil(bytes / PART_BYTES);
    if (numbers.some((n) => !Number.isInteger(n) || n < 1 || n > count))
      throw new BadRequestException('Part number outside upload');
    const now = new Date();
    const ttl = Math.min(
      900,
      Math.floor((s.expires_at.getTime() - now.getTime()) / 1000),
    );
    if (ttl < 1) throw expired();
    return {
      parts: await Promise.all(
        numbers.map((n) =>
          this.storage.sign(
            s.object_key,
            s.storage_upload_id,
            n,
            Math.min(PART_BYTES, bytes - (n - 1) * PART_BYTES),
            ttl,
            now,
          ),
        ),
      ),
    };
  }

  async list(sub: string, id: string) {
    const s = await this.owned(sub, id);
    return {
      id,
      partSize: PART_BYTES,
      partCount: Math.ceil(Number(s.expected_bytes) / PART_BYTES),
      expiresAt: s.expires_at,
      parts: await this.storage.list(s.object_key, s.storage_upload_id),
    };
  }

  async expireSessions() {
    const rows = await this.db.manager.find(VideoUpload, {
      where: {
        status: UploadStatus.Open,
        expires_at: LessThanOrEqual(new Date()),
        completion_parts: IsNull(),
      },
      order: { expires_at: 'ASC' },
      select: { video_id: true },
      take: 100,
    });
    for (const row of rows) {
      try {
        await this.db.transaction(async (manager) => {
          const s = await manager.findOne(VideoUpload, {
            where: {
              video_id: row.video_id,
              status: UploadStatus.Open,
              completion_parts: IsNull(),
            },
            lock: { mode: 'pessimistic_write' },
          });
          if (!s || s.expires_at.getTime() > Date.now()) return;
          const ids = new Set(await this.storage.existingIds(s.object_key));
          if (s.storage_upload_id) ids.add(s.storage_upload_id);
          for (const id of ids) await this.storage.abort(s.object_key, id);
          s.status = UploadStatus.Expired;
          await manager.save(s);
        });
      } catch {
        this.logger.warn('Will retry cleanup for video ' + row.video_id);
      }
    }
  }

  onApplicationBootstrap() {
    this.timer = setInterval(() => {
      if (!this.cleaning)
        this.cleaning = this.expireSessions()
          .catch(() => this.logger.warn('Upload cleanup unavailable'))
          .finally(() => {
            this.cleaning = undefined;
          });
    }, 60000);
    this.timer.unref();
  }

  async onApplicationShutdown() {
    clearInterval(this.timer);
    await this.cleaning;
  }
}
