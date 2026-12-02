import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
  CreateMultipartUploadCommand,
  ListMultipartUploadsCommand,
  ListPartsCommand,
  UploadPartCommand,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { VideoStorage } from '../video-storage';
import type { ManifestPart } from '../entities/video-upload.entity';

@Injectable()
export class MultipartStorage {
  constructor(private readonly storage: VideoStorage) {}

  // An earlier create may have reached S3 before its ID was committed to PostgreSQL.
  async existingIds(key: string) {
    const ids: string[] = [];
    let keyMarker: string | undefined;
    let uploadMarker: string | undefined;
    do {
      const page = await this.storage.internal.send(
        new ListMultipartUploadsCommand({
          Bucket: this.storage.bucket,
          Prefix: key,
          KeyMarker: keyMarker,
          UploadIdMarker: uploadMarker,
        }),
        { abortSignal: AbortSignal.timeout(10000) },
      );
      for (const upload of page.Uploads ?? []) {
        if (upload.Key === key && upload.UploadId) ids.push(upload.UploadId);
      }
      if (!page.IsTruncated) break;
      if (
        !page.NextKeyMarker ||
        (page.NextKeyMarker === keyMarker &&
          page.NextUploadIdMarker === uploadMarker)
      )
        throw new ServiceUnavailableException('Invalid multipart pagination');
      keyMarker = page.NextKeyMarker;
      uploadMarker = page.NextUploadIdMarker;
    } while (keyMarker);
    return ids;
  }

  async open(key: string) {
    const [existing, ...extras] = await this.existingIds(key);
    if (existing) {
      for (const extra of extras) await this.abort(key, extra);
      return existing;
    }
    const { UploadId } = await this.storage.internal.send(
      new CreateMultipartUploadCommand({
        Bucket: this.storage.bucket,
        Key: key,
        ContentType: 'video/mp4',
      }),
      { abortSignal: AbortSignal.timeout(10000) },
    );
    if (!UploadId)
      throw new ServiceUnavailableException(
        'Storage did not return an upload ID',
      );
    return UploadId;
  }

  async sign(
    key: string,
    id: string,
    partNumber: number,
    sizeBytes: number,
    seconds: number,
    now: Date,
  ) {
    const url = await getSignedUrl(
      this.storage.signer,
      new UploadPartCommand({
        Bucket: this.storage.bucket,
        Key: key,
        UploadId: id,
        PartNumber: partNumber,
        ContentLength: sizeBytes,
      }),
      {
        expiresIn: seconds,
        signingDate: now,
        signableHeaders: new Set(['content-length']),
      },
    );
    return {
      partNumber,
      sizeBytes,
      url,
      expiresAt: new Date(now.getTime() + 1000 * seconds),
    };
  }

  async list(key: string, id: string) {
    const parts: { partNumber: number; sizeBytes: number; etag: string }[] = [];
    let marker: string | undefined;
    while (true) {
      const page = await this.storage.internal.send(
        new ListPartsCommand({
          Bucket: this.storage.bucket,
          Key: key,
          UploadId: id,
          MaxParts: 100,
          PartNumberMarker: marker,
        }),
        { abortSignal: AbortSignal.timeout(10000) },
      );
      for (const part of page.Parts ?? []) {
        if (
          !part.PartNumber ||
          part.Size === undefined ||
          !part.ETag ||
          !/^"[^"\r\n]+"$/.test(part.ETag)
        )
          throw new ServiceUnavailableException(
            'Invalid part metadata from storage',
          );
        parts.push({
          partNumber: part.PartNumber,
          sizeBytes: part.Size,
          etag: part.ETag,
        });
      }
      // MinIO may return marker "0" on the final page.
      if (!page.IsTruncated) break;
      if (
        !page.NextPartNumberMarker ||
        Number(page.NextPartNumberMarker) <= Number(marker ?? 0)
      )
        throw new ServiceUnavailableException('Invalid part pagination');
      marker = page.NextPartNumberMarker;
    }
    return parts;
  }

  async abort(key: string, id: string) {
    try {
      await this.storage.internal.send(
        new AbortMultipartUploadCommand({
          Bucket: this.storage.bucket,
          Key: key,
          UploadId: id,
        }),
      );
    } catch (error) {
      if (
        !(error instanceof S3ServiceException && error.name === 'NoSuchUpload')
      )
        throw error;
    }
  }

  async objectSize(key: string): Promise<number | null> {
    try {
      const result = await this.storage.internal.send(
        new HeadObjectCommand({ Bucket: this.storage.bucket, Key: key }),
        { abortSignal: AbortSignal.timeout(10000) },
      );
      if (result.ContentLength === undefined)
        throw new ServiceUnavailableException(
          'Storage returned no object size',
        );
      return result.ContentLength;
    } catch (error) {
      if (
        error instanceof S3ServiceException &&
        error.$metadata.httpStatusCode === 404
      )
        return null;
      throw error;
    }
  }

  async complete(key: string, id: string, parts: ManifestPart[]) {
    await this.storage.internal.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.storage.bucket,
        Key: key,
        UploadId: id,
        MultipartUpload: {
          Parts: parts.map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })),
        },
      }),
      { abortSignal: AbortSignal.timeout(60000) },
    );
  }

  async removeObject(key: string) {
    await this.storage.internal.send(
      new DeleteObjectCommand({ Bucket: this.storage.bucket, Key: key }),
      { abortSignal: AbortSignal.timeout(10000) },
    );
  }
}
