import type { Appointment } from './booking';
import { uuidPattern, type Page } from './contracts';

export const appointmentStatusLabels = {
  PENDING: 'Awaiting payment',
  CONFIRMED: 'Confirmed',
  RESCHEDULED: 'Rescheduled',
  CANCELLED: 'Cancelled',
  COMPLETED: 'Completed',
  EXPIRED: 'Expired',
} satisfies Record<Appointment['status'], string>;

export const appointmentPeriods = {
  today: 'Today',
  upcoming: 'Upcoming',
  past: 'Past',
} as const;

export type DashboardSearchParams = Record<
  string,
  string | string[] | undefined
>;

export interface AdminFinancialOverview {
  currency: string;
  currentPeriod: { year: number; month: number };
  grossCollectedAmount: string;
  refundedAmount: string;
  retainedAmount: string;
  platformFeeAmount: string;
  doctorNetPayoutsAmount: string;
  monthGrossAmount: string;
  monthPlatformFeeAmount: string;
  monthNetPayoutAmount: string;
  monthRefundedAmount: string;
  draftPayoutCount: number;
  draftPayoutAmount: string;
  approvedPayoutCount: number;
  approvedPayoutAmount: string;
  paidPayoutCount: number;
  paidPayoutAmount: string;
  completedPayments: number;
  processingPayments: number;
  pendingRefundPayments: number;
  failedRefundPayments: number;
  legacyMixedSettlements: number;
}

export interface AdminOverview {
  date: string;
  timeZone: string;
  appointmentsToday: number;
  activePatients: number;
  activeDoctors: number;
  activeAdmins: number;
  draftSettlements: number;
  approvedSettlements: number;
  financials?: AdminFinancialOverview;
}

interface SummaryAppointment {
  id: string;
  appointmentDate: string;
  status: Appointment['status'];
}

export type AdminAppointment = SummaryAppointment & { doctorName: string };
export type AdminAppointmentPage = Page<AdminAppointment> & {
  timeZone: string;
};
export type DoctorAppointment = SummaryAppointment & {
  patientName: string;
  paid: boolean;
};

export interface DoctorOverview {
  schedule: {
    date: string;
    asOf: string;
    timeZone: string;
    next: DoctorAppointment | null;
    today: DoctorAppointment[];
    totalToday: number;
  } | null;
}

export function pageNumber(value: DashboardSearchParams[string]): number {
  const number =
    typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : 1;
  return number >= 1 && number <= 10_000 ? number : 1;
}

export function calendarDate(value: DashboardSearchParams[string]): string {
  if (
    typeof value !== 'string' ||
    !/^(?:19|20|21)\d{2}-\d{2}-\d{2}$/.test(value)
  )
    return '';
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) &&
    new Date(timestamp).toISOString().startsWith(value)
    ? value
    : '';
}

export function searchText(value: DashboardSearchParams[string]): string {
  return typeof value === 'string' ? value.trim().slice(0, 100) : '';
}

export function appointmentFilters(
  input: DashboardSearchParams,
  options: {
    admin?: boolean;
    defaultPeriod?: keyof typeof appointmentPeriods;
  } = {},
) {
  const filters = new URLSearchParams();
  const period =
    Object.keys(appointmentPeriods).find((value) => value === input.period) ??
    (input.period === 'all' ? 'all' : options.defaultPeriod);
  const status = Object.keys(appointmentStatusLabels).find(
    (value) => value === input.status,
  );
  const from = calendarDate(input.from);
  const to = calendarDate(input.to);
  const doctor = options.admin ? searchText(input.doctor) : '';
  if (
    !options.admin &&
    typeof input.appointmentId === 'string' &&
    uuidPattern.test(input.appointmentId)
  ) {
    filters.set('appointmentId', input.appointmentId);
  }
  if (period) filters.set('period', period);
  if (status) filters.set('status', status);
  if (from) filters.set('from', from);
  if (to) filters.set('to', to);
  if (doctor) filters.set('doctor', doctor);
  return filters;
}

export function appointmentApiQuery(filters: URLSearchParams, page: number) {
  const query = new URLSearchParams(filters);
  if (query.get('period') === 'all') query.delete('period');
  query.set('page', String(page));
  return query;
}

export function queryHref(path: string, filters: URLSearchParams) {
  return filters.size ? `${path}?${filters}` : path;
}

export function displayCalendarDate(date: string) {
  return new Intl.DateTimeFormat('en', {
    dateStyle: 'full',
    timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00Z`));
}
