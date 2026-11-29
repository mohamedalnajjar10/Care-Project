'use client';

import { ArrowLeft, ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { errorMessage, postAuth, RequestError } from '../lib/client-api';
import { mobilePattern, type OtpChallenge } from '../lib/contracts';
import { Brand } from './brand';

interface Challenge extends OtpChallenge {
  resendAt: number;
  expiresAt: number;
}

const countries = [
  ['+20', '+20 Egypt'],
  ['+1', '+1 US / Canada'],
  ['+44', '+44 UK'],
  ['+966', '+966 Saudi'],
  ['+971', '+971 UAE'],
  ['international', 'Other country'],
];

export function AuthForm({
  mode,
  destination,
}: {
  mode: 'sign-in' | 'sign-up';
  destination: string;
}) {
  const signingUp = mode === 'sign-up';
  const [phone, setPhone] = useState('');
  const [country, setCountry] = useState('+20');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [challenge, setChallenge] = useState<Challenge>();
  const [now, setNow] = useState(0);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState<'submit' | 'resend'>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const otp = useRef<HTMLInputElement>(null);
  const phoneInput = useRef<HTMLInputElement>(null);
  const hasChallenge = Boolean(challenge);

  useEffect(() => {
    if (!hasChallenge) return;
    otp.current?.focus();
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [hasChallenge]);

  const wait = challenge
    ? Math.max(0, Math.ceil((challenge.resendAt - now) / 1_000))
    : 0;
  const expired = Boolean(challenge && challenge.expiresAt <= now);

  function beginChallenge(data: OtpChallenge) {
    const time = Date.now();
    setNow(time);
    setChallenge({
      ...data,
      resendAt: time + data.resendInSeconds * 1_000,
      expiresAt: time + data.expiresInSeconds * 1_000,
    });
    setCode('');
  }

  async function sendCode(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const input = phone.trim().replace(/[\s().-]/g, '');
    const mobile =
      input.startsWith('+') || country === 'international'
        ? input
        : country + input.replace(/^0/, '');
    if (!mobilePattern.test(mobile)) {
      setError('Enter a valid phone number with its country code.');
      phoneInput.current?.focus();
      return;
    }
    setBusy('submit');
    setError('');
    try {
      const result = await postAuth<OtpChallenge>(
        mode,
        signingUp
          ? {
              mobile,
              fullName: fullName.trim(),
              email: email.trim() || undefined,
            }
          : { mobile },
      );
      beginChallenge(result);
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      setBusy(undefined);
    }
  }

  async function verify(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!challenge || expired || busy) return;
    setError('');
    if (!/^\d{6}$/.test(code)) {
      setError('Enter all six digits.');
      otp.current?.focus();
      return;
    }
    setBusy('submit');
    try {
      await postAuth('verify-otp', {
        mobile: challenge.mobile,
        purpose: challenge.purpose,
        code,
      });
      location.replace(destination);
    } catch (problem) {
      setError(
        problem instanceof RequestError && problem.message === 'Invalid OTP'
          ? 'That code is incorrect. Check it and try again.'
          : errorMessage(problem),
      );
      otp.current?.focus();
      setBusy(undefined);
    }
  }

  async function resend() {
    if (!challenge || wait || busy) return;
    setBusy('resend');
    setError('');
    setNotice('');
    try {
      const result = await postAuth<OtpChallenge>('resend-otp', {
        mobile: challenge.mobile,
        purpose: challenge.purpose,
      });
      beginChallenge(result);
      setNotice('A new verification code was sent.');
      otp.current?.focus();
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      setBusy(undefined);
    }
  }

  function editPhone() {
    setChallenge(undefined);
    setCode('');
    setError('');
    setNotice('');
    requestAnimationFrame(() => phoneInput.current?.focus());
  }

  return (
    <main id="main" className="auth-shell">
      <div className="auth-wave" aria-hidden="true" />
      <div className="auth-brand">
        <Brand />
      </div>
      <section className="auth-panel" aria-labelledby="auth-title">
        {challenge ? (
          <>
            <h1 id="auth-title">Code verification</h1>
            <p className="auth-description">
              Enter the six-digit code sent to{' '}
              <strong>{challenge.mobile}</strong>.
            </p>
            <form
              onSubmit={verify}
              className="auth-form"
              noValidate
              aria-busy={!!busy}
            >
              <label className="sr-only" htmlFor="code">
                Verification code
              </label>
              <div className="otp-entry" data-invalid={!!error}>
                <input
                  id="code"
                  ref={otp}
                  value={code}
                  onChange={(e) => {
                    setCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                    setError('');
                  }}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  required
                  spellCheck={false}
                  aria-invalid={!!error}
                  aria-describedby={error ? 'auth-error' : undefined}
                />
                <div className="otp-cells" aria-hidden="true">
                  {Array.from({ length: 6 }, (_, index) => (
                    <span
                      key={index}
                      data-current={index === Math.min(code.length, 5)}
                    >
                      {code[index] || ''}
                    </span>
                  ))}
                </div>
              </div>
              {expired && (
                <p className="field-error" role="status">
                  This code expired. Request a new one to continue.
                </p>
              )}
              {error && (
                <p className="field-error" id="auth-error" role="alert">
                  {error}
                </p>
              )}
              {notice && (
                <p className="field-notice" role="status">
                  {notice}
                </p>
              )}
              <button
                className="button primary wide"
                type="submit"
                disabled={!!busy || expired}
              >
                {busy === 'submit' ? 'Verifying…' : 'Verify code'}{' '}
                <ArrowRight size={17} aria-hidden="true" />
              </button>
            </form>
            <div className="auth-actions">
              <button
                className="text-button"
                type="button"
                onClick={editPhone}
                disabled={!!busy}
              >
                <ArrowLeft size={15} aria-hidden="true" /> Change number
              </button>
              <button
                className="text-button"
                type="button"
                onClick={resend}
                disabled={!!wait || !!busy}
              >
                {busy === 'resend'
                  ? 'Sending…'
                  : wait
                    ? `Resend in ${wait}s`
                    : 'Resend code'}
              </button>
            </div>
          </>
        ) : (
          <>
            <h1 id="auth-title">{signingUp ? 'Sign up' : 'Sign in'}</h1>
            <p className="auth-description">
              {signingUp
                ? 'Create your Cure account to find doctors.'
                : 'Enter your phone number to get a verification code.'}
            </p>
            <form onSubmit={sendCode} className="auth-form" aria-busy={!!busy}>
              {signingUp && (
                <>
                  <label className="field">
                    Full name
                    <input
                      name="fullName"
                      autoComplete="name"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      minLength={2}
                      maxLength={100}
                      required
                      placeholder="Full name"
                    />
                  </label>
                  <label className="field">
                    Email <span className="optional">(optional)</span>
                    <input
                      name="email"
                      type="email"
                      autoComplete="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      maxLength={254}
                      placeholder="you@example.com"
                    />
                  </label>
                </>
              )}
              <label className="field-label" htmlFor="phone">
                Phone number
              </label>
              <div className="phone-field">
                <select
                  value={country}
                  onChange={(e) => setCountry(e.target.value)}
                  aria-label="Country code"
                >
                  {countries.map(([prefix, name]) => (
                    <option key={prefix} value={prefix}>
                      {name}
                    </option>
                  ))}
                </select>
                <input
                  id="phone"
                  ref={phoneInput}
                  type="tel"
                  inputMode="tel"
                  value={phone}
                  onChange={(e) => {
                    const value = e.target.value;
                    setPhone(value);
                    if (value.startsWith('+')) {
                      const match = countries.find(([prefix]) =>
                        value.startsWith(prefix),
                      );
                      setCountry(match?.[0] ?? 'international');
                    }
                    setError('');
                  }}
                  autoComplete="tel-national"
                  maxLength={24}
                  placeholder="Enter your number"
                  required
                  aria-invalid={!!error}
                  aria-describedby={error ? 'auth-error' : undefined}
                />
              </div>
              {error && (
                <p className="field-error" id="auth-error" role="alert">
                  {error}
                </p>
              )}
              <button
                className="button primary wide"
                type="submit"
                disabled={!!busy}
              >
                {busy ? 'Sending code…' : 'Send verification code'}{' '}
                <ArrowRight size={17} aria-hidden="true" />
              </button>
            </form>
            <p className="auth-switch">
              {signingUp ? 'Already have an account?' : 'New to Cure?'}{' '}
              <Link
                href={`/${signingUp ? 'sign-in' : 'sign-up'}?next=${encodeURIComponent(destination)}`}
              >
                {signingUp ? 'Sign in' : 'Create an account'}
              </Link>
            </p>
          </>
        )}
      </section>
    </main>
  );
}
