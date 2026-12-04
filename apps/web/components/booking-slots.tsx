'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  appointmentTime,
  bookingRequest,
  type Appointment,
  type Availability,
} from '../lib/booking';
import { errorMessage, RequestError } from '../lib/client-api';
import { PaymobCheckoutControl } from './paymob-checkout-control';

export function BookingSlots({
  doctorId,
  appointmentId,
  onRescheduled,
}: {
  doctorId: string;
  appointmentId?: string;
  onRescheduled?: (appointment: Appointment) => void;
}) {
  const inputId = useId();
  const key = useRef<string>(null);
  const [availability, setAvailability] = useState<Availability>();
  const [slot, setSlot] = useState('');
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Appointment>();

  useEffect(() => {
    const controller = new AbortController();
    bookingRequest<Availability>(`/availability/${doctorId}`, {
      signal: controller.signal,
    })
      .then(setAvailability)
      .catch((problem: unknown) => {
        if (!controller.signal.aborted) setLoadError(errorMessage(problem));
      });
    return () => controller.abort();
  }, [doctorId, attempt]);

  function reload() {
    setLoadError('');
    setAvailability(undefined);
    setAttempt((value) => value + 1);
  }

  async function book(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!slot || busy) return;
    key.current ??= crypto.randomUUID();
    setBusy(true);
    setError('');
    try {
      const headers = {
        'Content-Type': 'application/json',
        'Idempotency-Key': key.current,
      };
      const body = JSON.stringify({ slotId: slot });
      if (appointmentId) {
        const appointment = await bookingRequest<Appointment>(
          `/${appointmentId}/reschedule`,
          { method: 'PATCH', headers, body },
        );
        onRescheduled?.(appointment);
      } else {
        const response = await bookingRequest<{ appointment: Appointment }>(
          '',
          { method: 'POST', headers, body },
        );
        setResult(response.appointment);
      }
    } catch (problem) {
      setError(errorMessage(problem));
      if (
        problem instanceof RequestError &&
        problem.code === 'SLOT_UNAVAILABLE'
      ) {
        setSlot('');
        key.current = null;
        reload();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="profile-panel booking-panel">
      <h2>
        {appointmentId
          ? 'Choose a new appointment time'
          : 'Choose an appointment time'}
      </h2>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      {result ? (
        <>
          <p role="status">
            {result.status === 'EXPIRED'
              ? 'This reservation expired. Select a new time to try again.'
              : result.status === 'PENDING'
                ? 'Your appointment is reserved and awaiting payment.'
                : 'View the current status in My appointments.'}
          </p>
          {result.status === 'EXPIRED' ? (
            <button
              type="button"
              className="button secondary"
              onClick={() => {
                setResult(undefined);
                setSlot('');
                key.current = null;
                reload();
              }}
            >
              Choose a new time
            </button>
          ) : (
            <div className="booking-actions">
              {result.status === 'PENDING' && (
                <PaymobCheckoutControl
                  appointmentId={result.id}
                  label="Pay now"
                />
              )}
              <Link
                href="/appointments"
                className={
                  result.status === 'PENDING'
                    ? 'button secondary'
                    : 'button primary'
                }
              >
                My appointments
              </Link>
            </div>
          )}
        </>
      ) : loadError ? (
        <>
          <p role="alert">{loadError}</p>
          <button type="button" className="button secondary" onClick={reload}>
            Try again
          </button>
        </>
      ) : !availability ? (
        <p role="status">Loading appointment times…</p>
      ) : availability.slots.length === 0 ? (
        <p>No appointment times are available in the next 31 days.</p>
      ) : (
        <form onSubmit={book} className="booking-form">
          <label htmlFor={inputId}>
            Available times ({availability.clinicTimezone})
          </label>
          <select
            id={inputId}
            required
            value={slot}
            onChange={(event) => {
              setSlot(event.target.value);
              key.current = null;
              setError('');
            }}
          >
            <option value="">Select a time</option>
            {availability.slots.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {appointmentTime(
                  entry.startsAt,
                  availability.clinicTimezone,
                  true,
                )}
              </option>
            ))}
          </select>
          <button
            type="submit"
            className="button primary"
            disabled={busy || !slot}
          >
            {busy
              ? 'Saving…'
              : appointmentId
                ? 'Save new time'
                : 'Reserve appointment'}
          </button>
        </form>
      )}
    </section>
  );
}
