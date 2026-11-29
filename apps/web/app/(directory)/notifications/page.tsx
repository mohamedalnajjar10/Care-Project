import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { NotificationCenter } from '../../../components/notification-center';
import { accessToken, refreshToken } from '../../../lib/server-api';

export const metadata: Metadata = { title: 'Notifications' };

export default async function NotificationsPage({
  searchParams,
}: PageProps<'/notifications'>) {
  const raw = (await searchParams).page;
  const requested = typeof raw === 'string' ? Number(raw) : 1;
  const page =
    Number.isSafeInteger(requested) && requested > 0 && requested <= 10_000
      ? requested
      : 1;
  if (!(await accessToken()) && !(await refreshToken())) {
    redirect(
      `/sign-in?next=${encodeURIComponent(`/notifications?page=${page}`)}`,
    );
  }
  return <NotificationCenter key={page} page={page} />;
}
