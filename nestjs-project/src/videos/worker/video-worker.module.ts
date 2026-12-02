import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { HeadBucketCommand } from '@aws-sdk/client-s3';
import { Job, UnrecoverableError } from 'bullmq';
import * as Joi from 'joi';
import { INFRA_QUEUE, VideosModule } from '../videos.module';
import { VideoStorage } from '../video-storage';
import { videoEnv } from '../video-env';
import { TypeOrmModule } from '@nestjs/typeorm';
import databaseConfig from '../../config/database.config';
import { VideoProcessingService } from './video-processing.service';
import { VideoMedia } from './video-media';
import { ProcessingStorage } from './processing-storage';
import { VideoProcessor } from './video-processor';
import { join } from 'node:path';
import { ProcessingCleanup } from './processing-cleanup';

@Processor(INFRA_QUEUE, { concurrency: 1 })
export class VideoWorker extends WorkerHost {
  constructor(private readonly storage: VideoStorage) {
    super();
  }

  async process(job: Job): Promise<string> {
    if (job.name !== 'infra.check') {
      throw new UnrecoverableError('Unsupported job');
    }
    await this.storage.internal.send(
      new HeadBucketCommand({ Bucket: this.storage.bucket }),
    );
    return 'ready';
  }
}

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: Joi.object(videoEnv),
    }),
    VideosModule,
    TypeOrmModule.forRootAsync({
      useFactory: () => {
        const config = databaseConfig();
        return {
          type: 'postgres' as const,
          host: config.host,
          port: config.port,
          username: config.username,
          password: config.password,
          database: config.name,
          entities: [join(__dirname, '../../**/*.entity{.ts,.js}')],
          synchronize: false,
        };
      },
    }),
  ],
  providers: [
    VideoWorker,
    VideoProcessor,
    VideoProcessingService,
    VideoMedia,
    ProcessingStorage,
    ProcessingCleanup,
  ],
})
export class VideoWorkerModule {}
