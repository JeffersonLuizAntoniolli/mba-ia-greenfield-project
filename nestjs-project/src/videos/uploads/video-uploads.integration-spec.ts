import { request } from 'node:http';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { openIsolatedPostgres } from '../../test/isolated-postgres';
import { User } from '../../users/entities/user.entity';
import { Channel } from '../../channels/entities/channel.entity';
import { VideoStorage } from '../video-storage';
import { VideoPersistence } from '../video-persistence';
import { Video } from '../entities/video.entity';
import { UploadStatus, VideoUpload } from '../entities/video-upload.entity';
import { MultipartStorage } from './multipart-storage';
import { PART_BYTES, VideoUploadsService } from './video-uploads.service';

describe('multipart upload (PostgreSQL and MinIO)', () => {
  let fixture: Awaited<ReturnType<typeof openIsolatedPostgres>>;
  let storage: VideoStorage;
  let multipart: MultipartStorage;
  let service: VideoUploadsService;
  let sub: string;
  const input = {
    title: 'Upload interrompido',
    contentType: 'video/mp4',
    sizeBytes: PART_BYTES + 65536,
  };

  beforeAll(async () => {
    fixture = await openIsolatedPostgres();
    await fixture.db.runMigrations();
    storage = new VideoStorage(
      new ConfigService({ S3_PUBLIC_ENDPOINT: process.env.S3_ENDPOINT }),
    );
    multipart = new MultipartStorage(storage);
    service = new VideoUploadsService(
      fixture.db,
      new VideoPersistence(fixture.db),
      multipart,
    );
    const nickname = randomUUID();
    const user = await fixture.db
      .getRepository(User)
      .save({ email: nickname + '@test.local', password: 'test' });
    await fixture.db
      .getRepository(Channel)
      .save({ user_id: user.id, name: nickname, nickname });
    sub = user.id;
  });
  afterAll(async () => {
    try {
      for (const s of await fixture.db.getRepository(VideoUpload).find()) {
        for (const id of await multipart.existingIds(s.object_key))
          await multipart.abort(s.object_key, id);
      }
    } finally {
      storage?.onModuleDestroy();
      await fixture?.close();
    }
  });

  it('serializes concurrent starts, persists a draft, and rejects a conflicting replay', async () => {
    const key = randomUUID();
    const [a, b] = await Promise.all([
      service.start(sub, key, input),
      service.start(sub, key, input),
    ]);
    expect([a.created, b.created].sort()).toEqual([false, true]);
    expect(a.body).toEqual(b.body);
    const session = await fixture.db
      .getRepository(VideoUpload)
      .findOneByOrFail({ idempotency_key: key });
    expect(
      await fixture.db
        .getRepository(Video)
        .findOneByOrFail({ id: session.video_id }),
    ).toMatchObject({ status: 'DRAFT' });
    expect(await multipart.existingIds(session.object_key)).toEqual([
      session.storage_upload_id,
    ]);
    await expect(
      service.start(sub, key, { ...input, title: 'Alterado' }),
    ).rejects.toMatchObject({ errorCode: 'IDEMPOTENCY_CONFLICT' });
  });

  it('recovers an upload opened at the storage boundary before its ID was saved', async () => {
    const key = randomUUID();
    let lostId: string | undefined;
    jest.spyOn(multipart, 'open').mockImplementationOnce(async (objectKey) => {
      lostId = await new MultipartStorage(storage).open(objectKey);
      throw new Error('connection lost before commit');
    });
    try {
      await expect(service.start(sub, key, input)).rejects.toThrow(
        'connection lost',
      );
      const recovered = await service.start(sub, key, input);
      expect(recovered.created).toBe(false);
      const session = await fixture.db
        .getRepository(VideoUpload)
        .findOneByOrFail({ idempotency_key: key });
      expect(session.storage_upload_id).toBe(lostId);
      expect(await multipart.existingIds(session.object_key)).toEqual([lostId]);
    } finally {
      jest.restoreAllMocks();
    }
  });

  it('resumes after an interrupted PUT by resending only the missing part', async () => {
    const {
      body: { id },
    } = await service.start(sub, randomUUID(), input);
    const {
      parts: [first, second],
    } = await service.sign(sub, id, [1, 2]);
    const url = new URL(first.url);
    expect(url.searchParams.get('X-Amz-Expires')).toBe('900');
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toContain(
      'content-length',
    );
    const sent = await fetch(first.url, {
      method: 'PUT',
      body: Buffer.alloc(PART_BYTES, 7),
    });
    expect(sent.status).toBe(200);
    const wrongLength = await fetch(second.url, {
      method: 'PUT',
      body: Buffer.alloc(1),
    });
    expect(wrongLength.status).toBe(403);
    const etag = sent.headers.get('etag');
    await new Promise<void>((resolve, reject) => {
      const req = request(second.url, {
        method: 'PUT',
        headers: { 'Content-Length': second.sizeBytes },
      });
      req.on('error', (error: NodeJS.ErrnoException) =>
        error.code === 'ECONNRESET' ? resolve() : reject(error),
      );
      req.once('close', resolve);
      req.write(Buffer.alloc(1024), () => req.destroy());
    });
    const before = await service.list(sub, id);
    expect(before.parts).toEqual([
      { partNumber: 1, sizeBytes: PART_BYTES, etag },
    ]);
    const missing = [1, 2].filter(
      (n) => !before.parts.some((p) => p.partNumber === n),
    );
    const {
      parts: [renewed],
    } = await service.sign(sub, id, missing);
    expect(renewed.partNumber).toBe(2);
    const put = await fetch(renewed.url, {
      method: 'PUT',
      body: Buffer.alloc(65536, 9),
    });
    expect(put.status).toBe(200);
    expect((await service.list(sub, id)).parts).toEqual([
      ...before.parts,
      { partNumber: 2, sizeBytes: 65536, etag: put.headers.get('etag') },
    ]);
  });

  it('bounds the part size and signature lifetime and aborts an expired upload while preserving its draft', async () => {
    const key = randomUUID();
    const {
      body: { id },
    } = await service.start(sub, key, { ...input, sizeBytes: 10000000000 });
    await expect(service.sign(sub, id, [598])).rejects.toMatchObject({
      status: 400,
    });
    const repo = fixture.db.getRepository(VideoUpload);
    const s = await repo.findOneByOrFail({ idempotency_key: key });
    await repo.update(s.video_id, { expires_at: new Date(Date.now() + 60000) });
    const {
      parts: [part],
    } = await service.sign(sub, id, [597]);
    expect(part.sizeBytes).toBe(10000000000 - 596 * PART_BYTES);
    expect(
      Number(new URL(part.url).searchParams.get('X-Amz-Expires')),
    ).toBeLessThanOrEqual(60);
    await repo.update(s.video_id, { expires_at: new Date(Date.now() - 1) });
    await expect(service.list(sub, id)).rejects.toMatchObject({
      errorCode: 'UPLOAD_EXPIRED',
    });
    await service.expireSessions();
    expect(await multipart.existingIds(s.object_key)).toEqual([]);
    expect((await repo.findOneByOrFail({ video_id: s.video_id })).status).toBe(
      UploadStatus.Expired,
    );
    expect(
      (
        await fixture.db
          .getRepository(Video)
          .findOneByOrFail({ id: s.video_id })
      ).status,
    ).toBe('DRAFT');
  });
});
