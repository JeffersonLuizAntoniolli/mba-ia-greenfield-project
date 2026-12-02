import { Test } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { VIDEO_QUEUE, VideosModule } from './videos.module';
import { VideoStorage } from './video-storage';

describe('VideosModule', () => {
  it('provides the queue and both storage endpoints', async () => {
    const module = await Test.createTestingModule({
      imports: [VideosModule],
    }).compile();
    try {
      expect(module.get<Queue>(getQueueToken(VIDEO_QUEUE)).name).toBe(
        'video-processing',
      );
      const storage = module.get(VideoStorage);
      expect(storage.internal).toBeDefined();
      expect(storage.signer).not.toBe(storage.internal);
    } finally {
      await module.close();
    }
  });
});
