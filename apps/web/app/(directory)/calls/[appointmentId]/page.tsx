import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { CallRoom } from '../../../../components/call-room';
import { uuidPattern } from '../../../../lib/contracts';
import {
  accessToken,
  refreshToken,
  sessionProfile,
} from '../../../../lib/server-api';

export const metadata: Metadata = { title: 'Consultation call' };

export default async function CallRoomPage({
  params,
}: PageProps<'/calls/[appointmentId]'>) {
  const { appointmentId } = await params;
  if (!uuidPattern.test(appointmentId)) notFound();
  if (!(await accessToken()) && !(await refreshToken())) {
    redirect(`/sign-in?next=${encodeURIComponent(`/calls/${appointmentId}`)}`);
  }
  const profile = await sessionProfile();
  const backHref =
    profile?.role === 'DOCTOR' ? '/doctor/appointments' : '/appointments';
  return (
    <CallRoom
      appointmentId={appointmentId}
      currentUserId={profile?.id}
      isDoctor={profile?.role === 'DOCTOR'}
      backHref={backHref}
    />
  );
}
