import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { DoctorSettlements } from '../../../../components/doctor-settlements';
import {
  accessToken,
  refreshToken,
  sessionRole,
} from '../../../../lib/server-api';

export const metadata: Metadata = { title: 'Doctor settlements' };

export default async function DoctorSettlementsPage() {
  if (!(await accessToken()) && !(await refreshToken())) {
    redirect('/sign-in?next=%2Fdoctor%2Fsettlements');
  }
  const role = await sessionRole();
  const restricted = role !== undefined && role !== 'DOCTOR';
  return <DoctorSettlements restricted={restricted} />;
}
