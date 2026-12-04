import { protectedRequest } from './client-api';
import type { Page } from './contracts';

export interface Availability {
  clinicTimezone: string;
  bookingLeadTimeMinutes?: number;
  slots: { id: string; startsAt: string; endsAt: string; isPublished?: boolean }[];
}

export type PaymentStatus =
  | 'PROCESSING'
  | 'COMPLETED'
  | 'REFUND_PENDING'
  | 'REFUNDED'
  | 'REFUND_FAILED'
  | 'CANCELLED'
  | 'FAILED';

export interface AppointmentPayment {
  id: string;
  amount: string;
  currency: string;
  status: PaymentStatus;
  paymentMethod: string;
  refundAmount: string | null;
  refundedAt: string | null;
  completedAt: string | null;
}

export interface Appointment {
  id: string;
  doctorProfileId: string;
  appointmentDate: string;
  expiresAt: string | null;
  quotedAmount?: string;
  quotedCurrency?: string;
  patient: { fullName: string };
  status:
    | 'PENDING'
    | 'CONFIRMED'
    | 'CANCELLED'
    | 'COMPLETED'
    | 'RESCHEDULED'
    | 'EXPIRED';
  doctorProfile: {
    hospitalName: string;
    clinicTimezone: string;
    user: { fullName: string };
  };
  payment?: AppointmentPayment | null;
}

export type AppointmentPage = Page<Appointment> & {
  perspective: 'patient' | 'doctor';
};

export interface DoctorSchedule {
  id: string;
  clinicTimezone: string;
  bookingLeadTimeMinutes: number;
  slots: {
    id: string;
    doctorProfileId: string;
    startsAt: string;
    endsAt: string;
    isPublished: boolean;
  }[];
}

export interface SettlementEntry {
  id: string;
  paymentId: string;
  appointmentId: string;
  entryType: 'CAPTURE' | 'REFUND';
  currency: string;
  grossDeltaAmount: string;
  refundDeltaAmount: string;
  retainedDeltaAmount: string;
  feeDeltaAmount: string;
  netDeltaAmount: string;
  occurredAt: string;
}

export interface Settlement {
  id: string;
  doctorProfileId: string;
  periodYear: number;
  periodMonth: number;
  currency: string;
  grossAmount: string;
  refundedAmount: string;
  retainedAmount: string;
  platformFeeAmount: string;
  netPayoutAmount: string;
  status: 'DRAFT' | 'APPROVED' | 'PAID';
  payoutReference: string | null;
  approvedAt: string | null;
  paidAt: string | null;
  entries: SettlementEntry[];
}

export interface NotificationItem {
  id: string;
  type: string;
  title: string;
  message: string;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
  data?: Record<string, unknown> | null;
}

export interface NotificationsPage {
  data: NotificationItem[];
  meta: {
    total: number;
    unreadCount: number;
    page: number;
    limit: number;
    totalPages: number;
  };
}

export interface ChatAttachment {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  senderId: string;
  clientMessageId: string;
  type: 'TEXT' | 'ATTACHMENT' | 'SYSTEM';
  body: string | null;
  createdAt: string;
  attachment: ChatAttachment | null;
}

export interface ChatConversation {
  id: string;
  patientId: string;
  doctorProfileId: string;
  lastMessageAt: string | null;
  patient: { id: string; fullName: string; avatar: string | null };
  doctorProfile: {
    id: string;
    userId: string;
    hospitalName: string;
    specialty: { id: string; name: string } | null;
    user: { id: string; fullName: string; avatar: string | null };
  };
  lastMessage: {
    id: string;
    senderId: string;
    type: string;
    body: string | null;
    createdAt: string;
  } | null;
}

export interface MessagesPage {
  data: ChatMessage[];
  hasMore: boolean;
  nextCursor: { createdAt: string; id: string } | null;
}

export interface CallSession {
  id: string;
  appointmentId: string;
  conversationId: string | null;
  initiatedById: string;
  callType: 'AUDIO' | 'VIDEO';
  status: 'RINGING' | 'ACTIVE' | 'ENDED' | 'MISSED';
  roomName: string;
  startedAt: string | null;
  endedAt: string | null;
  expiresAt: string;
}

export interface CallCredentials {
  provider: 'livekit' | 'webrtc';
  url?: string;
  signalNamespace?: string;
  roomName: string;
  iceServers?: { urls: string | string[] }[];
  token: string;
}

export interface CallStatusResponse {
  eligible: boolean;
  reason: string | null;
  windowStart: string;
  windowEnd: string;
  session: CallSession | null;
}

export interface StartCallResponse {
  session: CallSession;
  credentials: CallCredentials;
}

export function appointmentTime(date: string, zone: string, withZone = false) {
  return new Intl.DateTimeFormat('en', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: zone,
    ...(withZone ? { timeZoneName: 'short' } : {}),
  }).format(new Date(date));
}

export function isAppointmentPaid(row: Appointment): boolean {
  return Boolean(
    row.payment &&
      ['COMPLETED', 'REFUND_PENDING', 'REFUNDED', 'REFUND_FAILED'].includes(
        row.payment.status,
      ),
  );
}

export function canPatientReschedule(
  row: Appointment,
  doctorView: boolean,
  nowMs: number,
): boolean {
  if (doctorView) return true;
  if (!isAppointmentPaid(row)) return true;
  return new Date(row.appointmentDate).getTime() - nowMs > 24 * 60 * 60_000;
}

export function canAccessCallWindow(
  row: Appointment,
  nowMs: number,
): boolean {
  if (!['CONFIRMED', 'RESCHEDULED'].includes(row.status)) return false;
  if (row.payment?.status !== 'COMPLETED') return false;
  const start = new Date(row.appointmentDate).getTime();
  return nowMs >= start - 5 * 60_000 && nowMs <= start + 30 * 60_000;
}

export function bookingRequest<T>(path = '', init?: RequestInit) {
  return protectedRequest<T>(`/api/booking${path}`, init);
}
