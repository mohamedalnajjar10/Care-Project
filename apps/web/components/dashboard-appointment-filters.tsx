import Link from 'next/link';
import { Filter } from 'lucide-react';
import { appointmentPeriods, appointmentStatusLabels } from '../lib/dashboard';

export function DashboardAppointmentFilters({
  path,
  filters,
  admin = false,
}: {
  path: string;
  filters: URLSearchParams;
  admin?: boolean;
}) {
  return (
    <form
      method="get"
      action={path}
      className="dashboard-filters"
      aria-label="Filter appointments"
    >
      {admin ? (
        <label>
          <span>Period</span>
          <select name="period" defaultValue={filters.get('period') ?? 'all'}>
            <option value="all">All appointments</option>
            {Object.entries(appointmentPeriods).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <input
          type="hidden"
          name="period"
          value={filters.get('period') ?? 'upcoming'}
        />
      )}
      <label>
        <span>Status</span>
        <select name="status" defaultValue={filters.get('status') ?? ''}>
          <option value="">All statuses</option>
          {Object.entries(appointmentStatusLabels).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>From date</span>
        <input
          type="date"
          name="from"
          min="1900-01-01"
          max="2199-12-31"
          defaultValue={filters.get('from') ?? ''}
        />
      </label>
      <label>
        <span>To date</span>
        <input
          type="date"
          name="to"
          min="1900-01-01"
          max="2199-12-31"
          defaultValue={filters.get('to') ?? ''}
        />
      </label>
      {admin && (
        <label>
          <span>Doctor name</span>
          <input
            name="doctor"
            maxLength={100}
            defaultValue={filters.get('doctor') ?? ''}
            placeholder="Search by name"
          />
        </label>
      )}
      <div className="dashboard-filter-actions">
        <button className="button primary" type="submit">
          <Filter size={16} aria-hidden="true" /> Apply filters
        </button>
        <Link className="button quiet" href={path}>
          Reset
        </Link>
      </div>
    </form>
  );
}
