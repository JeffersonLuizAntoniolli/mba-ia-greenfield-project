import { Module } from '@nestjs/common';
import { VideosModule } from '../videos.module';
import { VideoPersistenceModule } from '../video-persistence.module';
import { VideoReader } from './video-reader';
import { VideoReaderController } from './video-reader.controller';
@Module({
  imports: [VideosModule, VideoPersistenceModule],
  providers: [VideoReader],
  controllers: [VideoReaderController],
})
export class VideoReadingModule {}
