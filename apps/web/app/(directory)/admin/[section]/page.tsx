import { DashboardWorkspace } from '../../../../components/dashboard-workspace';
import { searchText } from '../../../../lib/dashboard';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import {
  CloseSettlementMonth,
  ManageUserStatus,
  RecordSettlementPayout,
  ReindexDirectory,
  RetryOperations,
  SpecialtyEditor,
} from '../../../../components/operation-forms';
import type { Page, Specialty } from '../../../../lib/contracts';
import {
  calendarMonths,
  settlementStates,
  type AdminSettlement,
  type ManagedUsersPage,
} from '../../../../lib/operations';
import { operationsSession } from '../../../../lib/operations-server';
import { bearer, upstream } from '../../../../lib/server-api';

const sections = [
  { key: 'settlements', label: 'Settlements' },
  { key: 'users', label: 'Users' },
  { key: 'specialties', label: 'Specialties' },
] as const;

type SearchParams = Record<string, string | string[] | undefined>;

function boundedNumber(value: SearchParams[string], min: number, max: number) {
  const number =
    typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
  return Number.isInteger(number) && number >= min && number <= max
    ? number
    : undefined;
}

function Pagination({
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
  function url(destination: number) {
    const query = new URLSearchParams(filters);
    query.set('page', String(destination));
    return `${path}?${query}`;
  }
  if (page <= 1 && total <= 1) return null;
  return (
    <nav
      className="booking-actions operations-pagination"
      aria-label="Pagination"
    >
      {page > 1 && (
        <Link className="button secondary" href={url(page - 1)}>
          Previous page
        </Link>
      )}
      <span>
        Page {page}
        {total >= page ? ` of ${total}` : ''}
      </span>
      {page < total && page < 10_000 && (
        <Link className="button secondary" href={url(page + 1)}>
          Next page
        </Link>
      )}
    </nav>
  );
}

function LoadFailure({ section }: { section: string }) {
  return (
    <div className="state-panel">
      <p role="alert">Could not load {section}.</p>
      <RetryOperations />
    </div>
  );
}

export async function generateMetadata({
  params,
}: PageProps<'/admin/[section]'>) {
  const { section } = await params;
  return {
    title:
      sections.find((entry) => entry.key === section)?.label ??
      'Administration',
  };
}

export default async function OperationsPage({
  params,
  searchParams,
}: PageProps<'/admin/[section]'>) {
  const { section: requested } = await params;
  const section = sections.find((entry) => entry.key === requested);
  if (!section) notFound();
  const path = `/admin/${section.key}`;
  const query = await searchParams;
  const page = boundedNumber(query.page, 1, 10_000) ?? 1;
  const year = boundedNumber(query.year, 2024, 2100);
  const month = boundedNumber(query.month, 1, 12);
  const status = settlementStates.find((value) => value === query.status);
  const filters = new URLSearchParams();
  if (section.key === 'settlements') {
    if (year) filters.set('year', String(year));
    if (month) filters.set('month', String(month));
    if (status) filters.set('status', status);
  }
  if (section.key === 'users') {
    const role = ['PATIENT', 'DOCTOR', 'ADMIN'].find((value) => value === query.role);
    const activity = ['active', 'inactive'].find((value) => value === query.activity);
    const search = searchText(query.search);
    if (role) filters.set('role', role);
    if (activity) filters.set('activity', activity);
    if (search) filters.set('search', search);
  }
  const apiQuery = new URLSearchParams(filters);
  apiQuery.set('page', String(page));
  apiQuery.set('limit', '10');
  const access = await operationsSession(true);
  if (access.response) {
    if (access.response.status === 401) {
      redirect(
        `/sign-in?next=${encodeURIComponent(path + (apiQuery.size ? `?${apiQuery}` : ''))}`,
      );
    }
    return (
      <main id="main" className="shell directory operations">
        <h1>Administration</h1>
        {access.response.status === 403 ? (
          <div className="state-panel">
            <p role="alert">Administrator access is required.</p>
            <Link href="/doctors">Find doctors</Link>
          </div>
        ) : (
          <LoadFailure section="administration" />
        )}
      </main>
    );
  }
  const endpoints = {
    settlements: '/admin/settlements',
    users: '/user',
    specialties: '/specialties',
  };
  const response = await upstream(`${endpoints[section.key]}?${apiQuery}`, {
    headers: bearer(access.token),
  });
  let content;
  if (!response.ok) {
    content = <LoadFailure section={section.key} />;
  } else if (section.key === 'settlements') {
    const settlements = (await response.json()) as Page<AdminSettlement>;
    const current = new Intl.DateTimeFormat('en', {
      timeZone: 'Africa/Cairo',
      year: 'numeric',
      month: 'numeric',
    }).formatToParts(new Date());
    const currentYear = Number(
      current.find(({ type }) => type === 'year')?.value,
    );
    const currentMonth = Number(
      current.find(({ type }) => type === 'month')?.value,
    );
    const closingYear =
      year && month ? year : currentMonth === 1 ? currentYear - 1 : currentYear;
    const closingMonth =
      year && month ? month : currentMonth === 1 ? 12 : currentMonth - 1;
    content = (
      <>
        <section className="profile-panel" aria-labelledby="settlement-filters">
          <h2 id="settlement-filters">Filter settlements</h2>
          <form className="booking-form" action={path}>
            <div className="operations-fields">
              <label className="field">
                Year
                <input
                  name="year"
                  type="number"
                  min={2024}
                  max={2100}
                  defaultValue={year ?? ''}
                  placeholder="All years"
                />
              </label>
              <div className="field">
                <label htmlFor="settlement-month">Month</label>
                <select id="settlement-month" name="month" defaultValue={month ?? ''}>
                  <option value="">All months</option>
                  {calendarMonths.map((name, index) => (
                    <option key={name} value={index + 1}>
                      {name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="settlement-status">Status</label>
                <select id="settlement-status" name="status" defaultValue={status ?? ''}>
                  <option value="">All statuses</option>
                  {settlementStates.map((value) => (
                    <option key={value}>{value}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="booking-actions">
              <button className="button secondary">Apply filters</button>
              <Link href={path}>Clear filters</Link>
            </div>
          </form>
        </section>
        <section className="profile-panel" aria-labelledby="settlement-close">
          <h2 id="settlement-close">Approve a settlement month</h2>
          <CloseSettlementMonth
            key={`${closingYear}-${closingMonth}`}
            year={closingYear}
            month={closingMonth}
          />
        </section>
        {settlements.data.length === 0 && (
          <div className="state-panel">
            <p>No settlements match these filters.</p>
          </div>
        )}
        {settlements.data.map((row) => (
          <article key={row.id} className="profile-panel">
            <h2>{row.doctorProfile.user.fullName}</h2>
            <p className="badge-row">
              <span>
                {calendarMonths[row.periodMonth - 1]} {row.periodYear}
              </span>
              <span className="status-badge">{row.status}</span>
            </p>
            {row.legacyMixedCurrency && (
              <p className="field-error">Historical mixed-currency balance. Reconcile the ledger before recording a payout.</p>
            )}
            <dl className="billing-grid">
              <div>
                <dt>Gross</dt>
                <dd>
                  {row.grossAmount} {row.currency}
                </dd>
              </div>
              <div>
                <dt>Refunded</dt>
                <dd>
                  {row.refundedAmount} {row.currency}
                </dd>
              </div>
              <div>
                <dt>Platform fee</dt>
                <dd>
                  {row.platformFeeAmount} {row.currency}
                </dd>
              </div>
              <div>
                <dt>Net payout</dt>
                <dd>
                  <strong>
                    {row.netPayoutAmount} {row.currency}
                  </strong>
                </dd>
              </div>
            </dl>
            {row.payoutReference && (
              <p className="operations-reference">
                Payout reference: <strong>{row.payoutReference}</strong>
              </p>
            )}
            {row.status === 'APPROVED' && !row.legacyMixedCurrency && (
              <RecordSettlementPayout id={row.id} />
            )}
          </article>
        ))}
        <Pagination
          path={path}
          filters={filters}
          page={page}
          total={settlements.meta.totalPages}
        />
      </>
    );
  } else if (section.key === 'users') {
    const users = (await response.json()) as ManagedUsersPage;
    content = (
      <>
        <form action={path} method="get" className="dashboard-filters" aria-label="Filter users" key={filters.toString()}>
          <label><span>Search users</span><input name="search" maxLength={100} defaultValue={filters.get('search') ?? ''} placeholder="Name, email, or mobile" /></label>
          <label><span id="admin-user-role-label">Role</span>
            <select aria-labelledby="admin-user-role-label" name="role" defaultValue={filters.get('role') ?? ''}>
              <option value="">All roles</option><option value="PATIENT">Patient</option><option value="DOCTOR">Doctor</option><option value="ADMIN">Administrator</option>
            </select>
          </label>
          <label><span id="admin-user-status-label">Account status</span>
            <select aria-labelledby="admin-user-status-label" name="activity" defaultValue={filters.get('activity') ?? ''}>
              <option value="">All statuses</option><option value="active">Active</option><option value="inactive">Inactive</option>
            </select>
          </label>
          <div className="dashboard-filter-actions">
            <button type="submit" className="button primary">Apply filters</button>
            <Link href={path} className="button quiet">Reset</Link>
          </div>
        </form>
        {users.data.length === 0 && (
          <div className="state-panel">
            <p>No accounts on this page match your filters.</p>
          </div>
        )}
        {users.data.map((user) => (
          <article key={user.id} className="profile-panel operations-row">
            <div>
              <h2>{user.fullName}</h2>
              <p className="badge-row">
                <span>{user.role}</span>
                <span className="status-badge">
                  {user.isActive ? 'Active' : 'Inactive'}
                </span>
              </p>
            </div>
            <ManageUserStatus user={{ id: user.id, fullName: user.fullName, role: user.role, isActive: user.isActive }} currentUserId={access.profile.id} />
          </article>
        ))}
        <Pagination
          path={path}
          filters={filters}
          page={page}
          total={users.totalPages}
        />
      </>
    );
  } else {
    const specialties = (await response.json()) as Page<Specialty>;
    content = (
      <>
        <section className="profile-panel" aria-labelledby="add-specialty">
          <h2 id="add-specialty">Add a specialty</h2>
          <SpecialtyEditor />
        </section>
        <section className="profile-panel" aria-labelledby="directory-index">
          <h2 id="directory-index">Directory search</h2>
          <ReindexDirectory />
        </section>
        {specialties.data.length === 0 && (
          <div className="state-panel">
            <p>No specialties on this page.</p>
          </div>
        )}
        {specialties.data.map((specialty) => (
          <article key={specialty.id} className="profile-panel">
            <h2>{specialty.name}</h2>
            <SpecialtyEditor specialty={specialty} />
          </article>
        ))}
        <Pagination
          path={path}
          filters={filters}
          page={page}
          total={specialties.meta.totalPages}
        />
      </>
    );
  }
  return (
    <DashboardWorkspace role="admin" current={path} title={section.label}>
      <div className="operations">{content}</div>
    </DashboardWorkspace>
  );
}
