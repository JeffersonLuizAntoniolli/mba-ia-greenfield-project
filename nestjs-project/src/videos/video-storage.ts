import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { S3Client } from '@aws-sdk/client-s3';

@Injectable()
export class VideoStorage implements OnModuleDestroy {
  readonly internal: S3Client;
  readonly signer: S3Client;
  readonly bucket: string;

  constructor(config: ConfigService) {
    const options = {
      requestChecksumCalculation: 'WHEN_REQUIRED' as const,
      region: 'us-east-1',
      forcePathStyle: true,
      credentials: {
        accessKeyId: config.getOrThrow<string>('S3_ACCESS_KEY'),
        secretAccessKey: config.getOrThrow<string>('S3_SECRET_KEY'),
      },
    };
    this.bucket = config.getOrThrow<string>('S3_BUCKET');
    this.internal = new S3Client({
      ...options,
      endpoint: config.getOrThrow<string>('S3_ENDPOINT'),
    });
    this.signer = new S3Client({
      ...options,
      endpoint: config.getOrThrow<string>('S3_PUBLIC_ENDPOINT'),
    });
  }

  onModuleDestroy() {
    this.internal.destroy();
    this.signer.destroy();
  }
}
