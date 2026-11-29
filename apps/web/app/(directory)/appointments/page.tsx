import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { AppointmentList } from '../../../components/appointment-list';
import {
  accessToken,
  refreshToken,
  sessionRole,
} from '../../../lib/server-api';

export const metadata: Metadata = { title: 'My appointments' };

export default async function AppointmentsPage({
  searchParams,
}: PageProps<'/appointments'>) {
  const params = await searchParams;
  const raw = params.page;
  const requested = typeof raw === 'string' ? Number(raw) : 1;
  const page =
    Number.isSafeInteger(requested) && requested > 0 && requested <= 10_000
      ? requested
      : 1;
  if (!(await accessToken()) && !(await refreshToken())) {
    redirect(
      `/sign-in?next=${encodeURIComponent(`/appointments?page=${page}`)}`,
    );
  }
  const role = await sessionRole();
  const restricted =
    role !== undefined && role !== 'PATIENT' && role !== 'DOCTOR';
  const hasPaymobReturn =
    typeof params.success === 'string' ||
    typeof params.pending === 'string' ||
    typeof params.merchant_order_id === 'string';
  return (
    <AppointmentList
      key={`${page}:${hasPaymobReturn ? 'return' : 'list'}`}
      page={page}
      restricted={restricted}
      verifyingReturn={hasPaymobReturn}
    />
  );
}
