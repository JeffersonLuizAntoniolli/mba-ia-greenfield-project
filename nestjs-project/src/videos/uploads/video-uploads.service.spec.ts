import { validate } from 'class-validator';
import { StartUploadDto, SignPartsDto } from './upload.dto';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { VideoPersistence } from '../video-persistence';
import { MultipartStorage } from './multipart-storage';
import { VideoUploadsService } from './video-uploads.service';
import { VideoStorage } from '../video-storage';
import { ConfigService } from '@nestjs/config';
import type {
  ListPartsCommand,
  ListPartsCommandOutput,
} from '@aws-sdk/client-s3';

describe('multipart storage pages', () => {
  const storage = new VideoStorage(new ConfigService());
  const listClient: {
    send(command: ListPartsCommand): Promise<ListPartsCommandOutput>;
  } = storage.internal;
  const multipart = new MultipartStorage(storage);
  afterEach(() => jest.restoreAllMocks());
  afterAll(() => storage.onModuleDestroy());
  it('follows truncated pages and stops even if MinIO returns a final marker', async () => {
    const send = jest
      .spyOn(listClient, 'send')
      .mockResolvedValueOnce({
        IsTruncated: true,
        $metadata: {},
        NextPartNumberMarker: '1',
        Parts: [{ PartNumber: 1, Size: 10, ETag: '"a"' }],
      })
      .mockResolvedValueOnce({
        IsTruncated: false,
        $metadata: {},
        NextPartNumberMarker: '0',
        Parts: [{ PartNumber: 2, Size: 3, ETag: '"b"' }],
      });
    expect(await multipart.list('object', 'upload')).toEqual([
      { partNumber: 1, sizeBytes: 10, etag: '"a"' },
      { partNumber: 2, sizeBytes: 3, etag: '"b"' },
    ]);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0].input).toMatchObject({
      PartNumberMarker: '1',
    });
  });
  it('rejects an invalid ETag returned by storage', async () => {
    jest.spyOn(listClient, 'send').mockResolvedValueOnce({
      $metadata: {},
      Parts: [{ PartNumber: 1, Size: 10, ETag: '' }],
    });
    await expect(multipart.list('object', 'upload')).rejects.toMatchObject({
      status: 503,
    });
  });
});

describe('multipart input', () => {
  it.each(
    [[], [1, 1], [0], [1.5], Array.from({ length: 51 }, (_, i) => i + 1)].map(
      (parts) => ({ parts }),
    ),
  )('rejects invalid part batches %#', async ({ parts }) => {
    expect(
      (
        await validate(
          Object.assign(new SignPartsDto(), { partNumbers: parts }),
        )
      ).length,
    ).toBeGreaterThan(0);
  });
  it.each([
    [0, 400],
    [10000000001, 413],
    [1.5, 400],
  ])('rejects size %i', async (sizeBytes, status) => {
    const module = await Test.createTestingModule({
      providers: [
        VideoUploadsService,
        ...[DataSource, VideoPersistence, MultipartStorage].map((provide) => ({
          provide,
          useValue: {},
        })),
      ],
    }).compile();
    try {
      await expect(
        module.get(VideoUploadsService).start(
          'user',
          'key',
          Object.assign(new StartUploadDto(), {
            title: 'test',
            contentType: 'video/mp4',
            sizeBytes,
          }),
        ),
      ).rejects.toMatchObject(
        status === 413 ? { httpStatus: 413 } : { status: 400 },
      );
    } finally {
      await module.close();
    }
  });
});
