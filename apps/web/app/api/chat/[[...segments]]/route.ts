import { NextResponse, type NextRequest } from 'next/server';
import { uuidPattern } from '../../../../lib/contracts';
import {
  accessToken,
  bearer,
  json,
  trustedOrigin,
  upstream,
} from '../../../../lib/server-api';

const PREVIEW_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

function isSafePreviewUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:') return true;
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

type Context = RouteContext<'/api/chat/[[...segments]]'>;

export async function GET(request: NextRequest, { params }: Context) {
  const token = await accessToken();
  if (!token) return json({ message: 'Please sign in.' }, 401);
  const { segments = [] } = await params;

  if (segments.length === 1 && segments[0] === 'conversations') {
    const query = new URLSearchParams();
    for (const key of ['q', 'cursorUpdatedAt', 'cursorId', 'conversationId', 'patientId', 'doctorProfileId']) {
      const value = request.nextUrl.searchParams.get(key);
      if (value) query.set(key, value);
    }
    const suffix = query.size ? `?${query}` : '';
    return upstream(`/chat/conversations${suffix}`, { headers: bearer(token) });
  }
  if (
    segments.length === 3 &&
    segments[0] === 'conversations' &&
    uuidPattern.test(segments[1]) &&
    segments[2] === 'messages'
  ) {
    const query = new URLSearchParams();
    for (const key of ['cursorCreatedAt', 'cursorId', 'limit']) {
      const value = request.nextUrl.searchParams.get(key);
      if (value) query.set(key, value);
    }
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return upstream(`/chat/conversations/${segments[1]}/messages${suffix}`, {
      headers: bearer(token),
    });
  }
  if (
    segments.length === 5 &&
    segments[0] === 'conversations' &&
    uuidPattern.test(segments[1]) &&
    segments[2] === 'attachments' &&
    uuidPattern.test(segments[3]) &&
    segments[4] === 'download-url'
  ) {
    return upstream(
      `/chat/conversations/${segments[1]}/attachments/${segments[3]}/download-url`,
      { headers: bearer(token) },
    );
  }
  if (
    segments.length === 5 &&
    segments[0] === 'conversations' &&
    uuidPattern.test(segments[1]) &&
    segments[2] === 'attachments' &&
    uuidPattern.test(segments[3]) &&
    segments[4] === 'preview'
  ) {
    const signedRes = await upstream(
      `/chat/conversations/${segments[1]}/attachments/${segments[3]}/download-url`,
      { headers: bearer(token) },
    );
    if (!signedRes.ok) return signedRes;
    const payload = (await signedRes.json()) as {
      downloadUrl?: string;
      mimeType?: string;
    };
    if (
      !payload.downloadUrl ||
      !payload.mimeType ||
      !PREVIEW_IMAGE_MIMES.has(payload.mimeType) ||
      !isSafePreviewUrl(payload.downloadUrl)
    ) {
      return json({ message: 'Image preview is not available.' }, 415);
    }
    try {
      const fileRes = await fetch(payload.downloadUrl, {
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(8_000),
      });
      if (!fileRes.ok) {
        return json({ message: 'Could not load image preview.' }, 502);
      }
      const bytes = await fileRes.arrayBuffer();
      return new NextResponse(bytes, {
        status: 200,
        headers: {
          'Content-Type': payload.mimeType,
          'Cache-Control': 'private, max-age=300',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    } catch {
      return json({ message: 'Could not load image preview.' }, 502);
    }
  }
  return json({ message: 'Page not found.' }, 404);
}

export async function POST(request: NextRequest, { params }: Context) {
  if (!trustedOrigin(request)) {
    return json({ message: 'Request origin not allowed.' }, 403);
  }
  const token = await accessToken();
  if (!token) return json({ message: 'Please sign in.' }, 401);
  const { segments = [] } = await params;

  if (
    segments.length === 3 &&
    segments[0] === 'conversations' &&
    uuidPattern.test(segments[1]) &&
    segments[2] === 'messages'
  ) {
    const body = await request.text();
    return upstream(`/chat/conversations/${segments[1]}/messages`, {
      method: 'POST',
      headers: { ...bearer(token), 'Content-Type': 'application/json' },
      body,
    });
  }

  if (
    segments.length === 4 &&
    segments[0] === 'conversations' &&
    uuidPattern.test(segments[1]) &&
    segments[2] === 'attachments' &&
    segments[3] === 'presign'
  ) {
    const body = await request.text();
    return upstream(`/chat/conversations/${segments[1]}/attachments/presign`, {
      method: 'POST',
      headers: { ...bearer(token), 'Content-Type': 'application/json' },
      body,
    });
  }

  if (
    segments.length === 5 &&
    segments[0] === 'conversations' &&
    uuidPattern.test(segments[1]) &&
    segments[2] === 'attachments' &&
    uuidPattern.test(segments[3]) &&
    segments[4] === 'confirm'
  ) {
    return upstream(
      `/chat/conversations/${segments[1]}/attachments/${segments[3]}/confirm`,
      { method: 'POST', headers: bearer(token) },
    );
  }

  return json({ message: 'Page not found.' }, 404);
}
