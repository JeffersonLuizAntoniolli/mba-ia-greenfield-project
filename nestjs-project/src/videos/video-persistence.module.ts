import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Video } from './entities/video.entity';
import { VideoOutbox } from './entities/video-outbox.entity';
import { VideoUpload } from './entities/video-upload.entity';
import { VideoPersistence } from './video-persistence';

@Module({
  imports: [TypeOrmModule.forFeature([Video, VideoUpload, VideoOutbox])],
  providers: [VideoPersistence],
  exports: [VideoPersistence, TypeOrmModule],
})
export class VideoPersistenceModule {}
