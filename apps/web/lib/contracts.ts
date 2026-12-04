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
  patient: { firstName: string };
}

export const mobilePattern =
  /^(?:(?:\+?20|0)?1[0125]\d{8}|\+[1-9]\d{7,14})$/;
export const uuidPattern = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

export function safeDestination(value: string | null): string {
  if (!value?.startsWith('/') || value.startsWith('//') || value.includes('\\'))
    return '/doctors';
  const parsed = new URL(value, 'http://cure.local');
  if (parsed.origin !== 'http://cure.local') return '/doctors';
  if (
    parsed.pathname === '/doctors' ||
    parsed.pathname === '/appointments' ||
    parsed.pathname === '/doctor/appointments' ||
    parsed.pathname === '/admin/appointments' ||
    parsed.pathname === '/admin/settlements' ||
    parsed.pathname === '/admin/users' ||
    parsed.pathname === '/admin/specialties'
  ) {
    return parsed.pathname + parsed.search;
  }
  if (
    parsed.pathname === '/favorites' ||
    parsed.pathname === '/profile' ||
    parsed.pathname === '/admin' ||
    parsed.pathname === '/doctor' ||
    parsed.pathname === '/messages' ||
    parsed.pathname === '/notifications' ||
    parsed.pathname === '/doctor/schedule' ||
    parsed.pathname === '/doctor/settlements'
  ) {
    return parsed.pathname;
  }
  const [, section, entityId] = parsed.pathname.split('/');
  if (
    (section === 'doctors' || section === 'calls') &&
    entityId &&
    parsed.pathname === `/${section}/${entityId}` &&
    uuidPattern.test(entityId)
  ) {
    return parsed.pathname;
  }
  return '/doctors';
}
