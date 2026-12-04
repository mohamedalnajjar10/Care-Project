import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const PRESIGN_TTL_SECONDS = 300;
export const ALLOWED_ATTACHMENT_MIMES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
  'audio/mpeg',
  'audio/ogg',
  'audio/webm',
  'audio/mp4',
] as const;

export type AllowedAttachmentMime = (typeof ALLOWED_ATTACHMENT_MIMES)[number];

export function validateAttachmentMagicBytes(
  mimeType: string,
  header: Buffer,
): boolean {
  if (header.length < 4) return false;
  switch (mimeType) {
    case 'image/jpeg':
      return header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff;
    case 'image/png':
      return (
        header.length >= 8 &&
        header
          .subarray(0, 8)
          .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      );
    case 'image/webp':
      return (
        header.length >= 12 &&
        header.subarray(0, 4).toString('ascii') === 'RIFF' &&
        header.subarray(8, 12).toString('ascii') === 'WEBP'
      );
    case 'application/pdf':
      return (
        header.length >= 5 &&
        header.subarray(0, 5).toString('ascii') === '%PDF-'
      );
    case 'audio/mpeg':
      return (
        header.subarray(0, 3).toString('ascii') === 'ID3' ||
        (header[0] === 0xff && (header[1] & 0xe0) === 0xe0)
      );
    case 'audio/ogg':
      return header.subarray(0, 4).toString('ascii') === 'OggS';
    case 'audio/webm':
      return (
        header[0] === 0x1a &&
        header[1] === 0x45 &&
        header[2] === 0xdf &&
        header[3] === 0xa3
      );
    case 'audio/mp4':
      return (
        header.length >= 8 && header.subarray(4, 8).toString('ascii') === 'ftyp'
      );
    default:
      return false;
  }
}

type S3Config = {
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  endpoint?: string;
};

@Injectable()
export class StorageService {
  private readonly localRoot = resolve(process.cwd(), '.storage/attachments');

  constructor(private readonly config: ConfigService) {}

  private isProduction(): boolean {
    return this.config.get<string>('NODE_ENV') === 'production';
  }

  private provider(): 's3' | 'local' {
    const raw = this.config.get<string>('STORAGE_PROVIDER');
    if (raw === 's3') return 's3';
    if (this.isProduction()) {
      throw new ServiceUnavailableException(
        'Private object storage must be configured in production.',
      );
    }
    return 'local';
  }

  private s3Config(): S3Config {
    const bucket = this.config.get<string>('STORAGE_S3_BUCKET');
    const region = this.config.get<string>('STORAGE_S3_REGION', 'us-east-1');
    const accessKeyId = this.config.get<string>('STORAGE_S3_ACCESS_KEY_ID');
    const secretAccessKey = this.config.get<string>(
      'STORAGE_S3_SECRET_ACCESS_KEY',
    );
    const endpoint = this.config.get<string>('STORAGE_S3_ENDPOINT');
    if (!bucket || !accessKeyId || !secretAccessKey) {
      throw new ServiceUnavailableException(
        'Object storage credentials are missing.',
      );
    }
    return { bucket, region, accessKeyId, secretAccessKey, endpoint };
  }

  private localSigningSecret(): string {
    return (
      this.config.get<string>('STORAGE_LOCAL_SECRET') ||
      this.config.get<string>('JWT_ACCESS_SECRET') ||
      'local-dev-storage-signing-secret'
    );
  }

  private localSafePath(objectKey: string): string {
    if (
      !objectKey ||
      objectKey.includes('..') ||
      objectKey.startsWith('/') ||
      !/^[a-zA-Z0-9/_.-]+$/.test(objectKey)
    ) {
      throw new BadRequestException('Invalid storage object key.');
    }
    const resolved = resolve(this.localRoot, objectKey);
    if (!resolved.startsWith(this.localRoot)) {
      throw new BadRequestException('Invalid storage path.');
    }
    return resolved;
  }

  private signLocalParams(
    action: 'put' | 'get',
    objectKey: string,
    exp: number,
  ): string {
    return createHmac('sha256', this.localSigningSecret())
      .update(`${action}|${objectKey}|${exp}`)
      .digest('hex');
  }

  verifyLocalToken(
    action: 'put' | 'get',
    objectKey: string,
    expRaw: string,
    sig: string,
  ): void {
    if (this.provider() !== 'local') {
      throw new ForbiddenException('Local storage endpoint is disabled.');
    }
    const exp = Number(expRaw);
    if (
      !Number.isFinite(exp) ||
      exp < Math.floor(Date.now() / 1000) ||
      !/^[a-f0-9]{64}$/.test(sig)
    ) {
      throw new ForbiddenException('Expired or invalid storage token.');
    }
    const expected = Buffer.from(
      this.signLocalParams(action, objectKey, exp),
      'hex',
    );
    if (!timingSafeEqual(expected, Buffer.from(sig, 'hex'))) {
      throw new ForbiddenException('Invalid storage signature.');
    }
  }

  async writeLocalObject(objectKey: string, payload: Buffer): Promise<void> {
    if (payload.length === 0 || payload.length > MAX_ATTACHMENT_BYTES) {
      throw new BadRequestException('Attachment size exceeds limit.');
    }
    const filePath = this.localSafePath(objectKey);
    await mkdir(dirname(filePath), { recursive: true });
    try {
      await writeFile(filePath, payload, { flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new ConflictException('The attachment was already uploaded.');
      }
      throw error;
    }
  }

  async readLocalObject(objectKey: string): Promise<Buffer> {
    const filePath = this.localSafePath(objectKey);
    return readFile(filePath);
  }

  presignUpload(
    objectKey: string,
    mimeType: string,
  ): {
    url: string;
    method: 'PUT';
    headers: Record<string, string>;
    expiresInSeconds: number;
  } {
    if (this.provider() === 's3') {
      return {
        url: this.presignS3('PUT', objectKey, PRESIGN_TTL_SECONDS, mimeType),
        method: 'PUT',
        headers: { 'Content-Type': mimeType, 'If-None-Match': '*' },
        expiresInSeconds: PRESIGN_TTL_SECONDS,
      };
    }

    const appUrl = this.config.get<string>(
      'APP_URL',
      'http://localhost:3000/api/v1',
    );
    const exp = Math.floor(Date.now() / 1000) + PRESIGN_TTL_SECONDS;
    const sig = this.signLocalParams('put', objectKey, exp);
    const url = new URL(`${appUrl.replace(/\/$/, '')}/chat/storage/upload`);
    url.searchParams.set('key', objectKey);
    url.searchParams.set('exp', String(exp));
    url.searchParams.set('sig', sig);
    return {
      url: url.href,
      method: 'PUT',
      headers: { 'Content-Type': mimeType },
      expiresInSeconds: PRESIGN_TTL_SECONDS,
    };
  }

  presignDownload(objectKey: string): {
    url: string;
    expiresInSeconds: number;
  } {
    if (this.provider() === 's3') {
      return {
        url: this.presignS3('GET', objectKey, PRESIGN_TTL_SECONDS),
        expiresInSeconds: PRESIGN_TTL_SECONDS,
      };
    }
    const appUrl = this.config.get<string>(
      'APP_URL',
      'http://localhost:3000/api/v1',
    );
    const exp = Math.floor(Date.now() / 1000) + PRESIGN_TTL_SECONDS;
    const sig = this.signLocalParams('get', objectKey, exp);
    const url = new URL(`${appUrl.replace(/\/$/, '')}/chat/storage/download`);
    url.searchParams.set('key', objectKey);
    url.searchParams.set('exp', String(exp));
    url.searchParams.set('sig', sig);
    return {
      url: url.href,
      expiresInSeconds: PRESIGN_TTL_SECONDS,
    };
  }

  async inspectObject(objectKey: string): Promise<{
    sizeBytes: number;
    header: Buffer;
  }> {
    if (this.provider() === 's3') {
      const url = this.presignS3('GET', objectKey, 60);
      const response = await fetch(url, {
        headers: { Range: 'bytes=0-31' },
        redirect: 'error',
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) {
        throw new BadRequestException('Uploaded attachment could not be read.');
      }
      const header = Buffer.from(await response.arrayBuffer());
      const contentRange = response.headers.get('content-range');
      const totalMatch = contentRange?.match(/\/(\d+)$/);
      const sizeBytes = totalMatch
        ? Number(totalMatch[1])
        : Number(response.headers.get('content-length') ?? header.length);
      return { sizeBytes, header };
    }

    const filePath = this.localSafePath(objectKey);
    try {
      const info = await stat(filePath);
      const buffer = await readFile(filePath);
      return {
        sizeBytes: info.size,
        header: buffer.subarray(0, 32),
      };
    } catch {
      throw new BadRequestException('Uploaded attachment was not found.');
    }
  }

  async deleteObject(objectKey: string): Promise<void> {
    if (this.provider() === 's3') {
      const url = this.presignS3('DELETE', objectKey, 60);
      const response = await fetch(url, {
        method: 'DELETE',
        redirect: 'error',
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok && response.status !== 404) {
        throw new Error('Attachment storage did not confirm deletion.');
      }
      return;
    }

    const filePath = this.localSafePath(objectKey);
    await unlink(filePath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }

  private presignS3(
    method: 'PUT' | 'GET' | 'DELETE',
    objectKey: string,
    expiresSeconds: number,
    contentType?: string,
  ): string {
    const { bucket, region, accessKeyId, secretAccessKey, endpoint } =
      this.s3Config();
    const base = endpoint
      ? new URL(endpoint)
      : new URL(`https://s3.${region}.amazonaws.com`);
    const encodedKey = objectKey
      .split('/')
      .map((part) => encodeURIComponent(part))
      .join('/');
    const canonicalUri = `${base.pathname.replace(/\/$/, '')}/${encodeURIComponent(bucket)}/${encodedKey}`;
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const scope = `${dateStamp}/${region}/s3/aws4_request`;
    const signedHeaders = contentType
      ? 'content-type;host;if-none-match'
      : 'host';
    const query = new URLSearchParams({
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': `${accessKeyId}/${scope}`,
      'X-Amz-Date': amzDate,
      'X-Amz-Expires': String(expiresSeconds),
      'X-Amz-SignedHeaders': signedHeaders,
    });
    const sortedQuery = [...query.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&');
    const canonicalHeaders = contentType
      ? `content-type:${contentType}\nhost:${base.host}\nif-none-match:*\n`
      : `host:${base.host}\n`;
    const canonicalRequest = [
      method,
      canonicalUri,
      sortedQuery,
      canonicalHeaders,
      signedHeaders,
      'UNSIGNED-PAYLOAD',
    ].join('\n');
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      scope,
      createHash('sha256').update(canonicalRequest).digest('hex'),
    ].join('\n');
    const hmac = (key: Buffer | string, data: string) =>
      createHmac('sha256', key).update(data).digest();
    const signingKey = hmac(
      hmac(hmac(hmac(`AWS4${secretAccessKey}`, dateStamp), region), 's3'),
      'aws4_request',
    );
    const signature = createHmac('sha256', signingKey)
      .update(stringToSign)
      .digest('hex');

    return `${base.origin}${canonicalUri}?${sortedQuery}&X-Amz-Signature=${signature}`;
  }
}
