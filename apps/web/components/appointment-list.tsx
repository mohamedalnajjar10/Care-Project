'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import {
  appointmentTime,
  bookingRequest,
  type Appointment,
  type AppointmentPage,
} from '../lib/booking';
import { errorMessage, RequestError } from '../lib/client-api';
import { BookingSlots } from './booking-slots';

const statusLabels: Record<Appointment['status'], string> = {
  PENDING: 'Awaiting payment',
  CONFIRMED: 'Confirmed',
  RESCHEDULED: 'Rescheduled',
  CANCELLED: 'Cancelled',
  COMPLETED: 'Completed',
  EXPIRED: 'Expired',
};

export function AppointmentList({
  page,
  restricted,
}: {
  page: number;
  restricted: boolean;
}) {
  const [data, setData] = useState<AppointmentPage>();
  const [error, setError] = useState('');
  const [accessDenied, setAccessDenied] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [rescheduling, setRescheduling] = useState<string>();
  const [cancelling, setCancelling] = useState<string>();
  const [mutating, setMutating] = useState(false);
  const [now, setNow] = useState(0);

  useEffect(() => {
    if (restricted) return;
    const controller = new AbortController();
    bookingRequest<AppointmentPage>(`?page=${page}`, {
      signal: controller.signal,
    })
      .then((result) => {
        setData(result);
        setNow(Date.now());
      })
      .catch((problem: unknown) => {
        if (controller.signal.aborted) return;
        if (problem instanceof RequestError && problem.status === 403) {
          setAccessDenied(true);
          return;
        }
        setError(errorMessage(problem));
      });
    const interval = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => {
      controller.abort();
      window.clearInterval(interval);
    };
  }, [page, attempt, restricted]);

  function refresh() {
    setError('');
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

  const doctorView = data?.perspective === 'doctor';
  return (
    <main id="main" className="shell directory">
      <h1>My appointments</h1>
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
            const editable =
              ['PENDING', 'CONFIRMED', 'RESCHEDULED'].includes(status) &&
              new Date(row.appointmentDate).getTime() > now;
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
                <p>
                  <strong>{statusLabels[status]}</strong>
                </p>
                {status === 'PENDING' && row.expiresAt && (
                  <p>
                    Reservation expires{' '}
                    <time dateTime={row.expiresAt}>
                      {appointmentTime(row.expiresAt, timezone, true)}
                    </time>
                  </p>
                )}
                {editable && (
                  <div className="booking-actions">
                    <button
                      type="button"
                      className="button secondary"
                      onClick={() => {
                        setRescheduling(
                          rescheduling === row.id ? undefined : row.id,
                        );
                        setCancelling(undefined);
                      }}
                    >
                      {rescheduling === row.id
                        ? 'Close reschedule'
                        : 'Reschedule'}
                    </button>
                    <button
                      type="button"
                      className="button secondary"
                      onClick={() => {
                        setCancelling(row.id);
                        setRescheduling(undefined);
                      }}
                    >
                      Cancel appointment
                    </button>
                  </div>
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
                    <span>Cancel this appointment?</span>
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
