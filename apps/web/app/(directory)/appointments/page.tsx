import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { AppointmentList } from '../../../components/appointment-list';
import type { AppointmentTab, PaymobReturnContext } from '../../../lib/booking';
import {
  accessToken,
  refreshToken,
  sessionRole,
} from '../../../lib/server-api';

export const metadata: Metadata = { title: 'My appointments' };

function parseTab(value: string | string[] | undefined): AppointmentTab {
  if (value === 'completed' || value === 'history') return value;
  return 'active';
}

function numericParam(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' && /^\d{1,20}$/.test(value) ? value : undefined;
}

function booleanParam(
  value: string | string[] | undefined,
): 'true' | 'false' | undefined {
  return value === 'true' || value === 'false' ? value : undefined;
}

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
  const activeTab = parseTab(params.tab);
  if (!(await accessToken()) && !(await refreshToken())) {
    const nextParams = new URLSearchParams();
    if (activeTab !== 'active') nextParams.set('tab', activeTab);
    if (page > 1) nextParams.set('page', String(page));
    const nextUrl = nextParams.size
      ? `/appointments?${nextParams}`
      : '/appointments';
    redirect(`/sign-in?next=${encodeURIComponent(nextUrl)}`);
  }
  const role = await sessionRole();
  if (role === 'ADMIN') {
    redirect('/admin/appointments');
  }
  const restricted =
    role !== undefined && role !== 'PATIENT' && role !== 'DOCTOR';
  const transactionId = numericParam(params.id);
  const orderId = numericParam(params.order);
  const success = booleanParam(params.success);
  const pending = booleanParam(params.pending);
  const hasPaymobReturn = Boolean(
    transactionId ||
      orderId ||
      success !== undefined ||
      pending !== undefined ||
      typeof params.merchant_order_id === 'string',
  );
  const paymobReturn: PaymobReturnContext | undefined = hasPaymobReturn
    ? { transactionId, orderId, success, pending }
    : undefined;
  return (
    <AppointmentList
      key={`${activeTab}:${page}:${hasPaymobReturn ? 'return' : 'list'}`}
      page={page}
      activeTab={activeTab}
      restricted={restricted}
      paymobReturn={paymobReturn}
    />
  );
}
