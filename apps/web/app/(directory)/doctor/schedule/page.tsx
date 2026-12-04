import type { Metadata } from 'next';
import {
  DashboardWorkspace,
  WorkspaceDenied,
} from '../../../../components/dashboard-workspace';
import { DoctorSchedule } from '../../../../components/doctor-schedule';
import { workspaceAccess } from '../../../../lib/dashboard-server';

export const metadata: Metadata = { title: 'Booking availability' };
const path = '/doctor/schedule';

export default async function DoctorSchedulePage() {
  const access = await workspaceAccess('DOCTOR', path);
  if ('status' in access)
    return <WorkspaceDenied role="doctor" status={access.status} />;
  return (
    <DashboardWorkspace
      role="doctor"
      current={path}
      title="Booking availability"
    >
      <DoctorSchedule restricted={false} />
    </DashboardWorkspace>
  );
}
