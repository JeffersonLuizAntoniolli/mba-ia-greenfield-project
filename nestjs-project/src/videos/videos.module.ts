import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { VideoStorage } from './video-storage';

export const VIDEO_QUEUE = 'video-processing';
export const INFRA_QUEUE = 'video-infra';

@Module({
  imports: [
    ConfigModule,
    BullModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        connection: {
          host: config.getOrThrow<string>('REDIS_HOST'),
          port: Number(config.getOrThrow('REDIS_PORT')),
        },
      }),
    }),
    BullModule.registerQueue({ name: INFRA_QUEUE }),
    BullModule.registerQueueAsync({
      name: VIDEO_QUEUE,
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        connection: {
          host: config.getOrThrow<string>('REDIS_HOST'),
          port: Number(config.getOrThrow('REDIS_PORT')),
          enableOfflineQueue: false,
          maxRetriesPerRequest: 1,
          commandTimeout: 3000,
        },
      }),
    }),
  ],
  providers: [VideoStorage],
  exports: [BullModule, VideoStorage],
})
export class VideosModule {}
