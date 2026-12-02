import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { S3ServiceException } from '@aws-sdk/client-s3';
import { DataSource, Not, IsNull } from 'typeorm';
import { Channel } from '../../channels/entities/channel.entity';
import { Video, VideoStatus } from '../entities/video.entity';
import {
  ManifestPart,
  UploadStatus,
  VideoUpload,
} from '../entities/video-upload.entity';
import { VideoOutbox } from '../entities/video-outbox.entity';
import { MultipartStorage } from './multipart-storage';
import {
  expired,
  notFound,
  PART_BYTES,
  UploadError,
  uuidFromPublicId,
} from './video-uploads.service';

export const UPLOAD_EVENT = 'video.upload.completed.v1';
const mismatch = () =>
  new UploadError(
    'UPLOAD_PARTS_MISMATCH',
    409,
    'Parts do not match the upload',
  );

function matches(a: ManifestPart[], b: ManifestPart[]) {
  return (
    a.length === b.length &&
    a.every((p, i) => p.partNumber === b[i].partNumber && p.etag === b[i].etag)
  );
}

@Injectable()
export class VideoCompletionService {
  private readonly log = new Logger(VideoCompletionService.name);
  constructor(
    private readonly db: DataSource,
    private readonly storage: MultipartStorage,
  ) {}

  async complete(sub: string, id: string, parts: ManifestPart[]) {
    const videoId = uuidFromPublicId(id);
    // Commit the validated manifest before the irreversible call to MinIO.
    await this.db.transaction(async (manager) => {
      const s = await manager.findOne(VideoUpload, {
        where: { video_id: videoId },
        lock: { mode: 'pessimistic_write' },
      });
      if (
        !s ||
        !(await manager.existsBy(Channel, { id: s.channel_id, user_id: sub }))
      )
        throw notFound();
      if (s.status === UploadStatus.Expired) throw expired();
      if (s.completion_parts) {
        if (!matches(s.completion_parts, parts)) throw mismatch();
        return;
      }
      if (s.expires_at.getTime() <= Date.now()) throw expired();
      if (!s.storage_upload_id || s.status !== UploadStatus.Open)
        throw new UploadError('VIDEO_NOT_READY', 409, 'Upload is not open');
      const bytes = Number(s.expected_bytes);
      if (
        parts.length !== Math.ceil(bytes / PART_BYTES) ||
        parts.some((p, i) => p.partNumber !== i + 1)
      )
        throw mismatch();
      const stored = await this.storage.list(s.object_key, s.storage_upload_id);
      if (
        !matches(stored, parts) ||
        stored.some(
          (p, i) =>
            p.sizeBytes !== Math.min(PART_BYTES, bytes - i * PART_BYTES),
        )
      )
        throw mismatch();
      s.completion_parts = parts.map(({ partNumber, etag }) => ({
        partNumber,
        etag,
      }));
      await manager.save(s);
    });
    await this.finish(videoId);
    return { id, statusUrl: '/videos/' + id };
  }

  private async finish(videoId: string) {
    const outcome = await this.db.transaction(async (manager) => {
      const s = await manager.findOneOrFail(VideoUpload, {
        where: { video_id: videoId },
        lock: { mode: 'pessimistic_write' },
      });
      if (s.status === UploadStatus.Completed) return 'accepted';
      if (s.status === UploadStatus.Expired) return 'expired';
      if (!s.completion_parts || !s.storage_upload_id) return 'mismatch';
      let size = await this.storage.objectSize(s.object_key);
      if (size === null) {
        try {
          await this.storage.complete(
            s.object_key,
            s.storage_upload_id,
            s.completion_parts,
          );
        } catch (error) {
          if (
            !(error instanceof S3ServiceException) ||
            ![
              'InvalidPart',
              'InvalidPartOrder',
              'EntityTooSmall',
              'NoSuchUpload',
            ].includes(error.name)
          )
            throw error;
          // A lost successful response can be followed by NoSuchUpload on retry.
          size = await this.storage.objectSize(s.object_key);
          if (size === null) {
            s.completion_parts = null;
            if (error.name === 'NoSuchUpload') s.status = UploadStatus.Expired;
            await manager.save(s);
            return s.status === UploadStatus.Expired ? 'expired' : 'mismatch';
          }
        }
        size = await this.storage.objectSize(s.object_key);
      }
      if (size === null)
        throw new ServiceUnavailableException('Completed object not confirmed');
      if (size !== Number(s.expected_bytes)) {
        await this.storage.removeObject(s.object_key);
        s.status = UploadStatus.Expired;
        await manager.save(s);
        return 'mismatch';
      }
      const result = await manager.update(
        Video,
        { id: videoId, status: VideoStatus.Draft },
        {
          status: VideoStatus.Processing,
          original_key: s.object_key,
          size_bytes: String(size),
        },
      );
      if (result.affected !== 1)
        throw new UploadError('VIDEO_NOT_READY', 409, 'Video is not a draft');
      s.status = UploadStatus.Completed;
      await manager.save(s);
      await manager.insert(VideoOutbox, {
        video_id: videoId,
        event_type: UPLOAD_EVENT,
        version: 1,
      });
      return 'accepted';
    });
    if (outcome === 'expired') throw expired();
    if (outcome === 'mismatch') throw mismatch();
  }

  async reconcile() {
    const pending = await this.db.manager.find(VideoUpload, {
      where: { status: UploadStatus.Open, completion_parts: Not(IsNull()) },
      select: { video_id: true },
    });
    for (const item of pending) {
      try {
        await this.finish(item.video_id);
      } catch {
        this.log.warn('Completion requires retry for ' + item.video_id);
      }
    }
  }
}
