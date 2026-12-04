import type { NextRequest } from 'next/server';
import {
  operationsBody,
  operationsMutation,
  operationsSession,
} from '../../../../lib/operations-server';
import { json, trustedOrigin } from '../../../../lib/server-api';

async function save(request: NextRequest) {
  if (!trustedOrigin(request))
    return json({ message: 'Request origin not allowed.' }, 403);
  const access = await operationsSession();
  if (access.response) return access.response;
  if (access.profile.role !== 'DOCTOR')
    return json({ message: 'Doctor access is required.' }, 403);
  const input = await operationsBody(request);
  if (input.response) return input.response;
  return operationsMutation(
    '/doctors/profile',
    access.token,
    request.method === 'POST' ? 'POST' : 'PATCH',
    input.body,
  );
}

export { save as POST, save as PATCH };
