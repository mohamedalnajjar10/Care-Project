import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { DoctorProfile } from '../../../../components/doctor-profile';
import { safeDestination, uuidPattern } from '../../../../lib/contracts';
import {
  accessToken,
  refreshToken,
  sessionRole,
} from '../../../../lib/server-api';

export const metadata: Metadata = { title: 'Doctor profile' };

export default async function DoctorPage({
  params,
  searchParams,
}: PageProps<'/doctors/[id]'>) {
  const { id } = await params;
  if (!uuidPattern.test(id)) notFound();
  if (!(await accessToken()) && !(await refreshToken())) {
    redirect(`/sign-in?next=${encodeURIComponent(`/doctors/${id}`)}`);
  }
  const { from } = await searchParams;
  const destination = safeDestination(typeof from === 'string' ? from : null);
  const back =
    destination === '/favorites' || destination.startsWith('/doctors?')
      ? destination
      : '/doctors';
  const role = await sessionRole();
  return (
    <DoctorProfile
      key={id}
      id={id}
      back={back}
      canBook={role === undefined || role === 'PATIENT'}
    />
  );
}
