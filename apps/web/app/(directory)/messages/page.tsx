import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { ChatWorkspace } from '../../../components/chat-workspace';
import { uuidPattern } from '../../../lib/contracts';
import {
  accessToken,
  refreshToken,
  sessionProfile,
} from '../../../lib/server-api';

export const metadata: Metadata = { title: 'Messages' };

export default async function MessagesPage({
  searchParams,
}: PageProps<'/messages'>) {
  if (!(await accessToken()) && !(await refreshToken())) {
    redirect('/sign-in?next=%2Fmessages');
  }
  const params = await searchParams;
  const profile = await sessionProfile();
  const doctorProfileId =
    typeof params.doctorProfileId === 'string' &&
    uuidPattern.test(params.doctorProfileId)
      ? params.doctorProfileId
      : undefined;
  const conversationId =
    typeof params.conversationId === 'string' &&
    uuidPattern.test(params.conversationId)
      ? params.conversationId
      : undefined;
  const patientId =
    typeof params.patientId === 'string' && uuidPattern.test(params.patientId)
      ? params.patientId
      : undefined;

  return (
    <ChatWorkspace
      currentUserId={profile?.id}
      initialDoctorProfileId={doctorProfileId}
      initialConversationId={conversationId}
      initialPatientId={patientId}
    />
  );
}
