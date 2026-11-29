import type { NextRequest } from 'next/server';
import { uuidPattern, type Page, type Review } from '../../../../lib/contracts';
import {
  accessToken,
  bearer,
  json,
  trustedOrigin,
  upstream,
} from '../../../../lib/server-api';

type Context = RouteContext<'/api/directory/[[...segments]]'>;

export async function GET(request: NextRequest, context: Context) {
  const token = await accessToken();
  if (!token) return json({ message: 'Please sign in.' }, 401);
  const headers = bearer(token);
  const { segments = [] } = await context.params;
  const [id, action] = segments;
  if (!segments.length) {
    const query = new URLSearchParams({ type: 'doctor', limit: '9' });
    for (const key of ['searchTerm', 'specialtyId', 'sortBy', 'page']) {
      const value = request.nextUrl.searchParams.get(key);
      if (value) query.set(key, value);
    }
    return upstream(`/doctors/search?${query}`, { headers });
  }
  if (id === 'specialties' && segments.length === 1) {
    return upstream('/specialties?limit=100', { headers });
  }
  if (id === 'favorites' && segments.length === 1) {
    return upstream('/doctors/favorites', { headers });
  }
  if (!uuidPattern.test(id) || segments.length > 2)
    return json({ message: 'Doctor profile not found.' }, 404);
  if (action === 'reviews') {
    const response = await upstream(`/reviews/doctor/${id}?limit=4`, {
      headers,
    });
    if (!response.ok) return response;
    const payload = (await response.json()) as Page<Review>;
    return json({
      data: payload.data.map(({ id, rating, comment, createdAt, patient }) => ({
        id,
        rating,
        comment,
        createdAt,
        patient: { firstName: patient.firstName },
      })),
      meta: payload.meta,
    });
  }
  if (!action) return upstream(`/doctors/${id}`, { headers });
  return json({ message: 'Doctor profile not found.' }, 404);
}

async function setFavorite(request: NextRequest, context: Context) {
  if (!trustedOrigin(request))
    return json({ message: 'Request origin not allowed.' }, 403);
  const token = await accessToken();
  if (!token) return json({ message: 'Please sign in.' }, 401);
  const { segments = [] } = await context.params;
  const [id, action] = segments;
  if (segments.length !== 2 || !uuidPattern.test(id) || action !== 'favorite') {
    return json({ message: 'Doctor profile not found.' }, 404);
  }
  return upstream(`/doctors/${id}/favorite`, {
    method: request.method,
    headers: bearer(token),
  });
}

export const PUT = setFavorite;
export const DELETE = setFavorite;
