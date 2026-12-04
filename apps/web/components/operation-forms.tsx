'use client';

import { useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { errorMessage, protectedRequest } from '../lib/client-api';
import {
  calendarMonths,
  type ManagedUser,
  type ProfessionalProfile,
} from '../lib/operations';
import type { Specialty } from '../lib/contracts';

function useOperation() {
  const router = useRouter();
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: 'error' | 'success';
    message: string;
  }>();

  async function save<T>(
    path: string,
    method: 'POST' | 'PATCH' | 'DELETE',
    body: object | undefined,
    message: string | ((result: T) => string),
  ) {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    setFeedback(undefined);
    try {
      const result = await protectedRequest<T>(path, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      setFeedback({
        type: 'success',
        message: typeof message === 'function' ? message(result) : message,
      });
      router.refresh();
      return true;
    } catch (error) {
      setFeedback({ type: 'error', message: errorMessage(error) });
      return false;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return { busy, feedback, save, clear: () => setFeedback(undefined) };
}

function OperationFeedback({
  feedback,
}: {
  feedback: ReturnType<typeof useOperation>['feedback'];
}) {
  if (!feedback) return null;
  const failed = feedback.type === 'error';
  return (
    <p
      className={failed ? 'field-error' : 'field-notice'}
      role={failed ? 'alert' : 'status'}
    >
      {feedback.message}
    </p>
  );
}

export function RetryOperations() {
  const router = useRouter();
  return (
    <button
      className="button secondary"
      type="button"
      onClick={() => router.refresh()}
    >
      Try again
    </button>
  );
}

export function CloseSettlementMonth({
  year,
  month,
}: {
  year: number;
  month: number;
}) {
  const operation = useOperation();
  function close(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const selectedYear = Number(data.get('year'));
    const selectedMonth = Number(data.get('month'));
    if (
      !window.confirm(
        `Approve every draft settlement for ${calendarMonths[selectedMonth - 1]} ${selectedYear}?`,
      )
    )
      return;
    void operation.save<{ approvedCount: number }>(
      '/api/admin/settlements/close-month',
      'POST',
      { year: selectedYear, month: selectedMonth },
      ({ approvedCount }) =>
        approvedCount === 0
          ? 'No draft settlements to approve for this month.'
          : `Approved ${approvedCount} ${approvedCount === 1 ? 'settlement' : 'settlements'}.`,
    );
  }
  return (
    <form
      className="booking-form"
      onSubmit={close}
      onChange={operation.clear}
      aria-busy={operation.busy}
    >
      <div className="operations-fields">
        <label className="field">
          Closing year
          <input
            type="number"
            name="year"
            defaultValue={year}
            required
            min={2024}
            max={2100}
          />
        </label>
        <div className="field">
          <label htmlFor="closing-month">Closing month</label>
          <select id="closing-month" name="month" defaultValue={month}>
            {calendarMonths.map((name, index) => (
              <option key={name} value={index + 1}>
                {name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="booking-actions">
        <button className="button primary" disabled={operation.busy}>
          {operation.busy ? 'Approving…' : 'Close month'}
        </button>
      </div>
      <OperationFeedback feedback={operation.feedback} />
    </form>
  );
}

export function RecordSettlementPayout({ id }: { id: string }) {
  const operation = useOperation();
  function record(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const reference = String(data.get('reference') ?? '').trim();
    if (
      !window.confirm(
        'Record this settlement as paid using the transfer reference provided?',
      )
    )
      return;
    void operation.save(
      `/api/admin/settlements/${id}/mark-paid`,
      'POST',
      { payoutReference: reference },
      'Payout recorded.',
    );
  }
  return (
    <form
      className="booking-form operations-payout"
      onSubmit={record}
      onChange={operation.clear}
      aria-busy={operation.busy}
    >
      <label className="field">
        Payout reference
        <input name="reference" required minLength={3} maxLength={128} />
      </label>
      <div className="booking-actions">
        <button className="button primary" disabled={operation.busy}>
          {operation.busy ? 'Recording…' : 'Record payout'}
        </button>
      </div>
      <OperationFeedback feedback={operation.feedback} />
    </form>
  );
}

export function ManageUserStatus({
  user,
  currentUserId,
}: {
  user: ManagedUser;
  currentUserId: string;
}) {
  const operation = useOperation();
  if (user.id === currentUserId)
    return <span className="muted-note">Your account</span>;
  function toggle() {
    if (
      user.isActive &&
      !window.confirm(`Deactivate ${user.fullName}'s account?`)
    )
      return;
    void operation.save(
      `/api/admin/users/${user.id}`,
      'PATCH',
      { isActive: !user.isActive },
      user.isActive ? 'Account deactivated.' : 'Account activated.',
    );
  }
  return (
    <div>
      <button
        type="button"
        className="button secondary"
        onClick={toggle}
        disabled={operation.busy}
      >
        {operation.busy
          ? 'Updating…'
          : user.isActive
            ? 'Deactivate account'
            : 'Activate account'}
      </button>
      <OperationFeedback feedback={operation.feedback} />
    </div>
  );
}

export function SpecialtyEditor({ specialty }: { specialty?: Specialty }) {
  const operation = useOperation();
  const url = specialty
    ? `/api/admin/specialties/${specialty.id}`
    : '/api/admin/specialties';
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const name = String(new FormData(form).get('name') ?? '').trim();
    const saved = await operation.save(
      url,
      specialty ? 'PATCH' : 'POST',
      { name },
      specialty ? 'Specialty updated.' : 'Specialty added.',
    );
    if (saved && !specialty) form.reset();
  }
  function remove() {
    if (!specialty || !window.confirm(`Delete ${specialty.name}?`)) return;
    void operation.save(url, 'DELETE', undefined, 'Specialty deleted.');
  }
  return (
    <form
      className="booking-form"
      onSubmit={submit}
      onChange={operation.clear}
      aria-busy={operation.busy}
    >
      <label className="field">
        Specialty name
        <input
          name="name"
          defaultValue={specialty?.name}
          required
          maxLength={191}
        />
      </label>
      <div className="booking-actions">
        <button className="button primary" disabled={operation.busy}>
          {operation.busy
            ? 'Working…'
            : specialty
              ? 'Save specialty'
              : 'Add specialty'}
        </button>
        {specialty && (
          <button
            type="button"
            className="button secondary"
            onClick={remove}
            disabled={operation.busy}
          >
            Delete specialty
          </button>
        )}
      </div>
      <OperationFeedback feedback={operation.feedback} />
    </form>
  );
}

export function ReindexDirectory() {
  const operation = useOperation();
  return (
    <>
      <button
        type="button"
        className="button secondary"
        disabled={operation.busy}
        onClick={() => {
          void operation.save(
            '/api/admin/specialties/reindex',
            'POST',
            undefined,
            'Directory index rebuilt.',
          );
        }}
      >
        {operation.busy ? 'Rebuilding index…' : 'Rebuild directory index'}
      </button>
      <OperationFeedback feedback={operation.feedback} />
    </>
  );
}

export function AccountDetailsForm({
  fullName,
  email,
}: {
  fullName: string;
  email: string | null;
}) {
  const operation = useOperation();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const enteredEmail = String(data.get('email') ?? '').trim();
    void operation.save(
      '/api/profile',
      'PATCH',
      {
        fullName: String(data.get('fullName') ?? '').trim(),
        email: enteredEmail || null,
      },
      'Account details saved.',
    );
  }
  return (
    <form
      className="booking-form"
      onSubmit={submit}
      onChange={operation.clear}
      aria-busy={operation.busy}
    >
      <div className="operations-fields">
        <label className="field">
          Full name
          <input
            name="fullName"
            autoComplete="name"
            defaultValue={fullName}
            required
            minLength={2}
            maxLength={100}
          />
        </label>
        <label className="field">
          Email address
          <input
            name="email"
            type="email"
            autoComplete="email"
            defaultValue={email ?? ''}
            maxLength={191}
          />
        </label>
      </div>
      <div className="booking-actions">
        <button className="button primary" disabled={operation.busy}>
          {operation.busy ? 'Saving…' : 'Save account details'}
        </button>
      </div>
      <OperationFeedback feedback={operation.feedback} />
    </form>
  );
}

export function ProfessionalProfileForm({
  profile,
  specialties,
}: {
  profile: ProfessionalProfile | null;
  specialties: Specialty[];
}) {
  const operation = useOperation();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void operation.save(
      '/api/profile/doctor',
      profile ? 'PATCH' : 'POST',
      {
        specialtyId: data.get('specialtyId'),
        hospitalName: data.get('hospitalName'),
        workingHours: data.get('workingHours'),
        experience: Number(data.get('experience')),
        consultationFee: Number(data.get('consultationFee')),
        about: data.get('about'),
      },
      'Professional profile saved.',
    );
  }
  return (
    <form
      className="booking-form"
      onSubmit={submit}
      onChange={operation.clear}
      aria-busy={operation.busy}
    >
      <div className="operations-fields">
        <div className="field">
          <label htmlFor="doctor-specialty">Specialty</label>
          <select
            id="doctor-specialty"
            name="specialtyId"
            defaultValue={profile?.specialtyId ?? ''}
            required
          >
            <option value="" disabled>
              Select a specialty
            </option>
            {specialties.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </div>
        <label className="field">
          Clinic or hospital
          <input
            name="hospitalName"
            defaultValue={profile?.hospitalName ?? ''}
            required
            maxLength={255}
          />
        </label>
        <label className="field">
          Working hours
          <input
            name="workingHours"
            defaultValue={profile?.workingHours ?? ''}
            required
            maxLength={100}
          />
        </label>
        <label className="field">
          Years of experience
          <input
            name="experience"
            type="number"
            defaultValue={profile?.experience ?? 0}
            min={0}
            max={2147483647}
            step={1}
            required
          />
        </label>
        <label className="field">
          Consultation fee (EGP)
          <input
            name="consultationFee"
            type="number"
            defaultValue={profile?.consultationFee ?? ''}
            min={0}
            max={99_999_999.99}
            step="0.01"
            required
          />
        </label>
      </div>
      <label className="field">
        About your practice
        <textarea
          name="about"
          defaultValue={profile?.about ?? ''}
          rows={4}
          maxLength={10_000}
        />
      </label>
      <div className="booking-actions">
        <button
          className="button primary"
          disabled={operation.busy || specialties.length === 0}
        >
          {operation.busy
            ? 'Saving…'
            : profile
              ? 'Save professional profile'
              : 'Create professional profile'}
        </button>
      </div>
      <OperationFeedback feedback={operation.feedback} />
    </form>
  );
}
