import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { DoctorSchedule } from '../../../../components/doctor-schedule';
import {
  accessToken,
  refreshToken,
  sessionRole,
} from '../../../../lib/server-api';

export const metadata: Metadata = { title: 'Doctor schedule' };

export default async function DoctorSchedulePage() {
  if (!(await accessToken()) && !(await refreshToken())) {
    redirect('/sign-in?next=%2Fdoctor%2Fschedule');
  }
  const role = await sessionRole();
  const restricted = role !== undefined && role !== 'DOCTOR';
  return <DoctorSchedule restricted={restricted} />;
}
