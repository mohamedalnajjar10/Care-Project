import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  StorageService,
  validateAttachmentMagicBytes,
} from './storage.service';

describe('StorageService', () => {
  it('validates magic bytes strictly against declared MIME types', () => {
    const pngHeader = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
    const pdfHeader = Buffer.from('%PDF-1.7\n');
    const jpegHeader = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);

    expect(validateAttachmentMagicBytes('image/png', pngHeader)).toBe(true);
    expect(validateAttachmentMagicBytes('image/png', pdfHeader)).toBe(false);
    expect(validateAttachmentMagicBytes('application/pdf', pdfHeader)).toBe(
      true,
    );
    expect(validateAttachmentMagicBytes('image/jpeg', jpegHeader)).toBe(true);
  });

  it('requires S3 storage in production', () => {
    const prod = new StorageService(
      new ConfigService({ NODE_ENV: 'production' }),
    );
    expect(() =>
      prod.presignUpload('conversations/1/a.png', 'image/png'),
    ).toThrow(ServiceUnavailableException);
  });

  it('generates SigV4 presigned URLs for private S3/MinIO buckets', () => {
    const s3 = new StorageService(
      new ConfigService({
        NODE_ENV: 'production',
        STORAGE_PROVIDER: 's3',
        STORAGE_S3_BUCKET: 'cure-private',
        STORAGE_S3_REGION: 'us-east-1',
        STORAGE_S3_ENDPOINT: 'http://127.0.0.1:9000',
        STORAGE_S3_ACCESS_KEY_ID: 'minioadmin',
        STORAGE_S3_SECRET_ACCESS_KEY: 'minioadmin',
      }),
    );
    const put = s3.presignUpload(
      'conversations/c1/file.pdf',
      'application/pdf',
    );
    expect(put.method).toBe('PUT');
    expect(put.headers).toEqual({
      'Content-Type': 'application/pdf',
      'If-None-Match': '*',
    });
    expect(new URL(put.url).searchParams.get('X-Amz-SignedHeaders')).toBe(
      'content-type;host;if-none-match',
    );
    expect(put.url).toContain('X-Amz-Algorithm=AWS4-HMAC-SHA256');
    expect(put.url).toContain('X-Amz-Signature=');
    const get = s3.presignDownload('conversations/c1/file.pdf');
    expect(get.url).toContain('/cure-private/conversations/c1/file.pdf');
  });

  it('rejects directory traversal keys in local mode', async () => {
    const local = new StorageService(new ConfigService({ NODE_ENV: 'test' }));
    await expect(
      local.writeLocalObject('../escape.txt', Buffer.from('abc')),
    ).rejects.toThrow(BadRequestException);
  });
});
