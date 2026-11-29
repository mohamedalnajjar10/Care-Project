export type OtpPurpose = 'SIGN_IN' | 'SIGN_UP';

export interface OtpChallenge {
  mobile: string;
  purpose: OtpPurpose;
  expiresInSeconds: number;
  resendInSeconds: number;
}

export interface DoctorCard {
  id: string;
  fullName: string;
  avatar: string | null;
  specialty: string;
  specialtyId: string;
  hospitalName: string;
  workingHours: string;
  experience: number;
  consultationFee: string;
  rating: number;
  isFavorite: boolean;
}

export interface DoctorDetail extends DoctorCard {
  reviewsCount: number;
  about: string | null;
}

export interface Specialty {
  id: string;
  name: string;
}

export interface Meta {
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface Page<T> {
  data: T[];
  meta: Meta;
}

export interface Review {
  id: string;
  rating: number;
  comment: string | null;
  createdAt: string;
  patient: { fullName: string };
}

export const mobilePattern = /^\+[1-9]\d{7,14}$/;
export const uuidPattern = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

export function safeDestination(value: string | null): string {
  if (!value?.startsWith('/') || value.startsWith('//') || value.includes('\\'))
    return '/doctors';
  const parsed = new URL(value, 'http://cure.local');
  if (parsed.origin !== 'http://cure.local') return '/doctors';
  if (parsed.pathname === '/doctors') return parsed.pathname + parsed.search;
  if (parsed.pathname === '/favorites') return parsed.pathname;
  if (parsed.pathname === '/appointments') return parsed.pathname + parsed.search;
  const doctorId = parsed.pathname.split('/')[2];
  return parsed.pathname === `/doctors/${doctorId}` &&
    uuidPattern.test(doctorId)
    ? parsed.pathname
    : '/doctors';
}
