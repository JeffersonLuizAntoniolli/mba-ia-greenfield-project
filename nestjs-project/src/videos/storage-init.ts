import { ConfigService } from '@nestjs/config';
import {
  CreateBucketCommand,
  GetBucketPolicyCommand,
  HeadBucketCommand,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { VideoStorage } from './video-storage';

async function prepareBucket() {
  const storage = new VideoStorage(new ConfigService());
  const bucket = { Bucket: storage.bucket };
  try {
    try {
      await storage.internal.send(new HeadBucketCommand(bucket));
    } catch (error) {
      if (
        !(
          error instanceof S3ServiceException &&
          error.$metadata.httpStatusCode === 404
        )
      )
        throw error;
      await storage.internal.send(new CreateBucketCommand(bucket));
    }
    // A bucket without a policy grants no anonymous access. Preserve existing policies.
    try {
      await storage.internal.send(new GetBucketPolicyCommand(bucket));
    } catch (error) {
      if (
        error instanceof S3ServiceException &&
        error.name === 'NoSuchBucketPolicy'
      )
        return;
      throw error;
    }
    throw new Error('The video bucket must have no bucket policy');
  } finally {
    storage.onModuleDestroy();
  }
}
void prepareBucket();
