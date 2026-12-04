import { SiteShell } from '../../components/site-shell';
import { sessionRole } from '../../lib/server-api';

export default async function DirectoryLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const role = await sessionRole();
  return (
    <SiteShell
      showAppointments={
        role === undefined || role === 'PATIENT' || role === 'DOCTOR'
      }
      role={role}
    >
      {children}
    </SiteShell>
  );
}
