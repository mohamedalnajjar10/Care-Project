'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import {
  appointmentTime,
  bookingRequest,
  canAccessCallWindow,
  canPatientReschedule,
  isAppointmentPaid,
  type Appointment,
  type AppointmentPage,
  type AppointmentPayment,
} from '../lib/booking';
import {
  errorMessage,
  protectedRequest,
  RequestError,
} from '../lib/client-api';
import { BookingSlots } from './booking-slots';
import { PaymobCheckoutControl } from './paymob-checkout-control';

const statusLabels: Record<Appointment['status'], string> = {
  PENDING: 'Awaiting payment',
  CONFIRMED: 'Confirmed',
  RESCHEDULED: 'Rescheduled',
  CANCELLED: 'Cancelled',
  COMPLETED: 'Completed',
  EXPIRED: 'Expired',
};

interface PatientReviewRecord {
  id: string;
  doctorProfileId?: string;
  doctorProfile?: { id: string };
  rating: number;
  comment: string | null;
}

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
      return `Checkout pending (${formatMoney(payment.amount)} ${payment.currency})`;
    case 'CANCELLED':
      return 'Payment cancelled';
    case 'FAILED':
      return 'Payment failed';
  }
}

export function AppointmentList({
  page,
  restricted,
  verifyingReturn = false,
}: {
  page: number;
  restricted: boolean;
  verifyingReturn?: boolean;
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
  const [verifying, setVerifying] = useState(verifyingReturn);
  const [verifyTimedOut, setVerifyTimedOut] = useState(false);
  const [now, setNow] = useState(0);

  useEffect(() => {
    if (restricted) return;
    const controller = new AbortController();
    let pollTimer: number | undefined;
    let pollCount = 0;

    async function load() {
      try {
        const result = await bookingRequest<AppointmentPage>(`?page=${page}`, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setData(result);
        setNow(Date.now());

        if (result.perspective === 'patient') {
          protectedRequest<{ data?: PatientReviewRecord[] } | PatientReviewRecord[]>(
            '/api/reviews',
            { signal: controller.signal },
          )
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

        if (verifyingReturn) {
          const hasConfirmed = result.data.some((row) =>
            ['CONFIRMED', 'RESCHEDULED'].includes(row.status),
          );
          const hasPending = result.data.some((row) => row.status === 'PENDING');
          if (hasConfirmed || !hasPending) {
            setVerifying(false);
          } else if (pollCount < 6) {
            pollCount += 1;
            pollTimer = window.setTimeout(() => {
              void load();
            }, 1_500);
          } else {
            setVerifying(false);
            setVerifyTimedOut(true);
          }
        }
      } catch (problem: unknown) {
        if (controller.signal.aborted) return;
        setVerifying(false);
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
      if (pollTimer) window.clearTimeout(pollTimer);
      window.clearInterval(interval);
    };
  }, [page, attempt, restricted, verifyingReturn]);

  function refresh() {
    setError('');
    setVerifyTimedOut(false);
    setData(undefined);
    setAttempt((value) => value + 1);
  }

  async function cancel(id: string) {
    if (mutating) return;
    setMutating(true);
    setError('');
    try {
      await bookingRequest(`/${id}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      setCancelling(undefined);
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
  return (
    <main id="main" className="shell directory">
      <h1>My appointments</h1>
      {verifying && (
        <p role="status" className="state-panel">
          Verifying payment with server…
        </p>
      )}
      {verifyTimedOut && (
        <div role="status" className="state-panel">
          <p>
            Payment confirmation is still being processed by the gateway. Refresh
            in a moment to see the confirmed status.
          </p>
          <button type="button" className="button secondary" onClick={refresh}>
            Refresh status
          </button>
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
          <h2>No appointments</h2>
          {page > 1 ? (
            <Link href="/appointments">Back to appointments</Link>
          ) : (
            !doctorView && <Link href="/doctors">Find a doctor</Link>
          )}
        </div>
      ) : (
        <div className="appointment-list">
          {data.data.map((row) => {
            const timezone = row.doctorProfile.clinicTimezone;
            const status =
              row.status === 'PENDING' &&
              row.expiresAt &&
              new Date(row.expiresAt).getTime() <= now
                ? 'EXPIRED'
                : row.status;
            const paid = isAppointmentPaid(row);
            const futureVisit = new Date(row.appointmentDate).getTime() > now;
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
              <article key={row.id} className="profile-panel">
                <h2>
                  {doctorView
                    ? row.patient.fullName
                    : row.doctorProfile.user.fullName}
                </h2>
                <p>{row.doctorProfile.hospitalName}</p>
                <p>
                  <time dateTime={row.appointmentDate}>
                    {appointmentTime(row.appointmentDate, timezone, true)}
                  </time>
                </p>
                <p className="badge-row">
                  <strong className="status-badge">
                    {statusLabels[status]}
                  </strong>
                  {row.quotedAmount && (
                    <span className="fee-chip">
                      {formatMoney(row.quotedAmount)}{' '}
                      {row.quotedCurrency ?? 'EGP'}
                    </span>
                  )}
                  {row.payment && (
                    <span className="payment-badge">
                      {paymentStatusLabel(row.payment)}
                    </span>
                  )}
                </p>
                {status === 'PENDING' && row.expiresAt && (
                  <p>
                    Reservation expires{' '}
                    <time dateTime={row.expiresAt}>
                      {appointmentTime(row.expiresAt, timezone, true)}
                    </time>
                  </p>
                )}
                {!doctorView && status === 'PENDING' && (
                  <PaymobCheckoutControl
                    appointmentId={row.id}
                    onRefresh={refresh}
                  />
                )}
                {editable && (
                  <div className="booking-actions">
                    {reschedulable && (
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
                  </div>
                )}
                {editable && !reschedulable && paid && !doctorView && (
                  <p className="muted-note">
                    Paid appointments cannot be rescheduled within 24 hours of
                    start time.
                  </p>
                )}
                <div className="booking-actions">
                  {doctorView &&
                    ['CONFIRMED', 'RESCHEDULED'].includes(status) &&
                    new Date(row.appointmentDate).getTime() + 30 * 60_000 <=
                      now && (
                      <button
                        type="button"
                        className="button secondary"
                        disabled={mutating}
                        onClick={() => void complete(row.id)}
                      >
                        Mark completed
                      </button>
                    )}
                  {commsEnabled && (
                    <Link
                      href={`/messages?doctorProfileId=${row.doctorProfileId}`}
                      className="button quiet"
                    >
                      Open chat
                    </Link>
                  )}
                  {callReady ? (
                    <Link href={`/calls/${row.id}`} className="button primary">
                      Join call
                    </Link>
                  ) : (
                    ['CONFIRMED', 'RESCHEDULED'].includes(status) &&
                    row.payment?.status === 'COMPLETED' && (
                      <Link href={`/calls/${row.id}`} className="button quiet">
                        Call room
                      </Link>
                    )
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
                </div>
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
          <nav className="booking-actions" aria-label="Appointment pages">
            {page > 1 && (
              <Link href={`/appointments?page=${page - 1}`}>Previous page</Link>
            )}
            {page < data.meta.totalPages && (
              <Link href={`/appointments?page=${page + 1}`}>Next page</Link>
            )}
          </nav>
        </div>
      )}
    </main>
  );
}
