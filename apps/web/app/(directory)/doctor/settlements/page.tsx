import type { Metadata } from 'next';
import {
  DashboardWorkspace,
  WorkspaceDenied,
} from '../../../../components/dashboard-workspace';
import { DoctorSettlements } from '../../../../components/doctor-settlements';
import { workspaceAccess } from '../../../../lib/dashboard-server';

export const metadata: Metadata = { title: 'Monthly settlements' };
const path = '/doctor/settlements';

export default async function DoctorSettlementsPage() {
  const access = await workspaceAccess('DOCTOR', path);
  if ('status' in access)
    return <WorkspaceDenied role="doctor" status={access.status} />;
  return (
    <DashboardWorkspace
      role="doctor"
      current={path}
      title="Monthly settlements"
    >
      <DoctorSettlements restricted={false} />
    </DashboardWorkspace>
  );
}
