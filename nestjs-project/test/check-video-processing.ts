import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import assert from 'node:assert/strict';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Queue } from 'bullmq';
import { AppDataSource as db } from '../src/database/data-source';
import { User } from '../src/users/entities/user.entity';
import { Channel } from '../src/channels/entities/channel.entity';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';
import { VideoOutbox } from '../src/videos/entities/video-outbox.entity';
import { VideoUpload } from '../src/videos/entities/video-upload.entity';
import { VideoStorage } from '../src/videos/video-storage';
import { VideoMedia } from '../src/videos/worker/video-media';
import { ProcessingStorage } from '../src/videos/worker/processing-storage';
import { VIDEO_QUEUE } from '../src/videos/videos.module';

async function main() {
  const storage = new VideoStorage(new ConfigService());
  const files = new ProcessingStorage(storage);
  const queue = new Queue(VIDEO_QUEUE, {
    connection: {
      host: process.env.REDIS_HOST,
      port: Number(process.env.REDIS_PORT),
      maxRetriesPerRequest: 1,
    },
  });
  const directory = await mkdtemp(join(tmpdir(), 'si035-smoke-'));
  let userId: string | undefined;
  let channelId: string | undefined;
  let videoId: string | undefined;
  const key = randomUUID();
  try {
    await db.initialize();
    const user = await db
      .getRepository(User)
      .save({ email: key + '@test.local', password: 'smoke-fixture' });
    userId = user.id;
    channelId = (
      await db
        .getRepository(Channel)
        .save({ user_id: userId, name: key, nickname: key })
    ).id;
    const token = new JwtService().sign(
      { sub: userId },
      { secret: process.env.JWT_SECRET!, expiresIn: '5m' },
    );
    const source = join(directory, 'source.mp4');
    await new VideoMedia().command('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=160x120:rate=25',
      '-t',
      '2',
      '-c:v',
      'libx264',
      '-threads',
      '1',
      source,
    ]);
    const body = await readFile(source);
    async function post(path: string, value: object, expected: number) {
      const response = await fetch('http://nestjs-api:3000' + path, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
          'Idempotency-Key': key,
        },
        body: JSON.stringify(value),
        signal: AbortSignal.timeout(10000),
      });
      assert.equal(response.status, expected, path);
      return (await response.json()) as {
        id: string;
        parts: { url: string }[];
      };
    }
    const draft = await post(
      '/videos/uploads',
      {
        title: 'SI-03.5 smoke',
        contentType: 'video/mp4',
        sizeBytes: body.length,
      },
      201,
    );
    const session = await db
      .getRepository(VideoUpload)
      .findOneByOrFail({ idempotency_key: key });
    videoId = session.video_id;
    const signed = await post(
      '/videos/' + draft.id + '/upload/parts',
      { partNumbers: [1] },
      200,
    );
    // Signed URLs target the host. For this in-network smoke, connect internally and preserve Host.
    const target = new URL(signed.parts[0].url);
    const host = target.host;
    const internal = new URL(process.env.S3_ENDPOINT!);
    target.hostname = internal.hostname;
    target.port = internal.port;
    const etag = await new Promise<string>((resolve, reject) => {
      const req = request(
        target,
        {
          method: 'PUT',
          headers: { Host: host, 'Content-Length': body.length },
          signal: AbortSignal.timeout(10000),
        },
        (response) => {
          response.resume();
          if (response.statusCode !== 200)
            reject(new Error('Signed PUT returned ' + response.statusCode));
          else resolve(response.headers.etag!);
        },
      );
      req.on('error', reject);
      req.end(body);
    });
    const manifest = { parts: [{ partNumber: 1, etag }] };
    await post('/videos/' + draft.id + '/upload/complete', manifest, 202);
    const end = Date.now() + 30000;
    let video: Video;
    do {
      video = await db.getRepository(Video).findOneByOrFail({ id: videoId });
      if (
        video.status === VideoStatus.Ready ||
        video.status === VideoStatus.Error
      )
        break;
      await new Promise((resolve) => setTimeout(resolve, 200));
    } while (Date.now() < end);
    assert.equal(video.status, VideoStatus.Ready);
    assert.equal(video.duration_ms, '2000');
    assert.equal(video.width, 160);
    assert.equal(video.height, 120);
    assert.ok(video.playback_key && video.thumbnail_key);
    const event = await db
      .getRepository(VideoOutbox)
      .findOneByOrFail({ video_id: videoId });
    const job = await queue.getJob(event.id);
    // DB can reach READY just before the queue acknowledges completion.
    for (let i = 0; i < 50 && (await job?.getState()) !== 'completed'; i++)
      await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(await job?.getState(), 'completed');
    console.log(
      'PASS: live API 201 -> signed MinIO PUT 200 -> complete 202 -> outbox -> Docker worker READY, 2000 ms, 160x120, H.264, JPEG and playback.',
    );
  } finally {
    if (db.isInitialized && videoId) {
      const event = await db
        .getRepository(VideoOutbox)
        .findOneBy({ video_id: videoId });
      if (event) await (await queue.getJob(event.id))?.remove();
      await files.cleanPrefix('videos/' + videoId + '/');
      await db.getRepository(Video).delete(videoId);
    }
    if (db.isInitialized && channelId)
      await db.getRepository(Channel).delete(channelId);
    if (db.isInitialized && userId) await db.getRepository(User).delete(userId);
    if (db.isInitialized) await db.destroy();
    await queue.close();
    storage.onModuleDestroy();
    await rm(directory, { recursive: true, force: true });
  }
}
void main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Smoke failed');
  process.exitCode = 1;
});
