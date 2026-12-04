import { formatCairoDateTime, type NotificationItem } from './booking';
import { uuidPattern } from './contracts';

export type NotificationTone =
  | 'message'
  | 'call'
  | 'appointment'
  | 'payment'
  | 'review'
  | 'default';

export function notificationTone(type: string): NotificationTone {
  switch (type) {
    case 'NEW_MESSAGE':
      return 'message';
    case 'INCOMING_CALL':
      return 'call';
    case 'APPOINTMENT_CREATED':
    case 'APPOINTMENT_CONFIRMED':
    case 'APPOINTMENT_CANCELLED':
    case 'APPOINTMENT_RESCHEDULED':
      return 'appointment';
    case 'PAYMENT_SUCCESS':
    case 'PAYMENT_FAILED':
      return 'payment';
    case 'REVIEW_RECEIVED':
      return 'review';
    default:
      return 'default';
  }
}

export function notificationTitle(item: Partial<NotificationItem>): string {
  const title = typeof item?.title === 'string' ? item.title.trim() : '';
  if (title) return title;
  switch (item?.type) {
    case 'NEW_MESSAGE':
      return 'New message';
    case 'INCOMING_CALL':
      return 'Incoming consultation call';
    case 'APPOINTMENT_CONFIRMED':
      return 'Appointment confirmed';
    case 'APPOINTMENT_CANCELLED':
      return 'Appointment cancelled';
    case 'APPOINTMENT_RESCHEDULED':
      return 'Appointment rescheduled';
    case 'PAYMENT_SUCCESS':
      return 'Payment confirmed';
    case 'PAYMENT_FAILED':
      return 'Payment failed';
    default:
      return 'New notification';
  }
}

export function notificationDescription(
  item: Partial<NotificationItem>,
): string | null {
  const title = typeof item?.title === 'string' ? item.title.trim() : '';
  const message = typeof item?.message === 'string' ? item.message.trim() : '';
  if (!message) return null;
  if (title && message.toLowerCase() === title.toLowerCase()) {
    switch (item.type) {
      case 'APPOINTMENT_CONFIRMED':
        return 'Your appointment has been confirmed and is ready.';
      case 'APPOINTMENT_CANCELLED':
        return 'This appointment has been cancelled.';
      case 'APPOINTMENT_RESCHEDULED':
        return 'The appointment time has been updated.';
      default:
        return null;
    }
  }
  return message;
}

export function notificationHref(
  item: NotificationItem,
  role?: string,
): string | null {
  const data = item.data;
  const conversationId =
    typeof data?.conversationId === 'string' &&
    uuidPattern.test(data.conversationId)
      ? data.conversationId
      : undefined;
  const appointmentId =
    typeof data?.appointmentId === 'string' &&
    uuidPattern.test(data.appointmentId)
      ? data.appointmentId
      : undefined;

  if (conversationId) {
    return `/messages?conversationId=${encodeURIComponent(conversationId)}`;
  }
  if (item.type === 'INCOMING_CALL' && appointmentId) {
    return `/calls/${appointmentId}`;
  }
  if (appointmentId) {
    if (role === 'DOCTOR') {
      return `/doctor/appointments?period=all&appointmentId=${encodeURIComponent(appointmentId)}`;
    }
    if (role === 'ADMIN') {
      return '/admin/appointments';
    }
    return '/appointments';
  }
  if (item.type === 'PAYMENT_SUCCESS' || item.type === 'PAYMENT_FAILED') {
    return role === 'DOCTOR' ? '/doctor/settlements' : '/appointments';
  }
  return null;
}

export function formatRelativeNotificationTime(
  iso: string,
  nowMs: number,
): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (diffSec < 45) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return `${diffDays}d ago`;
  return formatCairoDateTime(iso, 'short');
}
