import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import {
  CreateMultipartUploadCommand,
  AbortMultipartUploadCommand,
  UploadPartCommand,
  PutObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { getQueueToken } from '@nestjs/bullmq';
import { Queue, QueueEvents } from 'bullmq';
import { VideoStorage } from './video-storage';
import { INFRA_QUEUE, VideosModule } from './videos.module';

describe('video infrastructure (integration)', () => {
  const config = new ConfigService();
  const storage = new VideoStorage(config);
  const object = { Bucket: storage.bucket, Key: 'infra-tests/' + randomUUID() };

  afterAll(() => storage.onModuleDestroy());

  it('reads stored bytes and denies anonymous access to the same object', async () => {
    await storage.internal.send(
      new PutObjectCommand({ ...object, Body: 'streamtube' }),
    );
    try {
      const result = await storage.internal.send(new GetObjectCommand(object));
      expect(await result.Body?.transformToString()).toBe('streamtube');
      const response = await fetch(
        new URL(
          '/' + object.Bucket + '/' + object.Key,
          config.getOrThrow<string>('S3_ENDPOINT'),
        ),
      );
      expect(response.status).toBe(403);
    } finally {
      await storage.internal.send(new DeleteObjectCommand(object));
    }
  });

  it('signs multipart PUT for the configured client endpoint', async () => {
    const { UploadId } = await storage.internal.send(
      new CreateMultipartUploadCommand(object),
    );
    try {
      const url = new URL(
        await getSignedUrl(
          storage.signer,
          new UploadPartCommand({ ...object, UploadId, PartNumber: 1 }),
          { expiresIn: 900 },
        ),
      );
      expect(url.origin).toBe(
        new URL(config.getOrThrow<string>('S3_PUBLIC_ENDPOINT')).origin,
      );
      expect(url.searchParams.get('uploadId')).toBe(UploadId);
      expect(url.searchParams.has('X-Amz-Signature')).toBe(true);
    } finally {
      await storage.internal.send(
        new AbortMultipartUploadCommand({ ...object, UploadId }),
      );
    }
  });

  it('sends a job to the running worker and receives its private bucket readiness result', async () => {
    const module = await Test.createTestingModule({
      imports: [VideosModule],
    }).compile();
    const queue = module.get<Queue>(getQueueToken(INFRA_QUEUE));
    const events = new QueueEvents(INFRA_QUEUE, {
      connection: queue.opts.connection,
    });
    try {
      await events.waitUntilReady();
      const job = await queue.add(
        'infra.check',
        {},
        { removeOnComplete: 100, removeOnFail: 100 },
      );
      expect(await job.waitUntilFinished(events, 10000)).toBe('ready');
    } finally {
      await events.close();
      await module.close();
    }
  }, 20000);
});
