import Link from 'next/link';
import {
  ArrowRight,
  Banknote,
  Bell,
  CalendarClock,
  CalendarDays,
  ClipboardList,
  LayoutDashboard,
  MessageSquare,
  Tags,
  UserRound,
  Users,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type { Appointment } from '../lib/booking';
import { appointmentStatusLabels, queryHref } from '../lib/dashboard';
import { RetryOperations } from './operation-forms';

const adminLinks = [
  { href: '/admin', name: 'Overview', icon: LayoutDashboard },
  { href: '/admin/settlements', name: 'Settlements', icon: Banknote },
  { href: '/admin/appointments', name: 'Appointments', icon: CalendarDays },
  { href: '/admin/users', name: 'Users', icon: Users },
  { href: '/admin/specialties', name: 'Specialties', icon: Tags },
];
const doctorLinks = [
  { href: '/doctor', name: 'Overview', icon: LayoutDashboard },
  { href: '/doctor/appointments', name: 'Appointments', icon: CalendarDays },
  {
    href: '/doctor/schedule',
    name: 'Booking availability',
    icon: CalendarClock,
  },
  { href: '/messages', name: 'Messages', icon: MessageSquare },
  { href: '/notifications', name: 'Notifications', icon: Bell },
  { href: '/doctor/settlements', name: 'Settlements', icon: Banknote },
  { href: '/profile', name: 'Professional profile', icon: UserRound },
];

export function DashboardWorkspace({
  role,
  current,
  title,
  description,
  action,
  children,
}: {
  role: 'admin' | 'doctor';
  current: string;
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  const label = role === 'admin' ? 'Administration' : 'Doctor workspace';
  return (
    <main id="main" className="shell dashboard">
      <aside className="dashboard-sidebar">
        <p className="dashboard-sidebar-title">{label}</p>
        <nav aria-label={label}>
          {(role === 'admin' ? adminLinks : doctorLinks).map(
            ({ href, name, icon: Icon }) => (
              <Link
                key={href}
                href={href}
                aria-current={href === current ? 'page' : undefined}
              >
                <Icon size={18} aria-hidden="true" />
                {name}
              </Link>
            ),
          )}
        </nav>
      </aside>
      <div className="dashboard-main">
        <header className="dashboard-heading">
          <div>
            <h1>{title}</h1>
            {description && <p>{description}</p>}
          </div>
          {action}
        </header>
        {children}
      </div>
    </main>
  );
}

export function DashboardError({ children }: { children: ReactNode }) {
  return (
    <div className="state-panel dashboard-state">
      <p role="alert">{children}</p>
      <RetryOperations />
    </div>
  );
}

export function WorkspaceDenied({
  role,
  status,
}: {
  role: 'admin' | 'doctor';
  status: number;
}) {
  const label = role === 'admin' ? 'Administration' : 'Doctor workspace';
  return (
    <main id="main" className="shell directory">
      <h1>{label}</h1>
      {status === 403 ? (
        <div className="state-panel dashboard-state">
          <p role="alert">
            {role === 'admin' ? 'Administrator' : 'Doctor'} access is required.
          </p>
          <Link href="/doctors">Find doctors</Link>
        </div>
      ) : (
        <DashboardError>Could not open this workspace.</DashboardError>
      )}
    </main>
  );
}

export function DashboardLoading({ label }: { label: string }) {
  return (
    <main id="main" className="shell directory" aria-busy="true">
      <p className="state-panel" role="status">
        Loading {label}…
      </p>
    </main>
  );
}

export function AppointmentBadge({
  status,
}: {
  status: Appointment['status'];
}) {
  return (
    <span className="dashboard-status" data-status={status}>
      {appointmentStatusLabels[status]}
    </span>
  );
}

export function DashboardMetric({
  label,
  value,
  href,
  icon: Icon = ClipboardList,
}: {
  label: string;
  value: number;
  href: string;
  icon?: LucideIcon;
}) {
  return (
    <Link className="dashboard-metric" href={href}>
      <span className="dashboard-icon">
        <Icon size={19} aria-hidden="true" />
      </span>
      <span className="dashboard-metric-value">
        {value.toLocaleString('en')}
      </span>
      <span className="dashboard-metric-label">
        {label}
        <ArrowRight size={17} aria-hidden="true" />
      </span>
    </Link>
  );
}

export function DashboardPagination({
  path,
  filters,
  page,
  total,
}: {
  path: string;
  filters: URLSearchParams;
  page: number;
  total: number;
}) {
  if (page <= 1 && total <= 1) return null;
  const href = (destination: number) => {
    const query = new URLSearchParams(filters);
    query.set('page', String(destination));
    return queryHref(path, query);
  };
  return (
    <nav className="dashboard-pagination" aria-label="Pagination">
      {page > 1 && (
        <Link
          className="button secondary"
          href={href(Math.min(page - 1, Math.max(1, total)))}
        >
          Previous page
        </Link>
      )}
      <span>
        Page {page}
        {total >= page ? ` of ${total}` : ''}
      </span>
      {page < total && page < 10_000 && (
        <Link className="button secondary" href={href(page + 1)}>
          Next page
        </Link>
      )}
    </nav>
  );
}
