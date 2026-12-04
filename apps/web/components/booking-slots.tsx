'use client';

import { RefreshCw } from 'lucide-react';
import Link from 'next/link';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {
  appointmentTime,
  bookingRequest,
  CAIRO_TIMEZONE,
  type Appointment,
  type Availability,
} from '../lib/booking';
import { errorMessage, RequestError } from '../lib/client-api';
import { PaymobCheckoutControl } from './paymob-checkout-control';

const PATIENT_SLOTS_PER_PAGE = 12;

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
  const [page, setPage] = useState(1);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Appointment>();

  // Initial load + immediate live sync on focus/visibility + quiet 8s refresh.
  useEffect(() => {
    if (result) return;
    const controller = new AbortController();

    async function syncAvailability(silent: boolean) {
      try {
        const next = await bookingRequest<Availability>(
          `/availability/${doctorId}`,
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setAvailability(next);
        setLoadError('');
        setSlot((current) =>
          current && !next.slots.some((entry) => entry.id === current)
            ? ''
            : current,
        );
      } catch (problem: unknown) {
        if (controller.signal.aborted) return;
        if (!silent) setLoadError(errorMessage(problem));
      } finally {
        if (!controller.signal.aborted) setRefreshing(false);
      }
    }

    void syncAvailability(false);

    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        void syncAvailability(true);
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);

    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void syncAvailability(true);
      }
    }, 8_000);

    return () => {
      controller.abort();
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
      window.clearInterval(timer);
    };
  }, [attempt, doctorId, result]);

  function reload() {
    setLoadError('');
    setRefreshing(true);
    setAttempt((value) => value + 1);
  }

  function selectSlot(slotId: string) {
    setSlot(slotId);
    key.current = null;
    setError('');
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

  const allSlots = availability?.slots ?? [];
  const totalPages = Math.max(
    1,
    Math.ceil(allSlots.length / PATIENT_SLOTS_PER_PAGE),
  );
  const safePage = Math.min(page, totalPages);
  const pageStart = (safePage - 1) * PATIENT_SLOTS_PER_PAGE;
  const visibleSlots = allSlots.slice(
    pageStart,
    pageStart + PATIENT_SLOTS_PER_PAGE,
  );

  return (
    <section className="profile-panel booking-panel">
      <div className="slot-panel-header">
        <h2>
          {appointmentId
            ? 'Choose a new appointment time'
            : 'Choose an appointment time'}
        </h2>
        {!result && (
          <button
            type="button"
            className="button quiet"
            disabled={refreshing}
            onClick={reload}
          >
            <RefreshCw size={15} aria-hidden="true" />{' '}
            {refreshing ? 'Refreshing…' : 'Refresh times'}
          </button>
        )}
      </div>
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
                ? `Your appointment (${appointmentTime(result.appointmentDate, CAIRO_TIMEZONE, true)}) is reserved and awaiting payment.`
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
      ) : loadError && !availability ? (
        <>
          <p role="alert">{loadError}</p>
          <button type="button" className="button secondary" onClick={reload}>
            Try again
          </button>
        </>
      ) : !availability ? (
        <p role="status">Loading appointment times…</p>
      ) : allSlots.length === 0 ? (
        <p>
          No appointment times are currently available. New slots published by
          the doctor will appear here automatically.
        </p>
      ) : (
        <form onSubmit={book} className="booking-form">
          <label htmlFor={inputId}>
            Available times (Cairo time · {CAIRO_TIMEZONE})
          </label>
          <select
            id={inputId}
            required
            value={slot}
            onChange={(event) => {
              const nextId = event.target.value;
              selectSlot(nextId);
              const idx = allSlots.findIndex((entry) => entry.id === nextId);
              if (idx >= 0) {
                setPage(Math.floor(idx / PATIENT_SLOTS_PER_PAGE) + 1);
              }
            }}
          >
            <option value="">Select a time</option>
            {allSlots.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {appointmentTime(entry.startsAt, CAIRO_TIMEZONE, true)}
              </option>
            ))}
          </select>

          <div
            className="booking-slot-grid"
            role="group"
            aria-label="Available Cairo appointment slots"
          >
            {visibleSlots.map((entry) => {
              const selected = slot === entry.id;
              return (
                <button
                  key={entry.id}
                  type="button"
                  aria-pressed={selected}
                  className="booking-slot-chip"
                  data-selected={selected ? 'true' : undefined}
                  onClick={() => selectSlot(entry.id)}
                >
                  {appointmentTime(entry.startsAt, CAIRO_TIMEZONE, false)}
                </button>
              );
            })}
          </div>

          {totalPages > 1 && (
            <nav
              className="slot-pagination"
              aria-label="Available times pages"
            >
              <span className="muted-note">
                Showing {pageStart + 1}–
                {Math.min(pageStart + PATIENT_SLOTS_PER_PAGE, allSlots.length)}{' '}
                of {allSlots.length} slots
              </span>
              <div className="booking-actions">
                <button
                  type="button"
                  className="button secondary"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  Previous
                </button>
                <span className="slot-page-indicator">
                  Page {safePage} of {totalPages}
                </span>
                <button
                  type="button"
                  className="button secondary"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  Next
                </button>
              </div>
            </nav>
          )}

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
