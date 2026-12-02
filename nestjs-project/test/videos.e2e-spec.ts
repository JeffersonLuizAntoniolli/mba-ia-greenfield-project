import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { DataSource } from 'typeorm';
import { Queue, Worker } from 'bullmq';
import request from 'supertest';
import type { App } from 'supertest/types';
import type { Response as BinaryResponse } from 'superagent';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppModule } from '../src/app.module';
import { openIsolatedPostgres } from '../src/test/isolated-postgres';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { User } from '../src/users/entities/user.entity';
import { Channel } from '../src/channels/entities/channel.entity';
import { Video } from '../src/videos/entities/video.entity';
import { VideoStorage } from '../src/videos/video-storage';
import { VideoMedia } from '../src/videos/worker/video-media';
import { ProcessingStorage } from '../src/videos/worker/processing-storage';
import {
  VideoJob,
  VideoProcessingService,
} from '../src/videos/worker/video-processing.service';
import { VIDEO_QUEUE } from '../src/videos/videos.module';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { ConfigService } from '@nestjs/config';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';

function binary(
  res: BinaryResponse,
  done: (err: Error | null, body: Buffer) => void,
) {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => done(null, Buffer.concat(chunks)));
}
jest.setTimeout(60000);
describe('Video status and media (HTTP)', () => {
  let fixture: Awaited<ReturnType<typeof openIsolatedPostgres>>;
  let app: INestApplication<App>;
  let owner: string;
  let other: string;
  let queue: Queue<VideoJob>;
  let worker: Worker<VideoJob>;
  let storage: VideoStorage;
  let files: ProcessingStorage;
  let directory: string;
  let original: Buffer;
  let readyId: string;
  let draftId: string;
  let playback: Buffer;
  const media = new VideoMedia();
  async function token() {
    const nickname = randomUUID();
    const user = await fixture.db
      .getRepository(User)
      .save({ email: nickname + '@test.local', password: 'test' });
    await fixture.db
      .getRepository(Channel)
      .save({ user_id: user.id, nickname, name: nickname });
    return (
      'Bearer ' + app.get(JwtService).sign({ sub: user.id, email: user.email })
    );
  }
  const api = () => request(app.getHttpServer());
  async function draft(body: Buffer) {
    const result = await api()
      .post('/videos/uploads')
      .set('Authorization', owner)
      .set('Idempotency-Key', randomUUID())
      .send({ title: 'Aula', contentType: 'video/mp4', sizeBytes: body.length })
      .expect(201);
    return (result.body as { id: string }).id;
  }
  async function upload(body: Buffer) {
    const id = await draft(body);
    const response = await api()
      .post('/videos/' + id + '/upload/parts')
      .set('Authorization', owner)
      .send({ partNumbers: [1] })
      .expect(200);
    const url = (response.body as { parts: { url: string }[] }).parts[0].url;
    const sent = await fetch(url, {
      method: 'PUT',
      body: new Uint8Array(body),
    });
    expect(sent.status).toBe(200);
    await api()
      .post('/videos/' + id + '/upload/complete')
      .set('Authorization', owner)
      .send({ parts: [{ partNumber: 1, etag: sent.headers.get('etag') }] })
      .expect(202);
    for (let i = 0; i < 150; i++) {
      const state = (
        await api()
          .get('/videos/' + id)
          .set('Authorization', owner)
          .expect(200)
      ).body as { status: string };
      if (['READY', 'ERROR'].includes(state.status))
        return { id, status: state.status };
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('Processing timeout');
  }
  beforeAll(async () => {
    fixture = await openIsolatedPostgres();
    await fixture.db.runMigrations();
    const connection = {
      host: process.env.REDIS_HOST,
      port: Number(process.env.REDIS_PORT),
      maxRetriesPerRequest: null,
    };
    queue = new Queue('si036-' + randomUUID(), { connection });
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DataSource)
      .useValue(fixture.db)
      .overrideProvider(VideoStorage)
      .useFactory({
        factory: () =>
          new VideoStorage(
            new ConfigService({ S3_PUBLIC_ENDPOINT: process.env.S3_ENDPOINT }),
          ),
      })
      .overrideProvider(getQueueToken(VIDEO_QUEUE))
      .useValue(queue)
      .compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    app.useGlobalFilters(
      new DomainExceptionFilter(),
      new ValidationExceptionFilter(),
    );
    await app.init();
    storage = app.get(VideoStorage);
    files = new ProcessingStorage(storage);
    const service = new VideoProcessingService(fixture.db, files, media);
    worker = new Worker<VideoJob>(
      queue.name,
      (job) => service.process(job.data),
      { connection, concurrency: 1 },
    );
    await worker.waitUntilReady();
    owner = await token();
    other = await token();
    directory = await mkdtemp(join(tmpdir(), 'si036-'));
    const path = join(directory, 'original.mp4');
    await media.command('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=160x120:rate=25',
      '-t',
      '4',
      '-c:v',
      'libx264',
      '-threads',
      '1',
      path,
    ]);
    original = await readFile(path);
    draftId = await draft(original);
    const result = await upload(original);
    expect(result.status).toBe('READY');
    readyId = result.id;
    const video = (await fixture.db.getRepository(Video).find()).find((v) =>
      v.publicPath.endsWith(readyId),
    )!;
    const object = await storage.internal.send(
      new GetObjectCommand({
        Bucket: storage.bucket,
        Key: video.playback_key!,
      }),
    );
    playback = Buffer.from(await object.Body!.transformToByteArray());
  });
  afterAll(async () => {
    await worker?.close();
    if (queue) await queue.obliterate({ force: true });
    if (fixture?.db.isInitialized)
      for (const video of await fixture.db.getRepository(Video).find())
        await files.cleanPrefix('videos/' + video.id + '/');
    await app?.close();
    await queue?.close();
    await fixture?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  });
  beforeEach(() =>
    app.get<ThrottlerStorageService>(ThrottlerStorage).storage.clear(),
  );
  it('returns status, metadata and stable links without internal storage keys', async () => {
    const draft = await api()
      .get('/videos/' + draftId)
      .set('Authorization', owner)
      .expect(200);
    expect(draft.body).toMatchObject({
      status: 'DRAFT',
      links: null,
      metadata: null,
    });
    const ready = await api()
      .get('/videos/' + readyId)
      .set('Authorization', owner)
      .expect(200);
    expect(ready.body).toMatchObject({
      status: 'READY',
      metadata: { durationMs: '4000', width: 160, height: 120 },
      links: { stream: '/videos/' + readyId + '/stream' },
    });
    expect(JSON.stringify(ready.body)).not.toMatch(/original_key|S3_|minio/);
  });
  it('protects every media and status route with JWT and channel ownership', async () => {
    for (const suffix of ['', '/thumbnail', '/stream', '/download']) {
      await api()
        .get('/videos/' + readyId + suffix)
        .expect(401);
      await api()
        .get('/videos/' + readyId + suffix)
        .set('Authorization', other)
        .expect(404);
      await api()
        .get('/videos/invalid' + suffix)
        .set('Authorization', owner)
        .expect(404);
      if (suffix)
        await api()
          .get('/videos/' + draftId + suffix)
          .set('Authorization', owner)
          .expect(409);
    }
  });
  it('downloads unchanged original and serves decodable JPEG', async () => {
    const response = await api()
      .get('/videos/' + readyId + '/download')
      .set('Authorization', owner)
      .buffer(true)
      .parse(binary)
      .expect(200);
    expect(
      createHash('sha256')
        .update(response.body as Buffer)
        .digest('hex'),
    ).toBe(createHash('sha256').update(original).digest('hex'));
    expect(response.headers['content-disposition']).toContain('attachment;');
    const jpg = await api()
      .get('/videos/' + readyId + '/thumbnail')
      .set('Authorization', owner)
      .buffer(true)
      .parse(binary)
      .expect('Content-Type', 'image/jpeg')
      .expect(200);
    const path = join(directory, 'thumbnail.jpg');
    await writeFile(path, jpg.body as Buffer);
    await media.command('ffmpeg', [
      '-v',
      'error',
      '-xerror',
      '-i',
      path,
      '-frames:v',
      '1',
      '-f',
      'null',
      '-',
    ]);
  });
  it('serves initial, suffix and open ranges and reports unsatisfiable ranges', async () => {
    for (const [range, start, end] of [
      ['bytes=0-31', 0, 32],
      ['bytes=-32', playback.length - 32, playback.length],
      ['bytes=32-', 32, playback.length],
    ] as const) {
      const response = await api()
        .get('/videos/' + readyId + '/stream')
        .set('Authorization', owner)
        .set('Range', range)
        .buffer(true)
        .parse(binary)
        .expect(206);
      expect(response.body).toEqual(playback.subarray(start, end));
      expect(response.headers['content-range']).toBe(
        'bytes ' + start + '-' + (end - 1) + '/' + playback.length,
      );
    }
    await api()
      .get('/videos/' + readyId + '/stream')
      .set('Authorization', owner)
      .set('Range', 'bytes=999999999-')
      .expect(416)
      .expect('Content-Range', 'bytes */' + playback.length);
    const full = await api()
      .get('/videos/' + readyId + '/stream')
      .set('Authorization', owner)
      .set('Range', 'bytes=0-3,10-20')
      .buffer(true)
      .parse(binary)
      .expect(200);
    expect(full.body).toEqual(playback);
  });
  it('decodes first frame using only the beginning of faststart playback', async () => {
    const response = await api()
      .get('/videos/' + readyId + '/stream')
      .set('Authorization', owner)
      .set('Range', 'bytes=0-8191')
      .buffer(true)
      .parse(binary)
      .expect(206);
    expect((response.body as Buffer).length).toBeLessThan(playback.length);
    const path = join(directory, 'prefix.mp4');
    await writeFile(path, response.body as Buffer);
    const frame = join(directory, 'first.png');
    await media.command('ffmpeg', [
      '-v',
      'error',
      '-i',
      path,
      '-frames:v',
      '1',
      '-threads',
      '1',
      frame,
    ]);
    expect((await readFile(frame)).subarray(1, 4).toString()).toBe('PNG');
  });
  it('exposes asynchronous failure without playback links', async () => {
    const result = await upload(Buffer.from('invalid mp4'));
    expect(result.status).toBe('ERROR');
    const status = await api()
      .get('/videos/' + result.id)
      .set('Authorization', owner)
      .expect(200);
    expect(status.body).toMatchObject({
      status: 'ERROR',
      failureReason: 'INVALID_MEDIA',
      links: null,
    });
  });
});
