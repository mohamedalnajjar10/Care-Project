'use client';

import Link from 'next/link';
import { useEffect, useId, useState } from 'react';
import type { Settlement } from '../lib/booking';
import {
  errorMessage,
  protectedRequest,
  RequestError,
} from '../lib/client-api';
import type { Page } from '../lib/contracts';

export function DoctorSettlements({ restricted }: { restricted: boolean }) {
  const statusId = useId();
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Page<Settlement>>();
  const [error, setError] = useState('');
  const [accessDenied, setAccessDenied] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (restricted) return;
    const controller = new AbortController();
    const query = new URLSearchParams({
      page: String(page),
      limit: '10',
    });
    if (status) query.set('status', status);
    protectedRequest<Page<Settlement>>(`/api/doctor/settlements?${query}`, {
      signal: controller.signal,
    })
      .then(setData)
      .catch((problem: unknown) => {
        if (controller.signal.aborted) return;
        if (problem instanceof RequestError && problem.status === 403) {
          setAccessDenied(true);
          return;
        }
        setError(errorMessage(problem));
      });
    return () => controller.abort();
  }, [restricted, page, status, attempt]);

  function retry() {
    setError('');
    setData(undefined);
    setAttempt((v) => v + 1);
  }

  return (
    <main id="main" className="shell directory">
      <h1>Monthly settlements &amp; 3% fee ledger</h1>
      <p className="muted-note">
        Cure retains a flat 3% commission on retained consultation payments.
        Refunds automatically offset the active period before payout approval.
      </p>

      <div className="profile-panel booking-actions">
        <label htmlFor={statusId}>Filter by status</label>
        <select
          id={statusId}
          value={status}
          onChange={(event) => {
            setStatus(event.target.value);
            setPage(1);
            setData(undefined);
          }}
        >
          <option value="">All periods</option>
          <option value="DRAFT">Draft</option>
          <option value="APPROVED">Approved</option>
          <option value="PAID">Paid</option>
        </select>
      </div>

      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      {restricted || accessDenied ? (
        <div className="state-panel">
          <h2>Settlements are available to doctor accounts</h2>
          <Link href="/doctors">Back to doctors</Link>
        </div>
      ) : !data ? (
        error ? (
          <button type="button" className="button secondary" onClick={retry}>
            Try again
          </button>
        ) : (
          <p role="status">Loading settlements…</p>
        )
      ) : !data.data.length ? (
        <div className="state-panel">
          <h2>No settlements recorded</h2>
          <p>
            Captured consultation payments and 3% fee ledger entries appear here
            automatically.
          </p>
        </div>
      ) : (
        <div className="appointment-list">
          {data.data.map((settlement) => (
            <article key={settlement.id} className="profile-panel">
              <h2>
                {settlement.periodYear}-
                {String(settlement.periodMonth).padStart(2, '0')} (
                {settlement.currency})
              </h2>
              <p className="badge-row">
                <span className="status-badge">{settlement.status}</span>
                {settlement.payoutReference && (
                  <span className="fee-chip">
                    Ref: {settlement.payoutReference}
                  </span>
                )}
              </p>
              <dl className="billing-grid">
                <div>
                  <dt>Gross captured</dt>
                  <dd>
                    {settlement.grossAmount} {settlement.currency}
                  </dd>
                </div>
                <div>
                  <dt>Refunded</dt>
                  <dd>
                    {settlement.refundedAmount} {settlement.currency}
                  </dd>
                </div>
                <div>
                  <dt>Retained revenue</dt>
                  <dd>
                    {settlement.retainedAmount} {settlement.currency}
                  </dd>
                </div>
                <div>
                  <dt>Cure platform fee (3%)</dt>
                  <dd>
                    {settlement.platformFeeAmount} {settlement.currency}
                  </dd>
                </div>
                <div>
                  <dt>Net doctor payout</dt>
                  <dd>
                    <strong>
                      {settlement.netPayoutAmount} {settlement.currency}
                    </strong>
                  </dd>
                </div>
              </dl>
              {settlement.entries.length > 0 && (
                <>
                  <h3>Ledger entries</h3>
                  <ul className="ledger-list">
                    {settlement.entries.map((entry) => (
                      <li key={entry.id} className="slot-row">
                        <span>
                          <strong>{entry.entryType}</strong> · Retained delta{' '}
                          {entry.retainedDeltaAmount} {entry.currency} · Fee{' '}
                          {entry.feeDeltaAmount} {entry.currency} · Net{' '}
                          {entry.netDeltaAmount} {entry.currency}
                        </span>
                        <time dateTime={entry.occurredAt}>
                          {new Intl.DateTimeFormat('en', {
                            dateStyle: 'medium',
                            timeStyle: 'short',
                            timeZone: 'Africa/Cairo',
                          }).format(new Date(entry.occurredAt))}
                        </time>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </article>
          ))}
          <nav className="booking-actions" aria-label="Settlement pages">
            {page > 1 && (
              <button
                type="button"
                className="button secondary"
                onClick={() => {
                  setData(undefined);
                  setPage((p) => p - 1);
                }}
              >
                Previous page
              </button>
            )}
            {page < data.meta.totalPages && (
              <button
                type="button"
                className="button secondary"
                onClick={() => {
                  setData(undefined);
                  setPage((p) => p + 1);
                }}
              >
                Next page
              </button>
            )}
          </nav>
        </div>
      )}
    </main>
  );
}
