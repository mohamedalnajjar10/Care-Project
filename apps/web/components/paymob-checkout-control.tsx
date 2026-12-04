'use client';

import { useId, useState, type FormEvent } from 'react';
import { bookingRequest, type PaymobVerifyResult } from '../lib/booking';
import {
  errorMessage,
  protectedRequest,
  RequestError,
} from '../lib/client-api';

interface ProfileSnapshot {
  id: string;
  fullName: string;
  email: string | null;
}

export function PaymobCheckoutControl({
  appointmentId,
  label,
  processing = false,
  onRefresh,
  onVerified,
}: {
  appointmentId: string;
  label?: string;
  processing?: boolean;
  onRefresh?: () => void;
  onVerified?: (result: PaymobVerifyResult) => void;
}) {
  const nameId = useId();
  const emailId = useId();
  const [busy, setBusy] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [statusNote, setStatusNote] = useState('');
  const [error, setError] = useState('');
  const [needsBilling, setNeedsBilling] = useState(false);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');

  const buttonLabel = label ?? (processing ? 'Resume payment' : 'Pay now');

  async function verifyPayment() {
    if (busy || verifying) return;
    setVerifying(true);
    setError('');
    setStatusNote('');
    try {
      const result = await bookingRequest<PaymobVerifyResult>('/verify-payment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appointmentId }),
      });
      if (result.status === 'confirmed') {
        onVerified?.(result);
        onRefresh?.();
      } else if (result.status === 'refund_pending') {
        onVerified?.(result);
        onRefresh?.();
      } else if (result.status === 'failed') {
        setError('Payment was declined or cancelled by Paymob. You can retry before the hold expires.');
      } else {
        setStatusNote('Payment has not been completed at Paymob yet. Resume checkout to finish paying.');
      }
    } catch (problem: unknown) {
      setError(errorMessage(problem));
    } finally {
      setVerifying(false);
    }
  }

  function handleClosedCheckout(problem: unknown): boolean {
    if (!(problem instanceof RequestError)) return false;
    if (problem.code === 'ALREADY_PAID') {
      onVerified?.({ status: 'confirmed', appointmentId });
    } else if (problem.code === 'PAYMENT_REFUND_PENDING') {
      setStatusNote(problem.message);
      onVerified?.({ status: 'refund_pending', appointmentId });
    } else if (problem.code === 'PAYMENT_CHECKOUT_CLOSED') {
      setError(problem.message);
    } else {
      return false;
    }
    onRefresh?.();
    return true;
  }

  async function startCheckout() {
    if (busy || verifying) return;
    setBusy(true);
    setError('');
    setStatusNote('');
    try {
      const response = await bookingRequest<{ checkoutUrl: string }>(
        `/${appointmentId}/payment`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        },
      );
      const parsed = new URL(response.checkoutUrl);
      if (parsed.protocol !== 'https:') {
        throw new Error('Unsafe checkout URL returned by payment provider.');
      }
      window.location.assign(parsed.toString());
    } catch (problem: unknown) {
      if (handleClosedCheckout(problem)) return;
      if (problem instanceof RequestError) {
        if (problem.code === 'PAYMENT_BILLING_DETAILS_REQUIRED') {
          try {
            const profile =
              await protectedRequest<ProfileSnapshot>('/api/profile');
            setFullName((current) => current || profile.fullName || '');
            setEmail((current) => current || profile.email || '');
          } catch {
            // Allow manual entry even if profile prefill fails.
          }
          setNeedsBilling(true);
          setError('');
          return;
        }
        if (problem.code === 'CHECKOUT_IN_PROGRESS') {
          onRefresh?.();
        }
      }
      setError(errorMessage(problem));
    } finally {
      setBusy(false);
    }
  }

  async function saveBillingAndPay(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || verifying) return;
    const trimmedName = fullName.trim();
    const trimmedEmail = email.trim();
    if (trimmedName.length < 2 || !trimmedEmail.includes('@')) {
      setError('Enter your full name and a valid email address for checkout.');
      return;
    }
    setBusy(true);
    setError('');
    setStatusNote('');
    try {
      await protectedRequest('/api/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: trimmedName,
          email: trimmedEmail,
        }),
      });
      setNeedsBilling(false);
      const response = await bookingRequest<{ checkoutUrl: string }>(
        `/${appointmentId}/payment`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        },
      );
      const parsed = new URL(response.checkoutUrl);
      if (parsed.protocol !== 'https:') {
        throw new Error('Unsafe checkout URL returned by payment provider.');
      }
      window.location.assign(parsed.toString());
    } catch (problem: unknown) {
      if (handleClosedCheckout(problem)) return;
      setError(errorMessage(problem));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="checkout-control">
      <div className="booking-actions">
        <button
          type="button"
          className="button primary"
          disabled={busy || verifying}
          onClick={() => void startCheckout()}
        >
          {busy ? 'Opening checkout…' : buttonLabel}
        </button>
        {processing && (
          <button
            type="button"
            className="button secondary"
            disabled={busy || verifying}
            onClick={() => void verifyPayment()}
          >
            {verifying ? 'Checking Paymob…' : 'Verify payment'}
          </button>
        )}
      </div>
      {statusNote && (
        <p className="muted-note" role="status">
          {statusNote}
        </p>
      )}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      {needsBilling && (
        <form
          onSubmit={(event) => void saveBillingAndPay(event)}
          className="billing-form"
          aria-label="Billing details for Paymob checkout"
        >
          <p>
            Paymob requires your full name and email address to issue a payment
            receipt.
          </p>
          <div className="billing-grid">
            <div>
              <label htmlFor={nameId}>Full name</label>
              <input
                id={nameId}
                name="fullName"
                type="text"
                required
                minLength={2}
                value={fullName}
                onChange={(event) => setFullName(event.target.value)}
                aria-invalid={Boolean(error)}
              />
            </div>
            <div>
              <label htmlFor={emailId}>Email address</label>
              <input
                id={emailId}
                name="email"
                type="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                aria-invalid={Boolean(error)}
              />
            </div>
          </div>
          <div className="booking-actions">
            <button type="submit" className="button primary" disabled={busy}>
              {busy ? 'Saving…' : 'Save & continue to Paymob'}
            </button>
            <button
              type="button"
              className="button quiet"
              disabled={busy}
              onClick={() => {
                setNeedsBilling(false);
                setError('');
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
