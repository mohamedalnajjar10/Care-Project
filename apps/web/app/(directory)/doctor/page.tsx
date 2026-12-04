import type { Metadata } from 'next';
import Link from 'next/link';
import {
  ArrowRight,
  Banknote,
  Bell,
  CalendarClock,
  CalendarDays,
  MessageSquare,
  Stethoscope,
  UserRound,
} from 'lucide-react';
import {
  AppointmentBadge,
  DashboardError,
  DashboardWorkspace,
  WorkspaceDenied,
} from '../../../components/dashboard-workspace';
import { DashboardCallLink } from '../../../components/dashboard-call-link';
import {
  appointmentTime,
  type ChatConversation,
  type Settlement,
} from '../../../lib/booking';
import type { Page } from '../../../lib/contracts';
import {
  displayCalendarDate,
  type DoctorAppointment,
  type DoctorOverview,
} from '../../../lib/dashboard';
import { workspaceAccess } from '../../../lib/dashboard-server';
import { bearer, upstream } from '../../../lib/server-api';

export const metadata: Metadata = { title: 'Doctor workspace' };

interface DoctorMeSnapshot {
  hospitalName?: string;
  consultationFee?: string | number;
  specialty?: { name?: string } | null;
}

const settlementStatusLabels: Record<Settlement['status'], string> = {
  DRAFT: 'Awaiting approval',
  APPROVED: 'Approved',
  PAID: 'Paid',
};

function appointmentLink(row: DoctorAppointment) {
  return '/doctor/appointments?period=all&appointmentId=' + row.id;
}

function formatPayout(settlement: Settlement): string {
  return new Intl.NumberFormat('en', {
    style: 'currency',
    currency: settlement.currency,
  }).format(Number(settlement.netPayoutAmount));
}

function formatSettlementMonth(settlement: Settlement): string {
  return new Intl.DateTimeFormat('en', {
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(settlement.periodYear, settlement.periodMonth - 1, 1)));
}

function conversationPreview(conversation: ChatConversation): string {
  if (!conversation.lastMessage) return 'Open conversation';
  if (conversation.lastMessage.type === 'ATTACHMENT') return 'Shared an attachment';
  const text = conversation.lastMessage.body?.trim();
  if (!text) return 'Open conversation';
  return text.length > 72 ? `${text.slice(0, 72)}…` : text;
}

export default async function DoctorOverviewPage() {
  const access = await workspaceAccess('DOCTOR', '/doctor');
  if ('status' in access)
    return <WorkspaceDenied role="doctor" status={access.status} />;
  const headers = bearer(access.token);

  const [
    overviewResponse,
    unreadResponse,
    settlementResponse,
    doctorProfileResponse,
    conversationsResponse,
  ] = await Promise.all([
    upstream('/doctor/overview', { headers }),
    upstream('/notifications/unread-count', { headers }),
    upstream('/doctor/settlements?limit=1', { headers }),
    upstream('/doctors/me', { headers }),
    upstream('/chat/conversations', { headers }),
  ]);

  const overview = overviewResponse.ok
    ? ((await overviewResponse.json()) as DoctorOverview)
    : undefined;
  const unread = unreadResponse.ok
    ? ((await unreadResponse.json()) as { unreadCount: number }).unreadCount
    : undefined;
  const settlement = settlementResponse.ok
    ? ((await settlementResponse.json()) as Page<Settlement>).data[0]
    : undefined;
  const doctorProfile = doctorProfileResponse.ok
    ? ((await doctorProfileResponse.json()) as DoctorMeSnapshot)
    : undefined;
  let conversations: ChatConversation[] = [];
  if (conversationsResponse.ok) {
    const payload = (await conversationsResponse.json()) as
      | ChatConversation[]
      | { data?: ChatConversation[] };
    conversations = Array.isArray(payload) ? payload : (payload.data ?? []);
  }

  const schedule = overview?.schedule;
  const next = schedule?.next;
  const headerParts = [
    doctorProfile?.hospitalName,
    doctorProfile?.specialty?.name,
    schedule ? displayCalendarDate(schedule.date) : undefined,
    schedule?.timeZone,
  ].filter(Boolean);

  return (
    <DashboardWorkspace
      role="doctor"
      current="/doctor"
      title={
        access.profile.fullName
          ? `Welcome, ${access.profile.fullName}`
          : 'Doctor workspace'
      }
      description={headerParts.length ? headerParts.join(' · ') : undefined}
      action={
        <div className="booking-actions">
          <Link href="/doctor/schedule" className="button primary">
            <CalendarClock size={17} aria-hidden="true" /> Manage availability
          </Link>
          <Link href="/profile" className="button secondary">
            <UserRound size={17} aria-hidden="true" /> Edit profile
          </Link>
        </div>
      }
    >
      {!overview ? (
        <DashboardError>Could not load your schedule.</DashboardError>
      ) : !schedule ? (
        <section className="dashboard-panel dashboard-state">
          <h2>Set up your professional profile</h2>
          <p>
            Add your specialty, clinic details, and consultation fee to publish
            availability and start receiving bookings.
          </p>
          <Link href="/profile" className="button primary">
            Set up profile
          </Link>
        </section>
      ) : (
        <>
          <section className="doctor-kpi-grid" aria-label="Clinic summary">
            <Link
              className="dashboard-metric"
              href="/doctor/appointments?period=today"
            >
              <span className="dashboard-icon">
                <CalendarDays size={19} aria-hidden="true" />
              </span>
              <span className="dashboard-metric-value">
                {schedule.totalToday.toLocaleString('en')}
              </span>
              <span className="dashboard-metric-label">
                Today’s visits
                <ArrowRight size={16} aria-hidden="true" />
              </span>
            </Link>

            <Link className="dashboard-metric" href="/messages">
              <span className="dashboard-icon">
                <MessageSquare size={19} aria-hidden="true" />
              </span>
              <span className="dashboard-metric-value">
                {conversations.length.toLocaleString('en')}
              </span>
              <span className="dashboard-metric-label">
                Patient chats
                <ArrowRight size={16} aria-hidden="true" />
              </span>
            </Link>

            <Link className="dashboard-metric" href="/notifications">
              <span className="dashboard-icon">
                <Bell size={19} aria-hidden="true" />
              </span>
              <span className="dashboard-metric-value">
                {unread === undefined ? '—' : unread.toLocaleString('en')}
              </span>
              <span className="dashboard-metric-label">
                Unread alerts
                <ArrowRight size={16} aria-hidden="true" />
              </span>
            </Link>

            <Link className="dashboard-metric" href="/doctor/settlements">
              <span className="dashboard-icon">
                <Banknote size={19} aria-hidden="true" />
              </span>
              <span className="dashboard-metric-value doctor-kpi-money">
                {settlement && !settlement.legacyMixedCurrency
                  ? formatPayout(settlement)
                  : '0.00 EGP'}
              </span>
              <span className="dashboard-metric-label">
                {settlement
                  ? `${formatSettlementMonth(settlement)} · ${settlementStatusLabels[settlement.status]}`
                  : 'Monthly settlements'}
                <ArrowRight size={16} aria-hidden="true" />
              </span>
            </Link>
          </section>

          <section className="dashboard-next" aria-labelledby="doctor-next">
            <div className="dashboard-next-top">
              <Stethoscope size={20} aria-hidden="true" />
              <h2 id="doctor-next">Next appointment</h2>
            </div>
            {next ? (
              <>
                <div className="dashboard-next-details">
                  <div>
                    <h3>{next.patientName}</h3>
                    <time dateTime={next.appointmentDate}>
                      {appointmentTime(
                        next.appointmentDate,
                        schedule.timeZone,
                        true,
                      )}
                    </time>
                  </div>
                  <div className="badge-row">
                    <AppointmentBadge status={next.status} />
                    <span
                      className="payment-badge"
                      data-payment-status={next.paid ? 'COMPLETED' : 'PENDING'}
                    >
                      {next.paid ? 'Paid' : 'Awaiting payment'}
                    </span>
                  </div>
                </div>
                <div className="booking-actions">
                  <Link
                    className="button primary"
                    href={appointmentLink(next)}
                  >
                    Open appointment <ArrowRight size={17} aria-hidden="true" />
                  </Link>
                  <DashboardCallLink appointment={next} asOf={schedule.asOf} />
                  <Link className="button quiet" href="/messages">
                    <MessageSquare size={16} aria-hidden="true" /> Messages
                  </Link>
                </div>
              </>
            ) : (
              <div className="dashboard-next-details">
                <div>
                  <p>No upcoming confirmed appointments right now.</p>
                </div>
                <div className="booking-actions">
                  <Link
                    href="/doctor/appointments?period=upcoming"
                    className="button secondary"
                  >
                    See upcoming appointments
                  </Link>
                  <Link href="/doctor/schedule" className="button primary">
                    Publish slots
                  </Link>
                </div>
              </div>
            )}
          </section>

          <div className="doctor-home-grid">
            <section
              className="dashboard-panel"
              aria-labelledby="doctor-today"
            >
              <div className="dashboard-panel-heading">
                <h2 id="doctor-today">Today’s schedule</h2>
                <Link href="/doctor/appointments?period=today">
                  View all ({schedule.totalToday})
                </Link>
              </div>
              {schedule.today.length ? (
                <ul className="dashboard-rows">
                  {schedule.today.map((row) => (
                    <li key={row.id} className="dashboard-appointment-row">
                      <div>
                        <Link href={appointmentLink(row)}>
                          <strong>{row.patientName}</strong>
                        </Link>
                        <time dateTime={row.appointmentDate}>
                          {appointmentTime(
                            row.appointmentDate,
                            schedule.timeZone,
                            true,
                          )}
                        </time>
                      </div>
                      <div className="badge-row">
                        <AppointmentBadge status={row.status} />
                        <span
                          className="payment-badge"
                          data-payment-status={
                            row.paid ? 'COMPLETED' : 'PENDING'
                          }
                        >
                          {row.paid ? 'Paid' : 'Unpaid'}
                        </span>
                      </div>
                      <DashboardCallLink
                        appointment={row}
                        asOf={schedule.asOf}
                      />
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="dashboard-state">
                  <p>No appointments are scheduled for today.</p>
                  <Link href="/doctor/schedule" className="button secondary">
                    Publish availability slots
                  </Link>
                </div>
              )}
            </section>

            <div className="doctor-side-stack">
              <section
                className="dashboard-panel"
                aria-labelledby="doctor-messages"
              >
                <div className="dashboard-panel-heading">
                  <h2 id="doctor-messages">Recent patient messages</h2>
                  <Link href="/messages">Open inbox</Link>
                </div>
                {conversations.length ? (
                  <ul className="doctor-message-list">
                    {conversations.slice(0, 4).map((conversation) => (
                      <li key={conversation.id}>
                        <Link
                          href="/messages"
                          className="doctor-message-item"
                        >
                          <strong>{conversation.patient.fullName}</strong>
                          <span>{conversationPreview(conversation)}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted-note">
                    Patient conversations appear here once an appointment is
                    confirmed.
                  </p>
                )}
              </section>

              <section
                className="dashboard-panel"
                aria-labelledby="doctor-quick-actions"
              >
                <div className="dashboard-panel-heading">
                  <h2 id="doctor-quick-actions">Quick clinic actions</h2>
                </div>
                <ul className="doctor-quick-links">
                  <li>
                    <Link href="/doctor/appointments?period=upcoming">
                      <span>Review upcoming appointments</span>
                      <ArrowRight size={16} aria-hidden="true" />
                    </Link>
                  </li>
                  <li>
                    <Link href="/doctor/schedule">
                      <span>Publish or withdraw slots</span>
                      <ArrowRight size={16} aria-hidden="true" />
                    </Link>
                  </li>
                  <li>
                    <Link href="/doctor/settlements">
                      <span>Review monthly settlements</span>
                      <ArrowRight size={16} aria-hidden="true" />
                    </Link>
                  </li>
                  <li>
                    <Link href="/profile">
                      <span>Update clinic fee &amp; bio</span>
                      <ArrowRight size={16} aria-hidden="true" />
                    </Link>
                  </li>
                </ul>
              </section>
            </div>
          </div>
        </>
      )}
    </DashboardWorkspace>
  );
}
