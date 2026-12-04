import type { NextRequest } from 'next/server';
import { uuidPattern } from '../../../../lib/contracts';
import {
  operationsBody,
  operationsMutation,
  operationsSession,
} from '../../../../lib/operations-server';
import { json, trustedOrigin } from '../../../../lib/server-api';

type Context = RouteContext<'/api/admin/[...segments]'>;

async function mutate(request: NextRequest, { params }: Context) {
  if (!trustedOrigin(request))
    return json({ message: 'Request origin not allowed.' }, 403);
  const access = await operationsSession(true);
  if (access.response) return access.response;
  const { token, profile } = access;
  const { segments } = await params;
  const route = segments.join('/');
  const id = segments[1] ?? '';
  const hasId = uuidPattern.test(id);
  const method = request.method;

  if (method === 'POST' && route === 'specialties/reindex') {
    return operationsMutation('/doctors/sync', token, method);
  }
  if (
    method === 'DELETE' &&
    segments.length === 2 &&
    segments[0] === 'specialties' &&
    hasId
  ) {
    return operationsMutation(`/specialties/delete/${id}`, token, method);
  }

  const isCloseMonth = method === 'POST' && route === 'settlements/close-month';
  const isMarkPaid =
    method === 'POST' &&
    hasId &&
    segments.length === 3 &&
    segments[0] === 'settlements' &&
    segments[2] === 'mark-paid';
  const isCreateSpecialty = method === 'POST' && route === 'specialties';
  const isRenameSpecialty =
    method === 'PATCH' &&
    hasId &&
    segments.length === 2 &&
    segments[0] === 'specialties';
  const isAccountStatus =
    method === 'PATCH' &&
    hasId &&
    segments.length === 2 &&
    segments[0] === 'users';

  if (
    !isCloseMonth &&
    !isMarkPaid &&
    !isCreateSpecialty &&
    !isRenameSpecialty &&
    !isAccountStatus
  ) {
    return json({ message: 'Page not found.' }, 404);
  }
  const input = await operationsBody(request);
  if (input.response) return input.response;
  const { body } = input;

  if (isCloseMonth) {
    return operationsMutation('/admin/settlements/close-month', token, 'POST', {
      year: body.year,
      month: body.month,
    });
  }
  if (isMarkPaid) {
    const response = await operationsMutation(
      `/admin/settlements/${id}/mark-paid`,
      token,
      'POST',
      {
        payoutReference: body.payoutReference,
      },
    );
    return response.ok ? json({ status: 'PAID' }) : response;
  }
  if (isCreateSpecialty || isRenameSpecialty) {
    return operationsMutation(
      isCreateSpecialty ? '/specialties/create' : `/specialties/update/${id}`,
      token,
      isCreateSpecialty ? 'POST' : 'PATCH',
      { name: body.name },
    );
  }
  if (typeof body.isActive !== 'boolean' || Object.keys(body).length !== 1) {
    return json({ message: 'Provide the new account status.' }, 400);
  }
  if (!body.isActive && profile.id === id) {
    return json({ message: 'You cannot deactivate your own account.' }, 400);
  }
  const response = await operationsMutation(
    `/user/update/${id}`,
    token,
    'PATCH',
    { isActive: body.isActive },
  );
  return response.ok ? json({ isActive: body.isActive }) : response;
}

export { mutate as POST, mutate as PATCH, mutate as DELETE };
