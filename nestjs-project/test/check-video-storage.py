"""Run from the backend folder with the development API and worker running."""
import json
import subprocess
import uuid
from urllib.error import HTTPError
from urllib.request import Request, urlopen


def container(service, script, *args):
    prelude = """
const s3 = require('@aws-sdk/client-s3');
const {getSignedUrl} = require('@aws-sdk/s3-request-presigner');
const {ConfigService} = require('@nestjs/config');
const {VideoStorage} = require('./dist/videos/video-storage');
const storage = new VideoStorage(new ConfigService());
const [Key, UploadId, ETag] = process.argv.slice(2);
const object = {Bucket: storage.bucket, Key};
"""
    return subprocess.check_output(
        ["docker", "compose", "exec", "-T", service, "node", "-", *args],
        input=prelude + "(async () => {" + script + "})().finally(() => storage.onModuleDestroy());",
        text=True,
    ).strip()


def check():
    key = "infra-tests/" + str(uuid.uuid4())
    upload = container("nestjs-api", """
      const response = await storage.internal.send(new s3.CreateMultipartUploadCommand(object));
      console.log(response.UploadId);
    """, key)
    completed = False
    try:
        url = container("nestjs-api", """
          console.log(await getSignedUrl(storage.signer, new s3.UploadPartCommand({
            ...object, UploadId, PartNumber: 1,
          }), {expiresIn: 120}));
        """, key, upload)
        data = b"streamtube-host-check"
        with urlopen(Request(url, data=data, method="PUT"), timeout=10) as response:
            if response.status != 200:
                raise RuntimeError("Unexpected upload status")
            etag = response.headers["ETag"]
        container("nestjs-api", """
          await storage.internal.send(new s3.CompleteMultipartUploadCommand({
            ...object, UploadId, MultipartUpload: {Parts: [{PartNumber: 1, ETag}]},
          }));
        """, key, upload, etag)
        completed = True
        body = container("video-worker", """
          const result = await storage.internal.send(new s3.GetObjectCommand(object));
          console.log(JSON.stringify(await result.Body.transformToString()));
        """, key)
        if json.loads(body).encode() != data:
            raise RuntimeError("Worker received different bytes")
        try:
            with urlopen(url.split("?")[0], timeout=10):
                raise RuntimeError("Anonymous read succeeded")
        except HTTPError as error:
            if error.code != 403:
                raise
        print(f"Host PUT 200; worker read {len(data)} matching bytes; anonymous GET 403.")
    finally:
        if completed:
            container("nestjs-api", "await storage.internal.send(new s3.DeleteObjectCommand(object));", key)
        else:
            container("nestjs-api", "await storage.internal.send(new s3.AbortMultipartUploadCommand({...object, UploadId}));", key, upload)


if __name__ == "__main__":
    check()
