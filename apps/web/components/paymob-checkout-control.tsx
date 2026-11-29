'use client';

import { useId, useState, type FormEvent } from 'react';
import { bookingRequest } from '../lib/booking';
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
  label = 'Pay now',
  onRefresh,
}: {
  appointmentId: string;
  label?: string;
  onRefresh?: () => void;
}) {
  const nameId = useId();
  const emailId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [needsBilling, setNeedsBilling] = useState(false);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');

  async function startCheckout() {
    if (busy) return;
    setBusy(true);
    setError('');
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
    if (busy) return;
    const trimmedName = fullName.trim();
    const trimmedEmail = email.trim();
    if (trimmedName.length < 2 || !trimmedEmail.includes('@')) {
      setError('Enter your full name and a valid email address for checkout.');
      return;
    }
    setBusy(true);
    setError('');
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
      setError(errorMessage(problem));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="checkout-control">
      <button
        type="button"
        className="button primary"
        disabled={busy}
        onClick={() => void startCheckout()}
      >
        {busy ? 'Opening checkout…' : label}
      </button>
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
