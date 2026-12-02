import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job, UnrecoverableError } from 'bullmq';
import { VIDEO_QUEUE } from '../videos.module';
import { UPLOAD_EVENT } from '../uploads/video-completion.service';
import { VideoJob, VideoProcessingService } from './video-processing.service';

// Override the fail-fast producer connection: consumers must reconnect indefinitely.
@Processor(VIDEO_QUEUE, {
  concurrency: 1,
  maxStalledCount: 2,
  connection: {
    host: process.env.REDIS_HOST,
    port: Number(process.env.REDIS_PORT || 6379),
    maxRetriesPerRequest: null,
    enableOfflineQueue: true,
  },
})
export class VideoProcessor extends WorkerHost {
  constructor(private readonly processing: VideoProcessingService) {
    super();
  }
  async process(job: Job<VideoJob>) {
    if (job.name !== UPLOAD_EVENT)
      throw new UnrecoverableError('INVALID_VIDEO_EVENT');
    return this.processing.process(job.data);
  }
}
