'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  appointmentTime,
  bookingRequest,
  CAIRO_TIMEZONE,
  canAccessCallWindow,
  canPatientReschedule,
  isAppointmentPaid,
  type Appointment,
  type AppointmentPage,
  type AppointmentPayment,
  type AppointmentTab,
  type PaymobReturnContext,
  type PaymobVerifyResult,
} from '../lib/booking';
import {
  errorMessage,
  protectedRequest,
  RequestError,
} from '../lib/client-api';
import {
  appointmentApiQuery,
  appointmentStatusLabels,
  queryHref,
} from '../lib/dashboard';
import { BookingSlots } from './booking-slots';
import { PaymobCheckoutControl } from './paymob-checkout-control';

interface PatientReviewRecord {
  id: string;
  doctorProfileId?: string;
  doctorProfile?: { id: string };
  rating: number;
  comment: string | null;
}

interface StatusBanner {
  tone: 'info' | 'success' | 'warning' | 'error';
  text: string;
  allowRecheck?: boolean;
  linkHref?: string;
  linkLabel?: string;
}

const patientTabs: ReadonlyArray<{ id: AppointmentTab; label: string }> = [
  { id: 'active', label: 'Upcoming & active' },
  { id: 'completed', label: 'Completed' },
  { id: 'history', label: 'Cancelled & expired' },
];

function formatMoney(amount: string): string {
  const num = Number(amount);
  return Number.isFinite(num) ? num.toFixed(2) : amount;
}

function paymentStatusLabel(payment: AppointmentPayment): string {
  switch (payment.status) {
    case 'COMPLETED':
      return `Paid (${formatMoney(payment.amount)} ${payment.currency})`;
    case 'REFUND_PENDING':
      return `Refund pending (${formatMoney(payment.refundAmount ?? payment.amount)} ${payment.currency})`;
    case 'REFUNDED':
      return `Refunded ${formatMoney(payment.refundAmount ?? payment.amount)} ${payment.currency}`;
    case 'REFUND_FAILED':
      return 'Refund failed — contact support';
    case 'PROCESSING':
      return `Checkout started (${formatMoney(payment.amount)} ${payment.currency})`;
    case 'PENDING':
      return `Awaiting payment (${formatMoney(payment.amount)} ${payment.currency})`;
    case 'CANCELLED':
      return 'Payment cancelled';
    case 'FAILED':
      return 'Payment failed';
  }
}

function cleanReturnQuery(tab: AppointmentTab, page: number) {
  if (typeof window === 'undefined') return;
  const clean = new URLSearchParams();
  if (tab !== 'active') clean.set('tab', tab);
  if (page > 1) clean.set('page', String(page));
  window.history.replaceState(null, '', queryHref('/appointments', clean));
}

export function AppointmentList({
  page,
  activeTab = 'active',
  restricted,
  paymobReturn,
  workspaceFilters,
}: {
  page: number;
  activeTab?: AppointmentTab;
  restricted: boolean;
  paymobReturn?: PaymobReturnContext;
  workspaceFilters?: string;
}) {
  const [data, setData] = useState<AppointmentPage>();
  const [reviewsByDoctor, setReviewsByDoctor] = useState<
    Record<string, PatientReviewRecord>
  >({});
  const [error, setError] = useState('');
  const [accessDenied, setAccessDenied] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [rescheduling, setRescheduling] = useState<string>();
  const [cancelling, setCancelling] = useState<string>();
  const [reviewingDoctor, setReviewingDoctor] = useState<string>();
  const [reviewRating, setReviewRating] = useState('5');
  const [reviewComment, setReviewComment] = useState('');
  const [mutating, setMutating] = useState(false);
  const returnAppointmentId = paymobReturn?.appointmentId;
  const returnTransactionId = paymobReturn?.transactionId;
  const returnOrderId = paymobReturn?.orderId;
  const hasPaymentReference = Boolean(returnAppointmentId || returnTransactionId || returnOrderId);
  const verificationBody = JSON.stringify({
    appointmentId: returnAppointmentId,
    transactionId: returnTransactionId,
    orderId: returnOrderId,
  });
  const [checkingPayment, setCheckingPayment] = useState(hasPaymentReference);
  const [banner, setBanner] = useState<StatusBanner | undefined>(
    paymobReturn
      ? {
          tone: 'info',
          text: hasPaymentReference
            ? 'Verifying payment with Paymob…'
            : 'The payment return has no reference. Check the status on the relevant appointment below.',
        }
      : undefined,
  );
  const [now, setNow] = useState(() => Date.now());

  const inWorkspace = workspaceFilters !== undefined;

  const refresh = useCallback(() => {
    setError('');
    setAttempt((value) => value + 1);
  }, []);

  const handleVerifiedResult = useCallback(
    (result: PaymobVerifyResult, explicitlyDeclined = false) => {
      if (result.status === 'confirmed') {
        setBanner({
          tone: 'success',
          text: 'Payment confirmed! Your appointment is booked and ready for chat and calls.',
        });
        cleanReturnQuery(activeTab, page);
        refresh();
        return true;
      }
      if (result.status === 'refund_pending') {
        setBanner({
          tone: 'warning',
          text: 'Your payment arrived after the reservation expired. A full refund has been queued automatically.',
          linkHref: '/appointments?tab=history',
          linkLabel: 'View in Cancelled & expired',
        });
        cleanReturnQuery(activeTab, page);
        refresh();
        return true;
      }
      if (result.status === 'failed' || explicitlyDeclined) {
        setBanner({
          tone: 'error',
          text: 'Payment was declined or cancelled at Paymob. You can retry before your reservation expires.',
        });
        cleanReturnQuery(activeTab, page);
        refresh();
        return true;
      }
      return false;
    },
    [activeTab, page, refresh],
  );

  const recheckPaymobReturn = useCallback(async () => {
    if (!hasPaymentReference || !paymobReturn || checkingPayment) return;
    setCheckingPayment(true);
    setBanner({ tone: 'info', text: 'Checking payment status with Paymob…' });
    try {
      const result = await bookingRequest<PaymobVerifyResult>('/verify-payment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: verificationBody,
      });
      const resolved = handleVerifiedResult(
        result,
        paymobReturn.success === 'false' && paymobReturn.pending !== 'true',
      );
      if (!resolved) {
        setBanner({
          tone: 'info',
          text: 'Payment confirmation is still being processed by Paymob. You can check again in a moment.',
          allowRecheck: true,
        });
        refresh();
      }
    } catch (problem: unknown) {
      setBanner({
        tone: 'error',
        text: errorMessage(problem),
        allowRecheck: true,
      });
    } finally {
      setCheckingPayment(false);
    }
  }, [checkingPayment, handleVerifiedResult, paymobReturn, refresh, hasPaymentReference, verificationBody]);

  useEffect(() => {
    if (restricted || !hasPaymentReference || !paymobReturn) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let polls = 0;

    async function verifyLoop() {
      try {
        const result = await bookingRequest<PaymobVerifyResult>(
          '/verify-payment',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: verificationBody,
            signal: controller.signal,
          },
        );
        if (controller.signal.aborted) return;
        const declined =
          paymobReturn?.success === 'false' && paymobReturn.pending !== 'true';
        if (handleVerifiedResult(result, declined)) {
          setCheckingPayment(false);
          return;
        }
        if (polls < 4) {
          polls += 1;
          timer = window.setTimeout(() => {
            void verifyLoop();
          }, 2_000);
        } else {
          setCheckingPayment(false);
          setBanner({
            tone: 'info',
            text: 'Payment confirmation is still being processed by Paymob. You can check again in a moment.',
            allowRecheck: true,
          });
          refresh();
        }
      } catch (problem: unknown) {
        if (controller.signal.aborted) return;
        setCheckingPayment(false);
        if (problem instanceof RequestError && problem.status === 503) {
          setBanner(undefined);
          cleanReturnQuery(activeTab, page);
          refresh();
          return;
        }
        setBanner({
          tone: 'info',
          text: 'Could not reach the payment gateway right now. Check status again in a moment.',
          allowRecheck: true,
        });
      }
    }

    void verifyLoop();
    return () => {
      controller.abort();
      if (timer) window.clearTimeout(timer);
    };
  }, [activeTab, handleVerifiedResult, page, paymobReturn, refresh, restricted, hasPaymentReference, verificationBody]);

  useEffect(() => {
    if (restricted) return;
    const controller = new AbortController();

    async function load() {
      try {
        const filters = new URLSearchParams(workspaceFilters);
        if (!inWorkspace) filters.set('view', activeTab);
        const query = appointmentApiQuery(filters, page);
        const result = await bookingRequest<AppointmentPage>('?' + query, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setData(result);
        setNow(Date.now());

        if (result.perspective === 'patient') {
          protectedRequest<
            { data?: PatientReviewRecord[] } | PatientReviewRecord[]
          >('/api/reviews', { signal: controller.signal })
            .then((reviewsPayload) => {
              const items = Array.isArray(reviewsPayload)
                ? reviewsPayload
                : (reviewsPayload.data ?? []);
              const map: Record<string, PatientReviewRecord> = {};
              for (const entry of items) {
                const profileId =
                  entry.doctorProfile?.id ?? entry.doctorProfileId;
                if (profileId) map[profileId] = entry;
              }
              setReviewsByDoctor(map);
            })
            .catch(() => {
              // Keep appointments visible even if reviews lookup fails transiently.
            });
        }
      } catch (problem: unknown) {
        if (controller.signal.aborted) return;
        if (problem instanceof RequestError && problem.status === 403) {
          setAccessDenied(true);
          return;
        }
        setError(errorMessage(problem));
      }
    }

    void load();
    const interval = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => {
      controller.abort();
      window.clearInterval(interval);
    };
  }, [activeTab, attempt, inWorkspace, page, restricted, workspaceFilters]);

  async function cancel(id: string) {
    if (mutating) return;
    setMutating(true);
    setError('');
    try {
      const updated = await bookingRequest<Appointment>(`/${id}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      setCancelling(undefined);
      const refundText =
        updated.payment &&
        ['REFUND_PENDING', 'REFUNDED'].includes(updated.payment.status)
          ? ` — ${paymentStatusLabel(updated.payment)}`
          : '';
      setBanner({
        tone: 'info',
        text: `Appointment cancelled${refundText}.`,
        ...(!inWorkspace && activeTab !== 'history'
          ? {
              linkHref: '/appointments?tab=history',
              linkLabel: 'View in Cancelled & expired',
            }
          : {}),
      });
      refresh();
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      setMutating(false);
    }
  }

  async function complete(id: string) {
    if (mutating) return;
    setMutating(true);
    setError('');
    try {
      await bookingRequest(`/${id}/complete`, {
        method: 'POST',
      });
      setBanner({
        tone: 'success',
        text: 'Appointment marked as Completed. Patient chat and calls are now closed for this consultation.',
        ...(!inWorkspace && activeTab !== 'completed'
          ? {
              linkHref: '/appointments?tab=completed',
              linkLabel: 'View in Completed',
            }
          : {}),
      });
      refresh();
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      setMutating(false);
    }
  }

  async function submitReview(
    event: FormEvent<HTMLFormElement>,
    doctorProfileId: string,
  ) {
    event.preventDefault();
    if (mutating) return;
    setMutating(true);
    setError('');
    try {
      await protectedRequest('/api/reviews', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          doctorProfileId,
          rating: Number(reviewRating),
          ...(reviewComment.trim() ? { comment: reviewComment.trim() } : {}),
        }),
      });
      setReviewingDoctor(undefined);
      setReviewComment('');
      refresh();
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      setMutating(false);
    }
  }

  const doctorView = data?.perspective === 'doctor';
  const Container = inWorkspace ? 'section' : 'main';
  const path = inWorkspace ? '/doctor/appointments' : '/appointments';

  function tabLink(tab: AppointmentTab) {
    const query = new URLSearchParams();
    if (tab !== 'active') query.set('tab', tab);
    return queryHref('/appointments', query);
  }

  function pageLink(destination: number) {
    const query = new URLSearchParams(workspaceFilters);
    if (!inWorkspace && activeTab !== 'active') query.set('tab', activeTab);
    if (destination > 1 || inWorkspace) query.set('page', String(destination));
    return queryHref(path, query);
  }

  const emptyHeading = inWorkspace
    ? 'No appointments'
    : activeTab === 'active'
      ? 'No upcoming appointments'
      : activeTab === 'completed'
        ? 'No completed appointments yet'
        : 'No cancelled or expired appointments';

  const emptyDescription = inWorkspace
    ? ''
    : activeTab === 'active'
      ? 'Confirmed visits and active payment holds appear here.'
      : activeTab === 'completed'
        ? 'Completed consultations appear here so you can revisit chat or leave a review.'
        : 'Cancelled visits, refunds, and expired reservations are kept here for your records.';

  return (
    <Container
      id={inWorkspace ? undefined : 'main'}
      className={inWorkspace ? 'dashboard-appointment-list' : 'shell directory'}
      aria-label={inWorkspace ? 'Appointment results' : undefined}
    >
      {!inWorkspace && (
        <div className="appointments-header">
          <div>
            <h1>My appointments</h1>
            <p className="muted-note">
              Track confirmed visits, complete pending payments, and manage your
              booking history. All times are shown in Cairo time (Africa/Cairo).
            </p>
          </div>
          {!restricted && !accessDenied && (
            <nav
              className="dashboard-tabs appointments-tabs"
              aria-label="Appointment categories"
            >
              {patientTabs.map((tab) => (
                <Link
                  key={tab.id}
                  href={tabLink(tab.id)}
                  aria-current={activeTab === tab.id ? 'page' : undefined}
                >
                  {tab.label}
                </Link>
              ))}
            </nav>
          )}
        </div>
      )}

      {banner && (
        <div
          role={banner.tone === 'error' ? 'alert' : 'status'}
          className="appointment-banner"
          data-tone={banner.tone}
        >
          <p>{banner.text}</p>
          <div className="booking-actions">
            {banner.allowRecheck && (
              <button
                type="button"
                className="button secondary"
                disabled={checkingPayment}
                onClick={() => void recheckPaymobReturn()}
              >
                {checkingPayment ? 'Checking…' : 'Check payment status'}
              </button>
            )}
            {banner.linkHref && banner.linkLabel && (
              <Link href={banner.linkHref} className="button secondary">
                {banner.linkLabel}
              </Link>
            )}
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="field-error">
          {error}
        </p>
      )}

      {restricted || accessDenied ? (
        <div className="state-panel">
          <h2>Appointments are available to patients and doctors</h2>
          <Link href="/doctors">Back to doctors</Link>
        </div>
      ) : !data ? (
        error ? (
          <button type="button" className="button secondary" onClick={refresh}>
            Try again
          </button>
        ) : (
          <p role="status">Loading appointments…</p>
        )
      ) : !data.data.length ? (
        <div className="state-panel">
          <h2>{emptyHeading}</h2>
          {emptyDescription && <p>{emptyDescription}</p>}
          {page > 1 ? (
            <Link href={pageLink(1)}>Back to first page</Link>
          ) : (
            !inWorkspace &&
            !doctorView &&
            activeTab === 'active' && (
              <Link href="/doctors" className="button primary">
                Find a doctor
              </Link>
            )
          )}
        </div>
      ) : (
        <div className="appointment-list">
          {data.data.map((row) => {
            const status =
              row.status === 'PENDING' &&
              row.expiresAt &&
              new Date(row.expiresAt).getTime() <= now
                ? 'EXPIRED'
                : row.status;
            const paid = isAppointmentPaid(row);
            const futureVisit = new Date(row.appointmentDate).getTime() > now;
            const visitEnded =
              new Date(row.appointmentDate).getTime() + 30 * 60_000 <= now;
            const editable =
              ['PENDING', 'CONFIRMED', 'RESCHEDULED'].includes(status) &&
              futureVisit;
            const reschedulable =
              editable && canPatientReschedule(row, Boolean(doctorView), now);
            const callReady = canAccessCallWindow(row, now);
            const commsEnabled =
              ['CONFIRMED', 'RESCHEDULED', 'COMPLETED'].includes(status) &&
              row.payment?.status === 'COMPLETED';
            const refundHoursLeft =
              new Date(row.appointmentDate).getTime() - now > 24 * 60 * 60_000;
            const existingReview = reviewsByDoctor[row.doctorProfileId];

            return (
              <article
                key={row.id}
                className="profile-panel appointment-card"
                data-status={status}
              >
                <div className="appointment-card-head">
                  <div>
                    <h2>
                      {doctorView
                        ? row.patient.fullName
                        : row.doctorProfile.user.fullName}
                    </h2>
                    <p className="appointment-clinic">
                      {row.doctorProfile.hospitalName}
                    </p>
                  </div>
                  <strong className="dashboard-status" data-status={status}>
                    {appointmentStatusLabels[status]}
                  </strong>
                </div>

                <div className="appointment-meta">
                  <p className="appointment-slot-time">
                    <time dateTime={row.appointmentDate}>
                      {appointmentTime(
                        row.appointmentDate,
                        CAIRO_TIMEZONE,
                        true,
                        inWorkspace,
                      )}
                    </time>
                  </p>
                  <div className="badge-row">
                    {row.quotedAmount && (
                      <span className="fee-chip">
                        {formatMoney(row.quotedAmount)}{' '}
                        {row.quotedCurrency ?? 'EGP'}
                      </span>
                    )}
                    {row.payment && (
                      <span
                        className="payment-badge"
                        data-payment-status={row.payment.status}
                      >
                        {paymentStatusLabel(row.payment)}
                      </span>
                    )}
                  </div>
                </div>

                {status === 'PENDING' && row.expiresAt && (
                  <p className="muted-note">
                    Reservation hold expires{' '}
                    <time dateTime={row.expiresAt}>
                      {appointmentTime(row.expiresAt, CAIRO_TIMEZONE, true)}
                    </time>
                  </p>
                )}

                {!doctorView && status === 'PENDING' && (
                  <PaymobCheckoutControl
                    appointmentId={row.id}
                    processing={row.payment?.status === 'PROCESSING'}
                    onRefresh={refresh}
                    onVerified={(result) => {
                      handleVerifiedResult(result);
                    }}
                  />
                )}

                {(commsEnabled ||
                  callReady ||
                  (doctorView && ['CONFIRMED', 'RESCHEDULED'].includes(status)) ||
                  (!doctorView && status === 'COMPLETED') ||
                  editable) && (
                  <div className="appointment-card-actions">
                    <div className="booking-actions">
                      {commsEnabled && (
                        <Link
                          href={
                            doctorView && row.patient.id
                              ? `/messages?patientId=${row.patient.id}`
                              : `/messages?doctorProfileId=${row.doctorProfileId}`
                          }
                          className="button secondary"
                        >
                          {status === 'COMPLETED' || visitEnded
                            ? 'View chat history'
                            : 'Open chat'}
                        </Link>
                      )}
                      {callReady ? (
                        <Link
                          href={`/calls/${row.id}`}
                          className="button primary"
                        >
                          Join call
                        </Link>
                      ) : (
                        ['CONFIRMED', 'RESCHEDULED'].includes(status) &&
                        row.payment?.status === 'COMPLETED' &&
                        !visitEnded && (
                          <Link
                            href={`/calls/${row.id}`}
                            className="button quiet"
                          >
                            Call room
                          </Link>
                        )
                      )}
                      {doctorView &&
                        !futureVisit &&
                        ['CONFIRMED', 'RESCHEDULED'].includes(status) && (
                          <button
                            type="button"
                            className="button secondary"
                            disabled={mutating}
                            onClick={() => void complete(row.id)}
                          >
                            Mark completed
                          </button>
                        )}
                      {!doctorView && status === 'COMPLETED' && (
                        <button
                          type="button"
                          className="button secondary"
                          disabled={mutating}
                          onClick={() => {
                            if (reviewingDoctor === row.doctorProfileId) {
                              setReviewingDoctor(undefined);
                              return;
                            }
                            setReviewRating(
                              String(existingReview?.rating ?? 5),
                            );
                            setReviewComment(existingReview?.comment ?? '');
                            setReviewingDoctor(row.doctorProfileId);
                          }}
                        >
                          {existingReview ? 'Update review' : 'Leave review'}
                        </button>
                      )}
                      {editable && reschedulable && (
                        <button
                          type="button"
                          className="button secondary"
                          disabled={mutating}
                          onClick={() => {
                            setCancelling(undefined);
                            setRescheduling(
                              rescheduling === row.id ? undefined : row.id,
                            );
                          }}
                        >
                          {rescheduling === row.id
                            ? 'Keep current time'
                            : 'Reschedule'}
                        </button>
                      )}
                      {editable && (
                        <button
                          type="button"
                          className="button quiet"
                          disabled={mutating}
                          onClick={() => {
                            setRescheduling(undefined);
                            setCancelling(
                              cancelling === row.id ? undefined : row.id,
                            );
                          }}
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {editable && !reschedulable && paid && !doctorView && (
                  <p className="muted-note">
                    Paid appointments cannot be rescheduled within 24 hours of
                    start time.
                  </p>
                )}

                {!doctorView && status === 'COMPLETED' && existingReview && (
                  <p className="muted-note">
                    Your review: {existingReview.rating}/5
                    {existingReview.comment
                      ? ` — ${existingReview.comment}`
                      : ''}
                  </p>
                )}

                {!doctorView &&
                  status === 'COMPLETED' &&
                  reviewingDoctor === row.doctorProfileId && (
                    <form
                      onSubmit={(event) =>
                        void submitReview(event, row.doctorProfileId)
                      }
                      className="billing-form"
                    >
                      <label htmlFor={`rating-${row.id}`}>Rating</label>
                      <select
                        id={`rating-${row.id}`}
                        value={reviewRating}
                        onChange={(event) => setReviewRating(event.target.value)}
                      >
                        <option value="5">5 — Excellent</option>
                        <option value="4">4 — Good</option>
                        <option value="3">3 — Fair</option>
                        <option value="2">2 — Poor</option>
                        <option value="1">1 — Very poor</option>
                      </select>
                      <label htmlFor={`comment-${row.id}`}>
                        Comment (optional)
                      </label>
                      <textarea
                        id={`comment-${row.id}`}
                        rows={2}
                        maxLength={1000}
                        value={reviewComment}
                        onChange={(event) =>
                          setReviewComment(event.target.value)
                        }
                      />
                      <div className="booking-actions">
                        <button
                          type="submit"
                          className="button primary"
                          disabled={mutating}
                        >
                          Save review
                        </button>
                        <button
                          type="button"
                          className="button quiet"
                          disabled={mutating}
                          onClick={() => setReviewingDoctor(undefined)}
                        >
                          Close
                        </button>
                      </div>
                    </form>
                  )}

                {editable && rescheduling === row.id && (
                  <BookingSlots
                    doctorId={row.doctorProfileId}
                    appointmentId={row.id}
                    onRescheduled={() => {
                      setRescheduling(undefined);
                      refresh();
                    }}
                  />
                )}

                {editable && cancelling === row.id && (
                  <div className="booking-actions">
                    <span>
                      Cancel this appointment?
                      {paid
                        ? doctorView
                          ? ' Patient receives a 100% refund.'
                          : refundHoursLeft
                            ? ' Eligible for a 70% refund (more than 24h notice).'
                            : ' Within 24h: non-refundable.'
                        : ''}
                    </span>
                    <button
                      type="button"
                      className="button secondary"
                      disabled={mutating}
                      onClick={() => void cancel(row.id)}
                    >
                      Yes, cancel appointment
                    </button>
                    <button
                      type="button"
                      className="button quiet"
                      disabled={mutating}
                      onClick={() => setCancelling(undefined)}
                    >
                      Keep appointment
                    </button>
                  </div>
                )}
              </article>
            );
          })}
          {data.meta.totalPages > 1 && (
            <nav className="booking-actions" aria-label="Appointment pages">
              {page > 1 && (
                <Link href={pageLink(page - 1)} className="button secondary">
                  Previous page
                </Link>
              )}
              {page < data.meta.totalPages && page < 10_000 && (
                <Link href={pageLink(page + 1)} className="button secondary">
                  Next page
                </Link>
              )}
            </nav>
          )}
        </div>
      )}
    </Container>
  );
}
