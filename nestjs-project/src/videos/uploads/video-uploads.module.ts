import { Module } from '@nestjs/common';
import { VideosModule } from '../videos.module';
import { VideoPersistenceModule } from '../video-persistence.module';
import { VideoUploadsController } from './video-uploads.controller';
import { VideoUploadsService } from './video-uploads.service';
import { MultipartStorage } from './multipart-storage';
import { VideoCompletionService } from './video-completion.service';
import { VideoOutboxDispatcher } from './video-outbox-dispatcher';

@Module({
  imports: [VideosModule, VideoPersistenceModule],
  controllers: [VideoUploadsController],
  providers: [
    VideoUploadsService,
    MultipartStorage,
    VideoCompletionService,
    VideoOutboxDispatcher,
  ],
})
export class VideoUploadsModule {}
