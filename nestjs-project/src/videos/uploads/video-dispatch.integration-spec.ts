import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { openIsolatedPostgres } from '../../test/isolated-postgres';
import { User } from '../../users/entities/user.entity';
import { Channel } from '../../channels/entities/channel.entity';
import { VideoStorage } from '../video-storage';
import { VideoPersistence } from '../video-persistence';
import { Video, VideoStatus } from '../entities/video.entity';
import { VideoUpload, UploadStatus } from '../entities/video-upload.entity';
import { VideoOutbox } from '../entities/video-outbox.entity';
import { MultipartStorage } from './multipart-storage';
import { PART_BYTES, VideoUploadsService } from './video-uploads.service';
import {
  UPLOAD_EVENT,
  VideoCompletionService,
} from './video-completion.service';
import { VideoOutboxDispatcher } from './video-outbox-dispatcher';

describe('video completion and dispatch (MinIO, PostgreSQL, Redis)', () => {
  let fixture: Awaited<ReturnType<typeof openIsolatedPostgres>>;
  let storage: VideoStorage;
  let multipart: MultipartStorage;
  let uploads: VideoUploadsService;
  let completion: VideoCompletionService;
  let dispatcher: VideoOutboxDispatcher;
  let queue: Queue;
  let sub: string;
  beforeAll(async () => {
    fixture = await openIsolatedPostgres();
    await fixture.db.runMigrations();
    storage = new VideoStorage(
      new ConfigService({ S3_PUBLIC_ENDPOINT: process.env.S3_ENDPOINT }),
    );
    multipart = new MultipartStorage(storage);
    uploads = new VideoUploadsService(
      fixture.db,
      new VideoPersistence(fixture.db),
      multipart,
    );
    completion = new VideoCompletionService(fixture.db, multipart);
    queue = new Queue('si034-' + randomUUID(), {
      connection: {
        host: process.env.REDIS_HOST,
        port: Number(process.env.REDIS_PORT),
        maxRetriesPerRequest: 1,
      },
    });
    dispatcher = new VideoOutboxDispatcher(fixture.db, queue, completion);
    const nickname = randomUUID();
    const user = await fixture.db
      .getRepository(User)
      .save({ email: nickname + '@test.local', password: 'fixture' });
    await fixture.db
      .getRepository(Channel)
      .save({ user_id: user.id, name: nickname, nickname });
    sub = user.id;
  });
  afterAll(async () => {
    try {
      for (const s of await fixture.db.manager.find(VideoUpload)) {
        for (const id of await multipart.existingIds(s.object_key))
          await multipart.abort(s.object_key, id);
        await multipart.removeObject(s.object_key);
      }
      await queue.obliterate({ force: true });
    } finally {
      await queue?.close();
      storage?.onModuleDestroy();
      await fixture?.close();
    }
  });
  async function upload(sizeBytes = 41) {
    const key = randomUUID();
    const {
      body: { id },
    } = await uploads.start(sub, key, {
      title: 'SI034',
      sizeBytes,
      contentType: 'video/mp4',
    });
    const numbers = Array.from(
      { length: Math.ceil(sizeBytes / PART_BYTES) },
      (_, i) => i + 1,
    );
    const signed = await uploads.sign(sub, id, numbers);
    const parts = await Promise.all(
      signed.parts.map(async (p) => {
        const response = await fetch(p.url, {
          method: 'PUT',
          body: Buffer.alloc(p.sizeBytes, p.partNumber),
        });
        expect(response.status).toBe(200);
        return {
          partNumber: p.partNumber,
          etag: response.headers.get('etag')!,
        };
      }),
    );
    const session = await fixture.db.manager.findOneByOrFail(VideoUpload, {
      idempotency_key: key,
    });
    return { id, session, parts };
  }
  it('rejects reversed parts and assembles the original bytes in order', async () => {
    const { id, session, parts } = await upload(PART_BYTES + 7);
    await expect(
      completion.complete(sub, id, [...parts].reverse()),
    ).rejects.toMatchObject({ errorCode: 'UPLOAD_PARTS_MISMATCH' });
    await completion.complete(sub, id, parts);
    const object = await storage.internal.send(
      new GetObjectCommand({
        Bucket: storage.bucket,
        Key: session.object_key,
        Range: 'bytes=' + String(PART_BYTES - 1) + '-' + String(PART_BYTES),
      }),
    );
    expect(Array.from(await object.Body!.transformToByteArray())).toEqual([
      1, 2,
    ]);
  });
  it('validates count, order, actual sizes and ETags before committing an intent', async () => {
    const { id, session, parts } = await upload();
    for (const bad of [
      [],
      [...parts, ...parts],
      [{ ...parts[0], partNumber: 2 }],
      [{ partNumber: 1, etag: '"wrong"' }],
    ]) {
      await expect(completion.complete(sub, id, bad)).rejects.toMatchObject({
        errorCode: 'UPLOAD_PARTS_MISMATCH',
      });
    }
    await fixture.db.manager.update(VideoUpload, session.video_id, {
      expected_bytes: '42',
    });
    await expect(completion.complete(sub, id, parts)).rejects.toMatchObject({
      errorCode: 'UPLOAD_PARTS_MISMATCH',
    });
    expect(await multipart.objectSize(session.object_key)).toBeNull();
    expect(
      await fixture.db.manager.countBy(VideoOutbox, {
        video_id: session.video_id,
      }),
    ).toBe(0);
  });
  it('accepts concurrent duplicates once and publishes one stable job even after a lost acknowledgement', async () => {
    const { id, session, parts } = await upload();
    const [first, second] = await Promise.all([
      completion.complete(sub, id, parts),
      completion.complete(sub, id, parts),
    ]);
    expect(first).toEqual(second);
    expect(await multipart.objectSize(session.object_key)).toBe(41);
    expect(
      await fixture.db.manager.findOneByOrFail(Video, { id: session.video_id }),
    ).toMatchObject({
      status: VideoStatus.Processing,
      original_key: session.object_key,
      size_bytes: '41',
    });
    expect(
      await fixture.db.manager.findOneByOrFail(VideoUpload, {
        video_id: session.video_id,
      }),
    ).toMatchObject({ status: UploadStatus.Completed });
    const events = await fixture.db.manager.findBy(VideoOutbox, {
      video_id: session.video_id,
    });
    expect(events).toHaveLength(1);
    const event = events[0];
    expect(event.sent_at).toBeNull();
    await expect(
      completion.complete(sub, id, [{ ...parts[0], etag: '"other"' }]),
    ).rejects.toMatchObject({ errorCode: 'UPLOAD_PARTS_MISMATCH' });
    await dispatcher.dispatch();
    // Simulate publication followed by failure to commit sent_at.
    await fixture.db.manager.update(VideoOutbox, event.id, { sent_at: null });
    await Promise.all([dispatcher.dispatch(), dispatcher.dispatch()]);
    const jobs = await queue.getWaiting();
    expect(jobs.filter((job) => job.id === event.id)).toHaveLength(1);
    expect((await queue.getJob(event.id))?.data).toEqual({
      eventId: event.id,
      videoId: session.video_id,
      version: 1,
    });
    expect((await queue.getJob(event.id))?.name).toBe(UPLOAD_EVENT);
    expect(
      (await fixture.db.manager.findOneByOrFail(VideoOutbox, { id: event.id }))
        .sent_at,
    ).not.toBeNull();
    await queue.remove(event.id);
    await dispatcher.dispatch();
    expect(await queue.getJobState(event.id)).toBe('waiting');
  });
  it('recovers automatically after MinIO completes but the database transaction rolls back', async () => {
    const { id, session, parts } = await upload();
    const independent = new MultipartStorage(storage);
    const failure = jest
      .spyOn(multipart, 'complete')
      .mockImplementationOnce(async (key, uploadId, manifest) => {
        await independent.complete(key, uploadId, manifest);
        throw new Error('simulated crash after MinIO');
      });
    try {
      await expect(completion.complete(sub, id, parts)).rejects.toThrow(
        'simulated crash',
      );
    } finally {
      failure.mockRestore();
    }
    expect(
      (
        await fixture.db.manager.findOneByOrFail(Video, {
          id: session.video_id,
        })
      ).status,
    ).toBe(VideoStatus.Draft);
    expect(await multipart.objectSize(session.object_key)).toBe(41);
    await completion.reconcile();
    expect(
      await fixture.db.manager.countBy(VideoOutbox, {
        video_id: session.video_id,
      }),
    ).toBe(1);
    expect(await completion.complete(sub, id, parts)).toEqual({
      id,
      statusUrl: '/videos/' + id,
    });
  });
  it('does not publish an object of the wrong final size', async () => {
    const { id, session, parts } = await upload();
    const head = jest
      .spyOn(multipart, 'objectSize')
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(42);
    try {
      await expect(completion.complete(sub, id, parts)).rejects.toMatchObject({
        errorCode: 'UPLOAD_PARTS_MISMATCH',
      });
    } finally {
      head.mockRestore();
    }
    expect(await multipart.objectSize(session.object_key)).toBeNull();
    expect(
      await fixture.db.manager.countBy(VideoOutbox, {
        video_id: session.video_id,
      }),
    ).toBe(0);
  });
});
