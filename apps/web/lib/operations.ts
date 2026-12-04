import type { Settlement } from './booking';

export interface AdminSettlement extends Settlement {
  doctorProfile: { user: { fullName: string } };
}

export interface ProfessionalProfile {
  id: string;
  specialtyId: string;
  hospitalName: string;
  workingHours: string;
  experience: number;
  consultationFee: string;
  about: string | null;
}

export interface ManagedUser {
  id: string;
  fullName: string;
  role: 'ADMIN' | 'DOCTOR' | 'PATIENT';
  isActive: boolean;
}

export interface ManagedUsersPage {
  data: ManagedUser[];
  totalPages: number;
}

export const settlementStates = ['DRAFT', 'APPROVED', 'PAID'] as const;

export const calendarMonths = Array.from({ length: 12 }, (_, i) =>
  new Intl.DateTimeFormat('en', { month: 'long', timeZone: 'UTC' }).format(
    new Date(Date.UTC(2024, i, 1)),
  ),
);
