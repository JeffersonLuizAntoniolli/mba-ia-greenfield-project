import { Test } from '@nestjs/testing';
import { VideoWorker, VideoWorkerModule } from './video-worker.module';
import { VideoProcessor } from './video-processor';

describe('VideoWorkerModule', () => {
  it('wires infrastructure and media processors independently of the HTTP application', async () => {
    const module = await Test.createTestingModule({
      imports: [VideoWorkerModule],
    }).compile();
    try {
      expect(module.get(VideoWorker)).toBeInstanceOf(VideoWorker);
      expect(module.get(VideoProcessor)).toBeInstanceOf(VideoProcessor);
    } finally {
      await module.close();
    }
  });
});
