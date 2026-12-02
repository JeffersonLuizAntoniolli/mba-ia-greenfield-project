import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import request from 'supertest';
import type { App } from 'supertest/types';
import { randomUUID } from 'node:crypto';
import { AppModule } from '../src/app.module';
import { openIsolatedPostgres } from '../src/test/isolated-postgres';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { User } from '../src/users/entities/user.entity';
import { Channel } from '../src/channels/entities/channel.entity';
import { VideoUpload } from '../src/videos/entities/video-upload.entity';
import { MultipartStorage } from '../src/videos/uploads/multipart-storage';
import { VideoStorage } from '../src/videos/video-storage';
import { UploadPartCommand } from '@aws-sdk/client-s3';
import { VideoOutboxDispatcher } from '../src/videos/uploads/video-outbox-dispatcher';

describe('Video uploads (HTTP)', () => {
  let fixture: Awaited<ReturnType<typeof openIsolatedPostgres>>;
  let app: INestApplication<App>;
  let owner: string;
  let other: string;
  const key = randomUUID();
  const input = { title: 'Demo', contentType: 'video/mp4', sizeBytes: 128 };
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
  beforeAll(async () => {
    fixture = await openIsolatedPostgres();
    await fixture.db.runMigrations();
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DataSource)
      .useValue(fixture.db)
      .overrideProvider(VideoOutboxDispatcher)
      .useValue({})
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
    owner = await token();
    other = await token();
  });
  afterAll(async () => {
    try {
      const storage = app.get(MultipartStorage);
      for (const s of await fixture.db.getRepository(VideoUpload).find()) {
        for (const id of await storage.existingIds(s.object_key))
          await storage.abort(s.object_key, id);
        await storage.removeObject(s.object_key);
      }
    } finally {
      await app?.close();
      await fixture?.close();
    }
  });

  it('returns 202 on completion and replay; validates the manifest and owner', async () => {
    const api = request(app.getHttpServer());
    const k = randomUUID();
    const draft = await api
      .post('/videos/uploads')
      .set('Authorization', owner)
      .set('Idempotency-Key', k)
      .send(input)
      .expect(201);
    const { id } = draft.body as { id: string };
    const session = await fixture.db.manager.findOneByOrFail(VideoUpload, {
      idempotency_key: k,
    });
    const raw = app.get(VideoStorage);
    const part = await raw.internal.send(
      new UploadPartCommand({
        Bucket: raw.bucket,
        Key: session.object_key,
        UploadId: session.storage_upload_id!,
        PartNumber: 1,
        Body: Buffer.alloc(input.sizeBytes),
      }),
    );
    const path = '/videos/' + id + '/upload/complete';
    const body = { parts: [{ partNumber: 1, etag: part.ETag }] };
    await api.post(path).send(body).expect(401);
    await api.post(path).set('Authorization', other).send(body).expect(404);
    await api
      .post(path)
      .set('Authorization', owner)
      .send({ parts: [] })
      .expect(400);
    await api
      .post(path)
      .set('Authorization', owner)
      .send({ parts: [{ partNumber: 1, etag: '"wrong"' }] })
      .expect(409);
    await fixture.db.manager.update(VideoUpload, session.video_id, {
      expires_at: new Date(0),
    });
    await api.post(path).set('Authorization', owner).send(body).expect(410);
    await fixture.db.manager.update(VideoUpload, session.video_id, {
      expires_at: session.expires_at,
    });
    const accepted = await api
      .post(path)
      .set('Authorization', owner)
      .send(body)
      .expect(202);
    expect(accepted.body).toEqual({ id, statusUrl: '/videos/' + id });
    const replay = await api
      .post(path)
      .set('Authorization', owner)
      .send(body)
      .expect(202);
    expect(replay.body).toEqual(accepted.body);
  });

  it('creates, replays and rejects conflicting parameters via the public contract', async () => {
    const start = () =>
      request(app.getHttpServer())
        .post('/videos/uploads')
        .set('Authorization', owner)
        .set('Idempotency-Key', key);
    const created = await start().send(input).expect(201);
    const body = created.body as { id: string; status: string };
    expect(body.status).toBe('DRAFT');
    expect(created.headers.location).toBe('/videos/' + body.id);
    const replay = await start().send(input).expect(200);
    expect(replay.body).toEqual(created.body);
    await start()
      .send({ ...input, title: 'Different' })
      .expect(409);
  });

  it('signs and lists only for the owner and validates part numbers and media', async () => {
    const api = request(app.getHttpServer());
    const start = () =>
      api
        .post('/videos/uploads')
        .set('Authorization', owner)
        .set('Idempotency-Key', randomUUID());
    await start()
      .send({ ...input, contentType: 'video/webm' })
      .expect(415);
    await api
      .post('/videos/uploads')
      .set('Authorization', owner)
      .send(input)
      .expect(400);
    const created = await start().send(input).expect(201);
    const path =
      '/videos/' + (created.body as { id: string }).id + '/upload/parts';
    await api.get(path).expect(401);
    await api.get(path).set('Authorization', other).expect(404);
    await api
      .post(path)
      .set('Authorization', other)
      .send({ partNumbers: [1] })
      .expect(404);
    await api
      .post(path)
      .set('Authorization', owner)
      .send({ partNumbers: [2] })
      .expect(400);
    await api
      .post(path)
      .set('Authorization', owner)
      .send({ partNumbers: [1] })
      .expect(200);
    const result = await api.get(path).set('Authorization', owner).expect(200);
    expect(result.body).toMatchObject({ parts: [], partCount: 1 });
  });
});
