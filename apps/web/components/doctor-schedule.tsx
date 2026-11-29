'use client';

import Link from 'next/link';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { appointmentTime, type DoctorSchedule as ScheduleData } from '../lib/booking';
import {
  errorMessage,
  protectedRequest,
  RequestError,
} from '../lib/client-api';

const halfHourOptions = Array.from({ length: 48 }, (_, index) => {
  const hour = String(Math.floor(index / 2)).padStart(2, '0');
  const minute = index % 2 === 0 ? '00' : '30';
  return `${hour}:${minute}`;
});

function defaultDate(): string {
  return new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
}

export function DoctorSchedule({ restricted }: { restricted: boolean }) {
  const tzId = useId();
  const leadId = useId();
  const dateId = useId();
  const timeId = useId();

  const [schedule, setSchedule] = useState<ScheduleData>();
  const [clinicTimezone, setClinicTimezone] = useState('Africa/Cairo');
  const [leadMinutes, setLeadMinutes] = useState('60');
  const [slotDate, setSlotDate] = useState(defaultDate);
  const [slotTime, setSlotTime] = useState('09:00');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [accessDenied, setAccessDenied] = useState(false);
  const [mutating, setMutating] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (restricted) return;
    const controller = new AbortController();
    protectedRequest<ScheduleData>('/api/doctor/availability', {
      signal: controller.signal,
    })
      .then((data) => {
        setSchedule(data);
        setClinicTimezone(data.clinicTimezone);
        setLeadMinutes(String(data.bookingLeadTimeMinutes));
      })
      .catch((problem: unknown) => {
        if (controller.signal.aborted) return;
        if (problem instanceof RequestError && problem.status === 403) {
          setAccessDenied(true);
          return;
        }
        setError(errorMessage(problem));
      });
    return () => controller.abort();
  }, [restricted, attempt]);

  function reload() {
    setError('');
    setSchedule(undefined);
    setAttempt((v) => v + 1);
  }

  async function saveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (mutating) return;
    setMutating(true);
    setError('');
    setNotice('');
    try {
      const updated = await protectedRequest<{
        clinicTimezone: string;
        bookingLeadTimeMinutes: number;
      }>('/api/doctor/availability/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clinicTimezone: clinicTimezone.trim(),
          bookingLeadTimeMinutes: Number(leadMinutes),
        }),
      });
      setSchedule((prev) =>
        prev
          ? {
              ...prev,
              clinicTimezone: updated.clinicTimezone,
              bookingLeadTimeMinutes: updated.bookingLeadTimeMinutes,
            }
          : prev,
      );
      setNotice('Clinic schedule settings saved.');
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      setMutating(false);
    }
  }

  async function publishSlot(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (mutating || !slotDate || !slotTime) return;
    setMutating(true);
    setError('');
    setNotice('');
    try {
      const isoStart = `${slotDate}T${slotTime}:00.000Z`;
      await protectedRequest('/api/doctor/availability', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ starts: [isoStart] }),
      });
      setNotice('Appointment slot published.');
      reload();
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      setMutating(false);
    }
  }

  async function withdrawSlot(slotId: string) {
    if (mutating) return;
    setMutating(true);
    setError('');
    setNotice('');
    try {
      await protectedRequest(`/api/doctor/availability/${slotId}`, {
        method: 'DELETE',
      });
      setNotice('Slot withdrawn from public booking.');
      reload();
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      setMutating(false);
    }
  }

  return (
    <main id="main" className="shell directory">
      <h1>Doctor schedule</h1>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="state-panel" role="status">
          {notice}
        </p>
      )}
      {restricted || accessDenied ? (
        <div className="state-panel">
          <h2>Schedule management is available to doctor accounts</h2>
          <Link href="/doctors">Back to doctors</Link>
        </div>
      ) : !schedule ? (
        error ? (
          <button type="button" className="button secondary" onClick={reload}>
            Try again
          </button>
        ) : (
          <p role="status">Loading schedule…</p>
        )
      ) : (
        <div className="appointment-list">
          <section className="profile-panel">
            <h2>Clinic timezone &amp; lead time</h2>
            <form onSubmit={(e) => void saveSettings(e)} className="form-stack">
              <div className="billing-grid">
                <div>
                  <label htmlFor={tzId}>Clinic timezone (IANA)</label>
                  <input
                    id={tzId}
                    type="text"
                    required
                    value={clinicTimezone}
                    onChange={(event) => setClinicTimezone(event.target.value)}
                    placeholder="Africa/Cairo"
                  />
                </div>
                <div>
                  <label htmlFor={leadId}>
                    Minimum booking notice (minutes)
                  </label>
                  <input
                    id={leadId}
                    type="number"
                    min={0}
                    max={10080}
                    required
                    value={leadMinutes}
                    onChange={(event) => setLeadMinutes(event.target.value)}
                  />
                </div>
              </div>
              <div className="booking-actions">
                <button
                  type="submit"
                  className="button secondary"
                  disabled={mutating}
                >
                  Save settings
                </button>
              </div>
            </form>
          </section>

          <section className="profile-panel">
            <h2>Publish half-hour slot (UTC)</h2>
            <form onSubmit={(e) => void publishSlot(e)} className="form-stack">
              <div className="billing-grid">
                <div>
                  <label htmlFor={dateId}>Date (UTC)</label>
                  <input
                    id={dateId}
                    type="date"
                    required
                    value={slotDate}
                    onChange={(event) => setSlotDate(event.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor={timeId}>Start time (UTC)</label>
                  <select
                    id={timeId}
                    value={slotTime}
                    onChange={(event) => setSlotTime(event.target.value)}
                  >
                    {halfHourOptions.map((option) => (
                      <option key={option} value={option}>
                        {option} UTC
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {slotDate && slotTime && (
                <p className="muted-note">
                  Clinic local time:{' '}
                  {appointmentTime(
                    `${slotDate}T${slotTime}:00.000Z`,
                    schedule.clinicTimezone,
                    true,
                  )}
                </p>
              )}
              <div className="booking-actions">
                <button
                  type="submit"
                  className="button primary"
                  disabled={mutating}
                >
                  Publish slot
                </button>
              </div>
            </form>
          </section>

          <section className="profile-panel">
            <h2>Upcoming published slots</h2>
            {!schedule.slots.length ? (
              <p>No upcoming slots yet. Publish a half-hour slot above.</p>
            ) : (
              <ul className="slot-list">
                {schedule.slots.map((slot) => (
                  <li key={slot.id} className="slot-row">
                    <div>
                      <strong>
                        {appointmentTime(
                          slot.startsAt,
                          schedule.clinicTimezone,
                          true,
                        )}
                      </strong>{' '}
                      <span className="status-badge">
                        {slot.isPublished ? 'Published' : 'Withdrawn'}
                      </span>
                    </div>
                    {slot.isPublished && (
                      <button
                        type="button"
                        className="button quiet"
                        disabled={mutating}
                        onClick={() => void withdrawSlot(slot.id)}
                      >
                        Withdraw
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </main>
  );
}
