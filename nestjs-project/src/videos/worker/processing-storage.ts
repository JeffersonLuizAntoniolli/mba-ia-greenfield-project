import { Injectable } from '@nestjs/common';
import {
  GetObjectCommand,
  HeadObjectCommand,
  CreateMultipartUploadCommand,
  UploadPartCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
  ListMultipartUploadsCommand,
} from '@aws-sdk/client-s3';
import { createReadStream, createWriteStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { VideoStorage } from '../video-storage';

@Injectable()
export class ProcessingStorage {
  constructor(private readonly storage: VideoStorage) {}
  async download(key: string, path: string, expectedBytes: number) {
    const signal = AbortSignal.timeout(15 * 60 * 1000);
    const response = await this.storage.internal.send(
      new GetObjectCommand({
        Bucket: this.storage.bucket,
        Key: key,
      }),
      { abortSignal: signal },
    );
    if (response.ContentLength !== expectedBytes) {
      (response.Body as Readable).destroy();
      throw new Error('ORIGINAL_SIZE_MISMATCH');
    }
    let received = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length;
        callback(
          received > expectedBytes ? new Error('ORIGINAL_SIZE_MISMATCH') : null,
          chunk,
        );
      },
    });
    await pipeline(
      response.Body as Readable,
      limit,
      createWriteStream(path, { flags: 'wx' }),
      { signal },
    );
    if (received !== expectedBytes) throw new Error('ORIGINAL_SIZE_MISMATCH');
  }
  async upload(key: string, path: string, contentType: string) {
    const { internal: s3, bucket: Bucket } = this.storage;
    const size = (await stat(path)).size;
    const signal = AbortSignal.timeout(15 * 60 * 1000);
    const { UploadId } = await s3.send(
      new CreateMultipartUploadCommand({
        Bucket,
        Key: key,
        ContentType: contentType,
      }),
      { abortSignal: signal },
    );
    try {
      const Parts: { PartNumber: number; ETag: string }[] = [];
      const partSize = 16 * 1024 * 1024;
      for (let start = 0; start < size; start += partSize) {
        const end = Math.min(size - 1, start + partSize - 1);
        const Body = createReadStream(path, { start, end });
        try {
          const result = await s3.send(
            new UploadPartCommand({
              Bucket,
              Key: key,
              UploadId,
              PartNumber: Parts.length + 1,
              Body,
              ContentLength: end - start + 1,
            }),
            { abortSignal: signal },
          );
          if (!result.ETag) throw new Error('STORAGE_WRITE_FAILED');
          Parts.push({ PartNumber: Parts.length + 1, ETag: result.ETag });
        } finally {
          Body.destroy();
        }
      }
      await s3.send(
        new CompleteMultipartUploadCommand({
          Bucket,
          Key: key,
          UploadId,
          MultipartUpload: { Parts },
        }),
        { abortSignal: signal },
      );
      const head = await s3.send(new HeadObjectCommand({ Bucket, Key: key }), {
        abortSignal: signal,
      });
      if (head.ContentLength !== size) throw new Error('STORAGE_WRITE_FAILED');
    } catch (error) {
      await s3
        .send(new AbortMultipartUploadCommand({ Bucket, Key: key, UploadId }), {
          abortSignal: AbortSignal.timeout(10000),
        })
        .catch(() => undefined);
      throw error;
    }
  }
  // Prefix is generated from UUIDs, never a filename supplied by a client.
  async cleanPrefix(prefix: string) {
    const { internal: s3, bucket: Bucket } = this.storage;
    let ContinuationToken: string | undefined;
    do {
      const page = await s3.send(
        new ListObjectsV2Command({ Bucket, Prefix: prefix, ContinuationToken }),
        { abortSignal: AbortSignal.timeout(10000) },
      );
      for (const object of page.Contents ?? [])
        await s3.send(new DeleteObjectCommand({ Bucket, Key: object.Key }), {
          abortSignal: AbortSignal.timeout(10000),
        });
      ContinuationToken = page.IsTruncated
        ? page.NextContinuationToken
        : undefined;
    } while (ContinuationToken);
    let KeyMarker: string | undefined;
    let UploadIdMarker: string | undefined;
    do {
      const page = await s3.send(
        new ListMultipartUploadsCommand({
          Bucket,
          Prefix: prefix,
          KeyMarker,
          UploadIdMarker,
        }),
        { abortSignal: AbortSignal.timeout(10000) },
      );
      for (const upload of page.Uploads ?? [])
        await s3.send(
          new AbortMultipartUploadCommand({
            Bucket,
            Key: upload.Key,
            UploadId: upload.UploadId,
          }),
          { abortSignal: AbortSignal.timeout(10000) },
        );
      KeyMarker = page.IsTruncated ? page.NextKeyMarker : undefined;
      UploadIdMarker = page.NextUploadIdMarker;
    } while (KeyMarker);
  }
}
