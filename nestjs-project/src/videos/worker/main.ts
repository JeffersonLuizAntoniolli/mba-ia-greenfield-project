import { NestFactory } from '@nestjs/core';
import { createServer } from 'node:http';
import { HeadBucketCommand } from '@aws-sdk/client-s3';
import { VideoStorage } from '../video-storage';
import { VideoWorker, VideoWorkerModule } from './video-worker.module';
import { VideoProcessor } from './video-processor';
import { DataSource } from 'typeorm';

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(VideoWorkerModule);
  const storage = app.get(VideoStorage);
  const { worker } = app.get(VideoWorker);
  const mediaWorker = app.get(VideoProcessor).worker;
  await worker.waitUntilReady();
  await mediaWorker.waitUntilReady();
  const health = createServer((_req, res) => {
    const check = async () => {
      const redis = await worker.client;
      if (
        !worker.isRunning() ||
        !mediaWorker.isRunning() ||
        redis.status !== 'ready'
      ) {
        throw new Error('Worker not ready');
      }
      await Promise.all([
        app.get(DataSource).query('SELECT 1'),
        redis.info(),
        storage.internal.send(
          new HeadBucketCommand({ Bucket: storage.bucket }),
          {
            abortSignal: AbortSignal.timeout(2000),
          },
        ),
      ]);
    };
    void check().then(
      () => res.writeHead(200).end(),
      () => res.writeHead(503).end(),
    );
  });
  health.listen(3001, '127.0.0.1');
  const stop = () => {
    health.close();
    void app.close();
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}
void bootstrap();
