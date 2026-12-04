import { redirect } from 'next/navigation';
import { operationsSession } from './operations-server';

export async function workspaceAccess(
  role: 'ADMIN' | 'DOCTOR',
  destination: string,
) {
  const access = await operationsSession(role === 'ADMIN');
  if (access.response?.status === 401) {
    redirect(`/sign-in?next=${encodeURIComponent(destination)}`);
  }
  if (access.response) return { status: access.response.status } as const;
  if (access.profile.role !== role) return { status: 403 } as const;
  return access;
}
