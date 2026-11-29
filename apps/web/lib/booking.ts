import { protectedRequest } from './client-api';
import type { Page } from './contracts';

export interface Availability {
  clinicTimezone: string;
  slots: { id: string; startsAt: string; endsAt: string }[];
}

export interface Appointment {
  id: string;
  doctorProfileId: string;
  appointmentDate: string;
  expiresAt: string | null;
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
}

export type AppointmentPage = Page<Appointment> & {
  perspective: 'patient' | 'doctor';
};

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

export function bookingRequest<T>(path = '', init?: RequestInit) {
  return protectedRequest<T>(`/api/booking${path}`, init);
}
