import type { Metadata } from 'next';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowRight,
  Banknote,
  CalendarDays,
  CircleDollarSign,
  Landmark,
  RotateCcw,
  ShieldCheck,
  Stethoscope,
  TrendingUp,
  Users,
} from 'lucide-react';
import {
  AppointmentBadge,
  DashboardError,
  DashboardWorkspace,
  WorkspaceDenied,
} from '../../../components/dashboard-workspace';
import { appointmentTime } from '../../../lib/booking';
import type { Page } from '../../../lib/contracts';
import {
  displayCalendarDate,
  type AdminAppointmentPage,
  type AdminOverview,
} from '../../../lib/dashboard';
import { workspaceAccess } from '../../../lib/dashboard-server';
import type { AdminSettlement } from '../../../lib/operations';
import { bearer, upstream } from '../../../lib/server-api';

export const metadata: Metadata = { title: 'Administration overview' };

const settlementStatusLabels: Record<AdminSettlement['status'], string> = {
  DRAFT: 'Draft',
  APPROVED: 'Ready to pay',
  PAID: 'Paid',
};

function toMinorUnits(amount: string): number {
  const parsed = Number(amount);
  return Number.isFinite(parsed) ? Math.round(parsed * 100) : 0;
}

function formatMoney(amount: string | number, currency = 'EGP'): string {
  const numeric = typeof amount === 'number' ? amount : Number(amount);
  return new Intl.NumberFormat('en', {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(numeric) ? numeric : 0);
}

function formatPeriodLabel(year: number, month: number): string {
  return new Intl.DateTimeFormat('en', {
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(year, month - 1, 1)));
}

export default async function AdminOverviewPage() {
  const access = await workspaceAccess('ADMIN', '/admin');
  if ('status' in access)
    return <WorkspaceDenied role="admin" status={access.status} />;

  const headers = bearer(access.token);
  const [
    overviewResponse,
    settlementsResponse,
    todayResponse,
    unreadResponse,
  ] = await Promise.all([
    upstream('/admin/overview', { headers }),
    upstream('/admin/settlements?limit=5', { headers }),
    upstream('/admin/appointments?period=today&limit=4', { headers }),
    upstream('/notifications/unread-count', { headers }),
  ]);

  const overview = overviewResponse.ok
    ? ((await overviewResponse.json()) as AdminOverview)
    : null;
  const recentSettlements = settlementsResponse.ok
    ? ((await settlementsResponse.json()) as Page<AdminSettlement>).data
    : null;
  const todayAppointments = todayResponse.ok
    ? ((await todayResponse.json()) as AdminAppointmentPage)
    : null;
  const unreadCount = unreadResponse.ok
    ? ((await unreadResponse.json()) as { unreadCount: number }).unreadCount
    : undefined;

  const financials = overview?.financials;
  const currency = financials?.currency ?? 'EGP';
  const currentPeriodLabel = financials
    ? formatPeriodLabel(
        financials.currentPeriod.year,
        financials.currentPeriod.month,
      )
    : 'This month';

  const pendingPayoutMinor = financials
    ? toMinorUnits(financials.draftPayoutAmount) +
      toMinorUnits(financials.approvedPayoutAmount)
    : 0;
  const pendingPayoutCount = financials
    ? financials.draftPayoutCount + financials.approvedPayoutCount
    : (overview?.draftSettlements ?? 0) + (overview?.approvedSettlements ?? 0);

  const financialAlerts: string[] = [];
  if (financials) {
    if (financials.failedRefundPayments > 0) {
      financialAlerts.push(
        `${financials.failedRefundPayments.toLocaleString('en')} failed refund${financials.failedRefundPayments === 1 ? '' : 's'} require manual review`,
      );
    }
    if (financials.pendingRefundPayments > 0) {
      financialAlerts.push(
        `${financials.pendingRefundPayments.toLocaleString('en')} refund${financials.pendingRefundPayments === 1 ? '' : 's'} pending gateway settlement`,
      );
    }
    if (financials.processingPayments > 0) {
      financialAlerts.push(
        `${financials.processingPayments.toLocaleString('en')} payment${financials.processingPayments === 1 ? '' : 's'} currently processing`,
      );
    }
    if (financials.legacyMixedSettlements > 0) {
      financialAlerts.push(
        `${financials.legacyMixedSettlements.toLocaleString('en')} legacy mixed-currency settlement${financials.legacyMixedSettlements === 1 ? '' : 's'}`,
      );
    }
  }

  return (
    <DashboardWorkspace
      role="admin"
      current="/admin"
      title="Administration overview"
      description={
        overview
          ? `Financial & operations summary · ${displayCalendarDate(overview.date)} · Cairo time`
          : undefined
      }
      action={
        <div className="booking-actions">
          <Link href="/admin/settlements" className="button primary">
            <Banknote size={17} aria-hidden="true" /> Manage settlements
          </Link>
          <Link href="/admin/appointments" className="button secondary">
            Appointments <ArrowRight size={17} aria-hidden="true" />
          </Link>
        </div>
      }
    >
      {overview ? (
        <>
          {financialAlerts.length > 0 && (
            <section
              className="admin-alert-banner"
              aria-label="Financial attention required"
            >
              <div className="admin-alert-copy">
                <AlertTriangle size={19} aria-hidden="true" />
                <div>
                  <strong>Payment &amp; refund attention required</strong>
                  <p>{financialAlerts.join(' · ')}</p>
                </div>
              </div>
              <Link href="/admin/settlements" className="button secondary">
                Review finances
              </Link>
            </section>
          )}

          <section
            className="doctor-kpi-grid"
            aria-label="Financial highlights"
          >
            <Link className="dashboard-metric" href="/admin/settlements">
              <span className="dashboard-icon">
                <CircleDollarSign size={19} aria-hidden="true" />
              </span>
              <span className="dashboard-metric-value doctor-kpi-money">
                {formatMoney(
                  financials?.grossCollectedAmount ?? '0.00',
                  currency,
                )}
              </span>
              <span className="admin-kpi-sub">
                {currentPeriodLabel}:{' '}
                {formatMoney(financials?.monthGrossAmount ?? '0.00', currency)}
                {financials
                  ? ` · ${financials.completedPayments.toLocaleString('en')} paid`
                  : ''}
              </span>
              <span className="dashboard-metric-label">
                Gross collected
                <ArrowRight size={16} aria-hidden="true" />
              </span>
            </Link>

            <Link className="dashboard-metric" href="/admin/settlements">
              <span className="dashboard-icon">
                <TrendingUp size={19} aria-hidden="true" />
              </span>
              <span className="dashboard-metric-value doctor-kpi-money">
                {formatMoney(financials?.platformFeeAmount ?? '0.00', currency)}
              </span>
              <span className="admin-kpi-sub">
                {currentPeriodLabel}:{' '}
                {formatMoney(
                  financials?.monthPlatformFeeAmount ?? '0.00',
                  currency,
                )}{' '}
                · 3% fee
              </span>
              <span className="dashboard-metric-label">
                Platform revenue
                <ArrowRight size={16} aria-hidden="true" />
              </span>
            </Link>

            <Link
              className="dashboard-metric"
              href="/admin/settlements?status=APPROVED"
            >
              <span className="dashboard-icon">
                <Landmark size={19} aria-hidden="true" />
              </span>
              <span className="dashboard-metric-value doctor-kpi-money">
                {formatMoney(pendingPayoutMinor / 100, currency)}
              </span>
              <span className="admin-kpi-sub">
                {pendingPayoutCount.toLocaleString('en')} open{' '}
                {pendingPayoutCount === 1 ? 'settlement' : 'settlements'} ·{' '}
                {(financials?.approvedPayoutCount ?? overview.approvedSettlements).toLocaleString('en')}{' '}
                ready to pay
              </span>
              <span className="dashboard-metric-label">
                Pending doctor payouts
                <ArrowRight size={16} aria-hidden="true" />
              </span>
            </Link>

            <Link className="dashboard-metric" href="/admin/settlements">
              <span className="dashboard-icon">
                <RotateCcw size={19} aria-hidden="true" />
              </span>
              <span className="dashboard-metric-value doctor-kpi-money">
                {formatMoney(financials?.refundedAmount ?? '0.00', currency)}
              </span>
              <span className="admin-kpi-sub">
                {currentPeriodLabel}:{' '}
                {formatMoney(
                  financials?.monthRefundedAmount ?? '0.00',
                  currency,
                )}
              </span>
              <span className="dashboard-metric-label">
                Total refunded
                <ArrowRight size={16} aria-hidden="true" />
              </span>
            </Link>
          </section>

          <div className="doctor-home-grid">
            <div className="doctor-side-stack">
              <section
                className="dashboard-panel"
                aria-labelledby="admin-payout-pipeline"
              >
                <div className="dashboard-panel-heading">
                  <h2 id="admin-payout-pipeline">Doctor payout pipeline</h2>
                  <Link href="/admin/settlements">Close month &amp; pay</Link>
                </div>
                <div className="admin-pipeline-grid">
                  <Link
                    href="/admin/settlements?status=DRAFT"
                    className="admin-pipeline-card"
                  >
                    <span className="admin-pipeline-stage">
                      Awaiting approval (Draft)
                    </span>
                    <strong className="admin-pipeline-amount">
                      {formatMoney(
                        financials?.draftPayoutAmount ?? '0.00',
                        currency,
                      )}
                    </strong>
                    <span className="admin-pipeline-meta">
                      {(
                        financials?.draftPayoutCount ??
                        overview.draftSettlements
                      ).toLocaleString('en')}{' '}
                      settlements
                    </span>
                  </Link>

                  <Link
                    href="/admin/settlements?status=APPROVED"
                    className="admin-pipeline-card"
                    data-highlight="true"
                  >
                    <span className="admin-pipeline-stage">
                      Ready for transfer (Approved)
                    </span>
                    <strong className="admin-pipeline-amount">
                      {formatMoney(
                        financials?.approvedPayoutAmount ?? '0.00',
                        currency,
                      )}
                    </strong>
                    <span className="admin-pipeline-meta">
                      {(
                        financials?.approvedPayoutCount ??
                        overview.approvedSettlements
                      ).toLocaleString('en')}{' '}
                      settlements
                    </span>
                  </Link>

                  <Link
                    href="/admin/settlements?status=PAID"
                    className="admin-pipeline-card"
                  >
                    <span className="admin-pipeline-stage">
                      Completed transfers (Paid)
                    </span>
                    <strong className="admin-pipeline-amount">
                      {formatMoney(
                        financials?.paidPayoutAmount ?? '0.00',
                        currency,
                      )}
                    </strong>
                    <span className="admin-pipeline-meta">
                      {(financials?.paidPayoutCount ?? 0).toLocaleString('en')}{' '}
                      settlements
                    </span>
                  </Link>
                </div>

                <div className="admin-ledger-summary">
                  <div>
                    <span>Retained after refunds</span>
                    <strong>
                      {formatMoney(
                        financials?.retainedAmount ?? '0.00',
                        currency,
                      )}
                    </strong>
                  </div>
                  <div>
                    <span>Total doctor net payouts</span>
                    <strong>
                      {formatMoney(
                        financials?.doctorNetPayoutsAmount ?? '0.00',
                        currency,
                      )}
                    </strong>
                  </div>
                  <div>
                    <span>{currentPeriodLabel} doctor net</span>
                    <strong>
                      {formatMoney(
                        financials?.monthNetPayoutAmount ?? '0.00',
                        currency,
                      )}
                    </strong>
                  </div>
                </div>
              </section>

              <section
                className="dashboard-panel"
                aria-labelledby="admin-recent-settlements"
              >
                <div className="dashboard-panel-heading">
                  <h2 id="admin-recent-settlements">Recent doctor settlements</h2>
                  <Link href="/admin/settlements">View all</Link>
                </div>
                {!recentSettlements ? (
                  <p className="muted-note dashboard-state">
                    Could not load recent settlements.
                  </p>
                ) : !recentSettlements.length ? (
                  <div className="dashboard-state">
                    <p>
                      No doctor settlements have been generated yet. Completed
                      appointment payments automatically populate monthly
                      settlements here.
                    </p>
                  </div>
                ) : (
                  <table className="dashboard-table">
                    <thead>
                      <tr>
                        <th>Doctor</th>
                        <th>Period</th>
                        <th>Gross</th>
                        <th>Fee (3%)</th>
                        <th>Net payout</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {recentSettlements.map((row) => (
                        <tr key={row.id}>
                          <td>
                            <span className="dashboard-mobile-field">
                              Doctor
                            </span>
                            <strong>{row.doctorProfile.user.fullName}</strong>
                          </td>
                          <td>
                            <span className="dashboard-mobile-field">
                              Period
                            </span>
                            {formatPeriodLabel(row.periodYear, row.periodMonth)}
                          </td>
                          <td className="admin-money-cell">
                            <span className="dashboard-mobile-field">Gross</span>
                            {formatMoney(row.grossAmount, row.currency)}
                          </td>
                          <td className="admin-money-cell">
                            <span className="dashboard-mobile-field">
                              Fee (3%)
                            </span>
                            {formatMoney(row.platformFeeAmount, row.currency)}
                          </td>
                          <td className="admin-money-cell">
                            <span className="dashboard-mobile-field">
                              Net payout
                            </span>
                            <strong>
                              {formatMoney(row.netPayoutAmount, row.currency)}
                            </strong>
                          </td>
                          <td>
                            <span className="dashboard-mobile-field">
                              Status
                            </span>
                            <span
                              className="admin-settlement-badge"
                              data-status={row.status}
                            >
                              {settlementStatusLabels[row.status]}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>
            </div>

            <div className="doctor-side-stack">
              <section
                className="dashboard-panel"
                aria-labelledby="admin-operations-pulse"
              >
                <div className="dashboard-panel-heading">
                  <h2 id="admin-operations-pulse">Operations pulse</h2>
                </div>
                <ul className="dashboard-rows">
                  <li>
                    <Link href="/admin/appointments?period=today">
                      <span className="admin-row-label">
                        <CalendarDays size={17} aria-hidden="true" />
                        <strong>Appointments today</strong>
                      </span>
                      <span>
                        {overview.appointmentsToday.toLocaleString('en')}{' '}
                        <ArrowRight size={16} aria-hidden="true" />
                      </span>
                    </Link>
                  </li>
                  <li>
                    <Link href="/admin/users?role=DOCTOR&activity=active">
                      <span className="admin-row-label">
                        <Stethoscope size={17} aria-hidden="true" />
                        <strong>Active doctors</strong>
                      </span>
                      <span>
                        {overview.activeDoctors.toLocaleString('en')}{' '}
                        <ArrowRight size={16} aria-hidden="true" />
                      </span>
                    </Link>
                  </li>
                  <li>
                    <Link href="/admin/users?role=PATIENT&activity=active">
                      <span className="admin-row-label">
                        <Users size={17} aria-hidden="true" />
                        <strong>Active patients</strong>
                      </span>
                      <span>
                        {overview.activePatients.toLocaleString('en')}{' '}
                        <ArrowRight size={16} aria-hidden="true" />
                      </span>
                    </Link>
                  </li>
                  <li>
                    <Link href="/admin/users?role=ADMIN&activity=active">
                      <span className="admin-row-label">
                        <ShieldCheck size={17} aria-hidden="true" />
                        <strong>Active administrators</strong>
                      </span>
                      <span>
                        {overview.activeAdmins.toLocaleString('en')}{' '}
                        <ArrowRight size={16} aria-hidden="true" />
                      </span>
                    </Link>
                  </li>
                </ul>
              </section>

              <section
                className="dashboard-panel"
                aria-labelledby="admin-today-appointments"
              >
                <div className="dashboard-panel-heading">
                  <h2 id="admin-today-appointments">Today’s appointments</h2>
                  <Link href="/admin/appointments?period=today">View all</Link>
                </div>
                {!todayAppointments ? (
                  <p className="muted-note dashboard-state">
                    Could not load today’s appointments preview.
                  </p>
                ) : !todayAppointments.data.length ? (
                  <div className="dashboard-state">
                    <p>No appointments scheduled across Cure today.</p>
                  </div>
                ) : (
                  <ul className="dashboard-rows">
                    {todayAppointments.data.map((row) => (
                      <li key={row.id} className="dashboard-appointment-row">
                        <div>
                          <strong>{row.doctorName}</strong>
                          <time dateTime={row.appointmentDate}>
                            {appointmentTime(
                              row.appointmentDate,
                              todayAppointments.timeZone,
                              true,
                            )}
                          </time>
                        </div>
                        <AppointmentBadge status={row.status} />
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section
                className="dashboard-panel"
                aria-labelledby="admin-quick-actions"
              >
                <div className="dashboard-panel-heading">
                  <h2 id="admin-quick-actions">Quick administration</h2>
                </div>
                <ul className="doctor-quick-links">
                  <li>
                    <Link href="/admin/settlements">
                      <span>Close month &amp; record payouts</span>
                      <ArrowRight size={16} aria-hidden="true" />
                    </Link>
                  </li>
                  <li>
                    <Link href="/admin/users">
                      <span>Manage users &amp; account status</span>
                      <ArrowRight size={16} aria-hidden="true" />
                    </Link>
                  </li>
                  <li>
                    <Link href="/admin/specialties">
                      <span>Manage specialties &amp; search index</span>
                      <ArrowRight size={16} aria-hidden="true" />
                    </Link>
                  </li>
                  <li>
                    <Link href="/notifications">
                      <span>
                        Notifications
                        {unreadCount !== undefined
                          ? ` (${unreadCount.toLocaleString('en')} unread)`
                          : ''}
                      </span>
                      <ArrowRight size={16} aria-hidden="true" />
                    </Link>
                  </li>
                </ul>
              </section>
            </div>
          </div>
        </>
      ) : (
        <DashboardError>
          Could not load the administration overview.
        </DashboardError>
      )}
    </DashboardWorkspace>
  );
}
