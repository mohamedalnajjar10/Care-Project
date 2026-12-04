'use client';

import Link from 'next/link';
import { useEffect, useId, useMemo, useState, type FormEvent } from 'react';
import {
  appointmentTime,
  CAIRO_TIMEZONE,
  cairoCalendarDate,
  cairoSlotToUtcIso,
  type DoctorSchedule as ScheduleData,
} from '../lib/booking';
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

const SLOTS_PER_PAGE = 10;

type PublishMode = 'single' | 'range';
type SlotFilter = 'all' | 'published' | 'withdrawn';

function defaultDate(): string {
  return cairoCalendarDate(Date.now() + 86_400_000);
}

function buildRangeStarts(
  dateStr: string,
  fromTime: string,
  toTime: string,
): string[] {
  const fromIdx = halfHourOptions.indexOf(fromTime);
  const toIdx = halfHourOptions.indexOf(toTime);
  if (fromIdx < 0 || toIdx <= fromIdx) return [];
  const starts: string[] = [];
  for (let i = fromIdx; i < toIdx && starts.length < 48; i++) {
    starts.push(cairoSlotToUtcIso(dateStr, halfHourOptions[i]));
  }
  return starts;
}

export function DoctorSchedule({ restricted }: { restricted: boolean }) {
  const dateId = useId();
  const timeId = useId();
  const endTimeId = useId();

  const [schedule, setSchedule] = useState<ScheduleData>();
  const [minDate] = useState(() => cairoCalendarDate(Date.now()));
  const [publishMode, setPublishMode] = useState<PublishMode>('single');
  const [slotDate, setSlotDate] = useState(defaultDate);
  const [slotTime, setSlotTime] = useState('09:00');
  const [slotEndTime, setSlotEndTime] = useState('13:00');
  const [slotFilter, setSlotFilter] = useState<SlotFilter>('all');
  const [page, setPage] = useState(1);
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
    setAttempt((v) => v + 1);
  }

  const rangeStarts = useMemo(
    () =>
      publishMode === 'range' && slotDate
        ? buildRangeStarts(slotDate, slotTime, slotEndTime)
        : [],
    [publishMode, slotDate, slotTime, slotEndTime],
  );

  const filteredSlots = useMemo(() => {
    const all = schedule?.slots ?? [];
    if (slotFilter === 'published') return all.filter((s) => s.isPublished);
    if (slotFilter === 'withdrawn') return all.filter((s) => !s.isPublished);
    return all;
  }, [schedule?.slots, slotFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredSlots.length / SLOTS_PER_PAGE));
  const safePage = Math.min(page, totalPages);
  const pageStart = (safePage - 1) * SLOTS_PER_PAGE;
  const visibleSlots = filteredSlots.slice(
    pageStart,
    pageStart + SLOTS_PER_PAGE,
  );

  const publishedCount = useMemo(
    () => (schedule?.slots ?? []).filter((s) => s.isPublished).length,
    [schedule?.slots],
  );
  const withdrawnCount = (schedule?.slots.length ?? 0) - publishedCount;

  async function publishSlot(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (mutating || !slotDate || !slotTime) return;

    const starts =
      publishMode === 'range'
        ? rangeStarts
        : [cairoSlotToUtcIso(slotDate, slotTime)];

    if (starts.length === 0) {
      setError('Choose an end time later than the start time.');
      return;
    }

    setMutating(true);
    setError('');
    setNotice('');
    try {
      await protectedRequest('/api/doctor/availability', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ starts }),
      });
      setNotice(
        starts.length === 1
          ? 'Appointment slot published and immediately available to patients.'
          : `${starts.length} half-hour slots published and immediately available to patients.`,
      );
      setPage(1);
      reload();
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      setMutating(false);
    }
  }

  async function republishSlot(startsAt: string) {
    if (mutating) return;
    setMutating(true);
    setError('');
    setNotice('');
    try {
      await protectedRequest('/api/doctor/availability', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ starts: [startsAt] }),
      });
      setNotice('Slot republished and immediately visible to patients.');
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
    <section className="dashboard-doctor-tool" aria-label="Booking availability">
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
            <div className="slot-panel-header">
              <h2>Publish available slots (Cairo time)</h2>
              <div
                className="dashboard-tabs"
                role="tablist"
                aria-label="Slot publishing mode"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={publishMode === 'single'}
                  className={
                    publishMode === 'single'
                      ? 'button primary'
                      : 'button secondary'
                  }
                  onClick={() => {
                    setPublishMode('single');
                    setError('');
                  }}
                >
                  Single slot
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={publishMode === 'range'}
                  className={
                    publishMode === 'range'
                      ? 'button primary'
                      : 'button secondary'
                  }
                  onClick={() => {
                    setPublishMode('range');
                    setError('');
                  }}
                >
                  Shift range (batch)
                </button>
              </div>
            </div>

            <form onSubmit={(e) => void publishSlot(e)} className="form-stack">
              <div className="billing-grid">
                <div>
                  <label htmlFor={dateId}>Date (Cairo)</label>
                  <input
                    id={dateId}
                    type="date"
                    required
                    min={minDate}
                    value={slotDate}
                    onChange={(event) => setSlotDate(event.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor={timeId}>
                    {publishMode === 'range'
                      ? 'From time (Cairo)'
                      : 'Start time (Cairo)'}
                  </label>
                  <select
                    id={timeId}
                    value={slotTime}
                    onChange={(event) => setSlotTime(event.target.value)}
                  >
                    {halfHourOptions.map((option) => (
                      <option key={option} value={option}>
                        {option} (Cairo)
                      </option>
                    ))}
                  </select>
                </div>
                {publishMode === 'range' && (
                  <div>
                    <label htmlFor={endTimeId}>To time (Cairo)</label>
                    <select
                      id={endTimeId}
                      value={slotEndTime}
                      onChange={(event) => setSlotEndTime(event.target.value)}
                    >
                      {halfHourOptions.map((option) => (
                        <option key={option} value={option}>
                          {option} (Cairo)
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {publishMode === 'single' && slotDate && slotTime && (
                <p className="muted-note">
                  Cairo time:{' '}
                  {appointmentTime(
                    cairoSlotToUtcIso(slotDate, slotTime),
                    CAIRO_TIMEZONE,
                    true,
                  )}
                </p>
              )}

              {publishMode === 'range' && (
                <p className="muted-note">
                  {rangeStarts.length > 0
                    ? `Will publish ${rangeStarts.length} consecutive 30-minute slots from ${slotTime} to ${slotEndTime} (Cairo time).`
                    : 'Choose an end time later than the start time to generate 30-minute slots.'}
                </p>
              )}

              {schedule.bookingLeadTimeMinutes > 0 && (
                <p className="muted-note">
                  Patients can book published slots starting at least{' '}
                  {schedule.bookingLeadTimeMinutes} minutes from now.
                </p>
              )}

              <div className="booking-actions">
                <button
                  type="submit"
                  className="button primary"
                  disabled={
                    mutating ||
                    (publishMode === 'range' && rangeStarts.length === 0)
                  }
                >
                  {mutating
                    ? 'Publishing…'
                    : publishMode === 'range'
                      ? `Publish ${rangeStarts.length} slots`
                      : 'Publish slot'}
                </button>
              </div>
            </form>
          </section>

          <section className="profile-panel">
            <div className="slot-panel-header">
              <div>
                <h2>Upcoming slots ({schedule.slots.length})</h2>
                <p className="muted-note">
                  {publishedCount} live for patients · {withdrawnCount}{' '}
                  withdrawn
                </p>
              </div>
              <div
                className="dashboard-tabs"
                role="tablist"
                aria-label="Filter upcoming slots"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={slotFilter === 'all'}
                  className={
                    slotFilter === 'all' ? 'button primary' : 'button secondary'
                  }
                  onClick={() => {
                    setSlotFilter('all');
                    setPage(1);
                  }}
                >
                  All ({schedule.slots.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={slotFilter === 'published'}
                  className={
                    slotFilter === 'published'
                      ? 'button primary'
                      : 'button secondary'
                  }
                  onClick={() => {
                    setSlotFilter('published');
                    setPage(1);
                  }}
                >
                  Published ({publishedCount})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={slotFilter === 'withdrawn'}
                  className={
                    slotFilter === 'withdrawn'
                      ? 'button primary'
                      : 'button secondary'
                  }
                  onClick={() => {
                    setSlotFilter('withdrawn');
                    setPage(1);
                  }}
                >
                  Withdrawn ({withdrawnCount})
                </button>
              </div>
            </div>

            {!filteredSlots.length ? (
              <p className="muted-note">
                No upcoming slots match this filter. Publish a slot above so
                patients can book right away.
              </p>
            ) : (
              <>
                <ul className="slot-list">
                  {visibleSlots.map((slot) => (
                    <li key={slot.id} className="slot-row">
                      <div>
                        <strong>
                          {appointmentTime(slot.startsAt, CAIRO_TIMEZONE, true)}
                        </strong>{' '}
                        <span className="status-badge">
                          {slot.isPublished ? 'Published' : 'Withdrawn'}
                        </span>
                      </div>
                      {slot.isPublished ? (
                        <button
                          type="button"
                          className="button quiet"
                          disabled={mutating}
                          onClick={() => void withdrawSlot(slot.id)}
                        >
                          Withdraw
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="button secondary"
                          disabled={mutating}
                          onClick={() => void republishSlot(slot.startsAt)}
                        >
                          Republish
                        </button>
                      )}
                    </li>
                  ))}
                </ul>

                {totalPages > 1 && (
                  <nav
                    className="slot-pagination"
                    aria-label="Doctor schedule pages"
                  >
                    <span className="muted-note">
                      Showing {pageStart + 1}–
                      {Math.min(
                        pageStart + SLOTS_PER_PAGE,
                        filteredSlots.length,
                      )}{' '}
                      of {filteredSlots.length}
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
                        onClick={() =>
                          setPage((p) => Math.min(totalPages, p + 1))
                        }
                      >
                        Next
                      </button>
                    </div>
                  </nav>
                )}
              </>
            )}
          </section>
        </div>
      )}
    </section>
  );
}
