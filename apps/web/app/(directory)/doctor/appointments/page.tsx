import type { Metadata } from 'next';
import Link from 'next/link';
import { AppointmentList } from '../../../../components/appointment-list';
import { DashboardAppointmentFilters } from '../../../../components/dashboard-appointment-filters';
import {
  DashboardWorkspace,
  WorkspaceDenied,
} from '../../../../components/dashboard-workspace';
import {
  appointmentFilters,
  pageNumber,
  queryHref,
} from '../../../../lib/dashboard';
import { workspaceAccess } from '../../../../lib/dashboard-server';

export const metadata: Metadata = { title: 'Doctor appointments' };
const path = '/doctor/appointments';

export default async function DoctorAppointmentsPage({
  searchParams,
}: PageProps<'/doctor/appointments'>) {
  const input = await searchParams;
  const page = pageNumber(input.page);
  const filters = appointmentFilters(input, { defaultPeriod: 'upcoming' });
  const destination = new URLSearchParams(filters);
  if (page > 1) destination.set('page', String(page));
  const access = await workspaceAccess('DOCTOR', queryHref(path, destination));
  if ('status' in access)
    return <WorkspaceDenied role="doctor" status={access.status} />;

  const from = filters.get('from');
  const to = filters.get('to');
  const invalidRange = Boolean(from && to && from > to);
  const period = filters.get('period');
  const selectedAppointment = filters.has('appointmentId');

  return (
    <DashboardWorkspace
      role="doctor"
      current={path}
      title={selectedAppointment ? 'Appointment details' : 'My appointments'}
      description="Review and manage appointments in your clinic’s time zone."
    >
      {selectedAppointment ? (
        <Link href={path} className="button secondary dashboard-back">
          View all appointments
        </Link>
      ) : (
        <>
          <nav className="dashboard-tabs" aria-label="Appointment periods">
            {[
              ['upcoming', 'Upcoming'],
              ['today', 'Today'],
              ['past', 'Past'],
              ['all', 'All appointments'],
            ].map(([value, label]) => {
              const selection = new URLSearchParams(filters);
              selection.set('period', value);
              return (
                <Link
                  key={value}
                  href={queryHref(path, selection)}
                  aria-current={period === value ? 'page' : undefined}
                >
                  {label}
                </Link>
              );
            })}
          </nav>
          <DashboardAppointmentFilters
            key={filters.toString()}
            path={path}
            filters={filters}
          />
        </>
      )}
      {invalidRange ? (
        <p className="state-panel field-error" role="alert">
          The start date must be on or before the end date.
        </p>
      ) : (
        <AppointmentList
          key={destination.toString()}
          page={page}
          restricted={false}
          workspaceFilters={filters.toString()}
        />
      )}
    </DashboardWorkspace>
  );
}
