import { randomUUID, createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '@nestjs/config';
import { Queue, QueueEvents, Worker } from 'bullmq';
import {
  PutObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  CreateMultipartUploadCommand,
  ListMultipartUploadsCommand,
} from '@aws-sdk/client-s3';
import { openIsolatedPostgres } from '../../test/isolated-postgres';
import { User } from '../../users/entities/user.entity';
import { Channel } from '../../channels/entities/channel.entity';
import { Video, VideoStatus } from '../entities/video.entity';
import { VideoOutbox } from '../entities/video-outbox.entity';
import { VideoStorage } from '../video-storage';
import {
  VideoCompletionService,
  UPLOAD_EVENT,
} from '../uploads/video-completion.service';
import { MultipartStorage } from '../uploads/multipart-storage';
import { VideoOutboxDispatcher } from '../uploads/video-outbox-dispatcher';
import { ProcessingStorage } from './processing-storage';
import { ProcessingCleanup } from './processing-cleanup';
import { VideoMedia } from './video-media';
import {
  VideoJob,
  VideoProcessingService,
  attemptPrefix,
} from './video-processing.service';
import { VideoProcessor } from './video-processor';

jest.setTimeout(60000);
describe('video worker with PostgreSQL, MinIO, Redis and FFmpeg', () => {
  let fixture: Awaited<ReturnType<typeof openIsolatedPostgres>>;
  let storage: VideoStorage;
  let files: ProcessingStorage;
  let media: VideoMedia;
  let service: VideoProcessingService;
  let cleanup: ProcessingCleanup;
  let queue: Queue<VideoJob>;
  let events: QueueEvents;
  let worker: Worker;
  let dispatcher: VideoOutboxDispatcher;
  let directory: string;
  let channelId: string;
  let valid: Buffer;
  let silent: Buffer;
  let audioOnly: Buffer;
  let unsupported: Buffer;
  const keys = new Set<string>();
  beforeAll(async () => {
    fixture = await openIsolatedPostgres();
    await fixture.db.runMigrations();
    storage = new VideoStorage(new ConfigService());
    files = new ProcessingStorage(storage);
    media = new VideoMedia();
    service = new VideoProcessingService(fixture.db, files, media);
    cleanup = new ProcessingCleanup(fixture.db, storage, files);
    const connection = {
      host: process.env.REDIS_HOST,
      port: Number(process.env.REDIS_PORT),
      maxRetriesPerRequest: null,
    };
    queue = new Queue('si035-' + randomUUID(), { connection });
    events = new QueueEvents(queue.name, { connection });
    const processor = new VideoProcessor(service);
    worker = new Worker<VideoJob>(queue.name, (job) => processor.process(job), {
      connection,
      concurrency: 1,
    });
    await Promise.all([worker.waitUntilReady(), events.waitUntilReady()]);
    dispatcher = new VideoOutboxDispatcher(
      fixture.db,
      queue,
      new VideoCompletionService(fixture.db, new MultipartStorage(storage)),
    );
    const nickname = randomUUID();
    const user = await fixture.db
      .getRepository(User)
      .save({ email: nickname + '@test.local', password: 'fixture' });
    channelId = (
      await fixture.db
        .getRepository(Channel)
        .save({ user_id: user.id, name: nickname, nickname })
    ).id;
    directory = await mkdtemp(join(tmpdir(), 'si035-fixtures-'));
    const source = [
      '-nostdin',
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=160x120:rate=25',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=1000:sample_rate=44100',
      '-t',
      '2',
      '-c:v',
      'libx264',
      '-threads',
      '1',
      '-c:a',
      'aac',
    ];
    await media.command('ffmpeg', [...source, join(directory, 'valid.mp4')]);
    await media.command('ffmpeg', [
      ...source,
      '-an',
      join(directory, 'silent.mp4'),
    ]);
    await media.command('ffmpeg', [
      ...source,
      '-vn',
      join(directory, 'audio.mp4'),
    ]);
    await media.command('ffmpeg', [
      ...source,
      '-c:v',
      'mpeg4',
      join(directory, 'unsupported.mp4'),
    ]);
    valid = await readFile(join(directory, 'valid.mp4'));
    silent = await readFile(join(directory, 'silent.mp4'));
    audioOnly = await readFile(join(directory, 'audio.mp4'));
    unsupported = await readFile(join(directory, 'unsupported.mp4'));
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });
  afterAll(async () => {
    await worker?.close();
    await events?.close();
    if (queue) {
      await queue.obliterate({ force: true });
      await queue.close();
    }
    if (fixture?.db.isInitialized) {
      for (const video of await fixture.db.getRepository(Video).find())
        await files.cleanPrefix('videos/' + video.id + '/');
    }
    for (const key of keys) await files.cleanPrefix(key);
    storage?.onModuleDestroy();
    if (directory) await rm(directory, { recursive: true, force: true });
    await fixture?.close();
  });
  async function seed(body: Buffer) {
    const id = randomUUID();
    const key = 'videos/' + id + '/original.mp4';
    await storage.internal.send(
      new PutObjectCommand({ Bucket: storage.bucket, Key: key, Body: body }),
    );
    const video = await fixture.db.getRepository(Video).save({
      id,
      channel_id: channelId,
      title: 'worker fixture',
      status: VideoStatus.Processing,
      original_key: key,
      size_bytes: String(body.length),
    });
    const event = await fixture.db
      .getRepository(VideoOutbox)
      .save({ video_id: id, event_type: UPLOAD_EVENT, version: 1 });
    return { video, data: { videoId: id, eventId: event.id, version: 1 } };
  }
  async function enqueue(data: VideoJob) {
    return queue.add(UPLOAD_EVENT, data, {
      jobId: data.eventId,
      attempts: 3,
      backoff: { type: 'exponential', delay: 100 },
    });
  }
  const row = (id: string) =>
    fixture.db.getRepository(Video).findOneByOrFail({ id });
  async function get(key: string) {
    const response = await storage.internal.send(
      new GetObjectCommand({ Bucket: storage.bucket, Key: key }),
    );
    return Buffer.from(await response.Body!.transformToByteArray());
  }
  async function outputs(id: string) {
    const response = await storage.internal.send(
      new ListObjectsV2Command({
        Bucket: storage.bucket,
        Prefix: 'videos/' + id + '/attempts/',
      }),
    );
    return (response.Contents ?? []).map((o) => o.Key).sort();
  }
  async function noTemps(id: string) {
    expect(
      (await readdir(tmpdir())).filter((n) =>
        n.startsWith('streamtube-video-' + id),
      ),
    ).toEqual([]);
  }
  it.each([true, false])(
    'produces readable metadata, faststart playback and JPEG (audio %s)',
    async (hasAudio) => {
      const original = hasAudio ? valid : silent;
      expect(original.indexOf(Buffer.from('moov'))).toBeGreaterThan(
        original.indexOf(Buffer.from('mdat')),
      );
      const { video, data } = await seed(original);
      // Exercise the actual outbox publisher, then the real BullMQ consumer.
      await dispatcher.dispatch();
      const job = (await queue.getJob(data.eventId))!;
      expect(await job.waitUntilFinished(events, 30000)).toBe('ready');
      const saved = await row(video.id);
      expect(saved).toMatchObject({
        status: VideoStatus.Ready,
        width: 160,
        height: 120,
        video_codec: 'h264',
        audio_codec: hasAudio ? 'aac' : null,
        container: 'mp4',
        size_bytes: String(original.length),
        processing_attempts: 1,
      });
      expect(Math.abs(Number(saved.duration_ms) - 2000)).toBeLessThanOrEqual(
        40,
      );
      const jpeg = await get(saved.thumbnail_key!);
      expect(jpeg.subarray(0, 2).toString('hex')).toBe('ffd8');
      const thumbPath = join(directory, 'checked.jpg');
      await writeFile(thumbPath, jpeg);
      await media.command('ffmpeg', [
        '-v',
        'error',
        '-xerror',
        '-i',
        thumbPath,
        '-frames:v',
        '1',
        '-f',
        'null',
        '-',
      ]);
      const playback = await get(saved.playback_key!);
      expect(playback.indexOf(Buffer.from('moov'))).toBeLessThan(
        playback.indexOf(Buffer.from('mdat')),
      );
      expect(
        createHash('sha256')
          .update(await get(saved.original_key!))
          .digest('hex'),
      ).toBe(createHash('sha256').update(original).digest('hex'));
      expect(await service.process(data)).toBe('already-terminal');
      expect(await outputs(video.id)).toEqual(
        [saved.playback_key, saved.thumbnail_key].sort(),
      );
      expect((await row(video.id)).processing_attempts).toBe(1);
      await noTemps(video.id);
    },
  );
  it.each(['unreadable', 'audio-only', 'wrong-codec', 'truncated'])(
    'rejects %s media without retry',
    async (kind) => {
      const body =
        kind === 'unreadable'
          ? Buffer.from('not a video')
          : kind === 'audio-only'
            ? audioOnly
            : kind === 'wrong-codec'
              ? unsupported
              : valid.subarray(0, valid.length / 2);
      const { video, data } = await seed(body);
      const job = await enqueue(data);
      await expect(job.waitUntilFinished(events, 30000)).rejects.toThrow(
        'INVALID_MEDIA',
      );
      expect(await row(video.id)).toMatchObject({
        status: VideoStatus.Error,
        failure_reason: 'INVALID_MEDIA',
        processing_attempts: 1,
        playback_key: null,
      });
      expect((await queue.getJob(job.id!))!.attemptsMade).toBe(1);
      expect(await outputs(video.id)).toEqual([]);
      await noTemps(video.id);
    },
  );
  it('retries a transient storage failure and discards partial outputs', async () => {
    const actual = new ProcessingStorage(storage);
    let fail = true;
    jest.spyOn(files, 'upload').mockImplementation((key, path, type) => {
      if (key.endsWith('thumbnail.jpg') && fail) {
        fail = false;
        return Promise.reject(new Error('ECONNRESET'));
      }
      return actual.upload(key, path, type);
    });
    const { video, data } = await seed(valid);
    const job = await enqueue(data);
    expect(await job.waitUntilFinished(events, 30000)).toBe('ready');
    const saved = await row(video.id);
    expect(saved.processing_attempts).toBe(2);
    expect((await queue.getJob(job.id!))!.attemptsMade).toBe(2);
    expect(await outputs(video.id)).toEqual(
      [saved.playback_key, saved.thumbnail_key].sort(),
    );
    await noTemps(video.id);
  });
  it('stops after three transient failures and preserves the failed job', async () => {
    jest.spyOn(files, 'download').mockRejectedValue(new Error('ECONNREFUSED'));
    const { video, data } = await seed(valid);
    const job = await enqueue(data);
    await expect(job.waitUntilFinished(events, 30000)).rejects.toThrow(
      'PROCESSING_FAILED',
    );
    expect(await row(video.id)).toMatchObject({
      status: VideoStatus.Error,
      processing_attempts: 3,
      failure_reason: 'PROCESSING_FAILED',
    });
    expect((await queue.getJob(job.id!))!.attemptsMade).toBe(3);
    expect(await job.getState()).toBe('failed');
    await noTemps(video.id);
  });
  it.each([false, true])(
    'fences an old attempt without overwriting READY (late failure %s)',
    async (lateFailure) => {
      const { video, data } = await seed(valid);
      const actual = new ProcessingStorage(storage);
      let overlap = true;
      jest
        .spyOn(files, 'upload')
        .mockImplementation(async (key, path, type) => {
          if (overlap && key.endsWith('thumbnail.jpg')) {
            overlap = false;
            expect(await service.process(data)).toBe('ready');
            if (lateFailure) throw new Error('ECONNRESET');
          }
          return actual.upload(key, path, type);
        });
      if (lateFailure)
        await expect(service.process(data)).rejects.toThrow(
          'PROCESSING_FAILED',
        );
      else expect(await service.process(data)).toBe('superseded');
      const saved = await row(video.id);
      expect(saved).toMatchObject({
        status: VideoStatus.Ready,
        processing_attempts: 2,
      });
      expect(await outputs(video.id)).toEqual(
        [saved.playback_key, saved.thumbnail_key].sort(),
      );
      await noTemps(video.id);
    },
  );
  it('classifies a killed FFmpeg process as transient timeout', async () => {
    await expect(
      media.command(
        'ffmpeg',
        [
          '-nostdin',
          '-v',
          'error',
          '-re',
          '-f',
          'lavfi',
          '-i',
          'color=size=16x16:rate=1',
          '-t',
          '10',
          '-f',
          'null',
          '-',
        ],
        100,
      ),
    ).rejects.toThrow('PROCESSING_TIMEOUT');
  });
  it('keeps the durable attempt limit when Redis work is recreated', async () => {
    const { video, data } = await seed(valid);
    await fixture.db
      .getRepository(Video)
      .update(video.id, { processing_attempts: 3 });
    const job = await enqueue(data);
    await expect(job.waitUntilFinished(events, 30000)).rejects.toThrow(
      'PROCESSING_FAILED',
    );
    expect(await row(video.id)).toMatchObject({
      status: VideoStatus.Error,
      processing_attempts: 3,
    });
  });
  it('reconciles terminal queue failure and removes orphan objects, multipart and temporary files', async () => {
    const { video, data } = await seed(valid);
    const stale = randomUUID();
    const prefix = attemptPrefix(video.id, stale);
    await storage.internal.send(
      new PutObjectCommand({
        Bucket: storage.bucket,
        Key: prefix + 'partial',
        Body: 'orphan',
      }),
    );
    await storage.internal.send(
      new CreateMultipartUploadCommand({
        Bucket: storage.bucket,
        Key: prefix + 'unfinished',
      }),
    );
    const temp = await mkdtemp(
      join(tmpdir(), 'streamtube-video-' + video.id + '-' + stale + '-'),
    );
    await writeFile(join(temp, 'partial'), 'orphan');
    await fixture.db
      .getRepository(Video)
      .update(video.id, { attempt_id: stale });
    // A terminal job whose final DB acknowledgement was lost.
    const job = await queue.add('unknown-event', data, { jobId: data.eventId });
    await expect(job.waitUntilFinished(events, 30000)).rejects.toThrow(
      'INVALID_VIDEO_EVENT',
    );
    await fixture.db
      .getRepository(VideoOutbox)
      .update(data.eventId, { sent_at: new Date() });
    await dispatcher.dispatch();
    expect((await row(video.id)).status).toBe(VideoStatus.Error);
    await cleanup.sweep();
    expect(await outputs(video.id)).toEqual([]);
    const uploads = await storage.internal.send(
      new ListMultipartUploadsCommand({
        Bucket: storage.bucket,
        Prefix: prefix,
      }),
    );
    expect(uploads.Uploads ?? []).toHaveLength(0);
    await noTemps(video.id);
    // Earlier READY outputs must remain intact.
    for (const ready of await fixture.db
      .getRepository(Video)
      .findBy({ status: VideoStatus.Ready }))
      expect(await outputs(ready.id)).toEqual(
        [ready.playback_key, ready.thumbnail_key].sort(),
      );
  });
});
