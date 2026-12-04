import type { Metadata } from 'next';
import Link from 'next/link';
import { DashboardAppointmentFilters } from '../../../../components/dashboard-appointment-filters';
import {
  AppointmentBadge,
  DashboardError,
  DashboardPagination,
  DashboardWorkspace,
  WorkspaceDenied,
} from '../../../../components/dashboard-workspace';
import { appointmentTime } from '../../../../lib/booking';
import {
  appointmentApiQuery,
  appointmentFilters,
  pageNumber,
  queryHref,
  type AdminAppointmentPage,
} from '../../../../lib/dashboard';
import { workspaceAccess } from '../../../../lib/dashboard-server';
import { bearer, upstream } from '../../../../lib/server-api';

export const metadata: Metadata = { title: 'Administration appointments' };
const path = '/admin/appointments';

export default async function AdminAppointmentsPage({
  searchParams,
}: PageProps<'/admin/appointments'>) {
  const input = await searchParams;
  const page = pageNumber(input.page);
  const filters = appointmentFilters(input, { admin: true });
  const query = appointmentApiQuery(filters, page);
  const access = await workspaceAccess('ADMIN', queryHref(path, query));
  if ('status' in access)
    return <WorkspaceDenied role="admin" status={access.status} />;

  const from = filters.get('from');
  const to = filters.get('to');
  const invalidRange = Boolean(from && to && from > to);
  const response = invalidRange
    ? null
    : await upstream(`/admin/appointments?${query}`, {
        headers: bearer(access.token),
      });
  const appointments = response?.ok
    ? ((await response.json()) as AdminAppointmentPage)
    : null;

  return (
    <DashboardWorkspace
      role="admin"
      current={path}
      title="Appointments"
      description="Review appointments across Cure. Dates and times are shown in Cairo time."
    >
      <DashboardAppointmentFilters
        key={filters.toString()}
        path={path}
        filters={filters}
        admin
      />
      {invalidRange ? (
        <p className="state-panel field-error" role="alert">
          The start date must be on or before the end date.
        </p>
      ) : !appointments ? (
        <DashboardError>Could not load appointments.</DashboardError>
      ) : (
        <section
          className="dashboard-panel"
          aria-labelledby="appointment-results"
        >
          <div className="dashboard-panel-heading">
            <h2 id="appointment-results">Appointment results</h2>
            <span>{appointments.meta.total.toLocaleString('en')} total</span>
          </div>
          {!appointments.data.length ? (
            <div className="dashboard-state">
              <p>No appointments on this page match your filters.</p>
              <Link href={path}>Reset filters</Link>
            </div>
          ) : (
            <table className="dashboard-table" role="table">
              <thead role="rowgroup">
                <tr role="row">
                  <th scope="col" role="columnheader">
                    Date and time
                  </th>
                  <th scope="col" role="columnheader">
                    Doctor
                  </th>
                  <th scope="col" role="columnheader">
                    Status
                  </th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {appointments.data.map((row) => (
                  <tr key={row.id} role="row">
                    <td role="cell">
                      <span
                        className="dashboard-mobile-field"
                        aria-hidden="true"
                      >
                        Date and time
                      </span>
                      <time dateTime={row.appointmentDate}>
                        {appointmentTime(
                          row.appointmentDate,
                          appointments.timeZone,
                          true,
                          true,
                        )}
                      </time>
                    </td>
                    <td role="cell">
                      <span
                        className="dashboard-mobile-field"
                        aria-hidden="true"
                      >
                        Doctor
                      </span>
                      {row.doctorName}
                    </td>
                    <td role="cell">
                      <span
                        className="dashboard-mobile-field"
                        aria-hidden="true"
                      >
                        Status
                      </span>
                      <AppointmentBadge status={row.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <DashboardPagination
            path={path}
            filters={filters}
            page={page}
            total={appointments.meta.totalPages}
          />
        </section>
      )}
    </DashboardWorkspace>
  );
}
