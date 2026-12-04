import { protectedRequest } from './client-api';
import type { Page } from './contracts';

export interface Availability {
  clinicTimezone: string;
  bookingLeadTimeMinutes?: number;
  slots: { id: string; startsAt: string; endsAt: string; isPublished?: boolean }[];
}

export type PaymentStatus =
  | 'PENDING'
  | 'PROCESSING'
  | 'COMPLETED'
  | 'REFUND_PENDING'
  | 'REFUNDED'
  | 'REFUND_FAILED'
  | 'CANCELLED'
  | 'FAILED';

export type AppointmentTab = 'active' | 'completed' | 'history';

export interface PaymobVerifyResult {
  status: 'confirmed' | 'pending' | 'failed' | 'refund_pending' | 'not_found';
  appointmentId?: string;
}

export interface PaymobReturnContext {
  appointmentId?: string;
  transactionId?: string;
  orderId?: string;
  success?: 'true' | 'false';
  pending?: 'true' | 'false';
}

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
  patient: { id?: string; fullName: string };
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
  legacyMixedCurrency?: boolean;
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

export interface ConversationsPage {
  data: ChatConversation[];
  nextCursor: { updatedAt: string; id: string } | null;
}

export interface ChatConversation {
  id: string;
  patientId: string;
  doctorProfileId: string;
  lastMessageAt: string | null;
  canSendMessages?: boolean;
  closedReason?: 'CONSULTATION_ENDED' | null;
  activeAppointmentId?: string | null;
  activeAppointmentDate?: string | null;
  activeAppointmentStatus?: Appointment['status'] | null;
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

export interface ConversationStatusUpdate {
  conversationId: string;
  canSendMessages: boolean;
  closedReason: 'CONSULTATION_ENDED' | null;
  activeAppointmentId: string | null;
  activeAppointmentDate: string | null;
  activeAppointmentStatus: Appointment['status'] | null;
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
  iceServers?: {
    urls: string | string[];
    username?: string;
    credential?: string;
  }[];
  turnConfigured?: boolean;
  expiresAt?: string;
  token?: string;
}

export interface CallStatusResponse {
  eligible: boolean;
  reason: string | null;
  appointmentStatus?: Appointment['status'];
  appointmentStartsAt: string;
  windowStart: string;
  windowEnd: string;
  peerName?: string | null;
  session: CallSession | null;
}

export interface StartCallResponse {
  session: CallSession;
  credentials: CallCredentials;
}

export {
  CAIRO_TIMEZONE,
  appointmentTime,
  cairoCalendarDate,
  cairoSlotToUtcIso,
  formatCairoDate,
  formatCairoDateTime,
  formatCallWindow,
} from './date-time';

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
  row: Pick<Appointment, 'status' | 'appointmentDate'> & { payment?: Pick<AppointmentPayment, 'status'> | null },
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
