import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import {
  AccountDetailsForm,
  ProfessionalProfileForm,
  RetryOperations,
} from '../../../components/operation-forms';
import type { Page, Specialty } from '../../../lib/contracts';
import type { ProfessionalProfile } from '../../../lib/operations';
import { operationsSession } from '../../../lib/operations-server';
import { bearer, upstream } from '../../../lib/server-api';

export const metadata: Metadata = { title: 'My profile' };

async function loadSpecialties(token: string) {
  const specialties: Specialty[] = [];
  let totalPages = 1;
  for (let page = 1; page <= totalPages; page += 1) {
    const response = await upstream(`/specialties?limit=100&page=${page}`, {
      headers: bearer(token),
    });
    if (!response.ok) return null;
    const result = (await response.json()) as Page<Specialty>;
    specialties.push(...result.data);
    totalPages = result.meta.totalPages;
  }
  return specialties;
}

async function DoctorEditor({ token }: { token: string }) {
  const [response, specialties] = await Promise.all([
    upstream('/doctors/me', { headers: bearer(token) }),
    loadSpecialties(token),
  ]);
  let content;
  if ((!response.ok && response.status !== 404) || !specialties) {
    content = (
      <>
        <p role="alert">Could not load your professional profile.</p>
        <RetryOperations />
      </>
    );
  } else if (!specialties.length) {
    content = (
      <p>
        No specialties are available. Contact a Cure administrator to add one.
      </p>
    );
  } else {
    const profile = response.ok
      ? ((await response.json()) as ProfessionalProfile)
      : null;
    content = (
      <ProfessionalProfileForm profile={profile} specialties={specialties} />
    );
  }
  return (
    <section className="profile-panel" aria-labelledby="professional-profile">
      <h2 id="professional-profile">Professional profile</h2>
      {content}
    </section>
  );
}

export default async function ProfilePage() {
  const access = await operationsSession();
  if (access.response) {
    if (access.response.status === 401) redirect('/sign-in?next=%2Fprofile');
    return (
      <main id="main" className="shell directory operations">
        <h1>My profile</h1>
        <div className="state-panel">
          <p role="alert">Could not load your profile.</p>
          <RetryOperations />
        </div>
      </main>
    );
  }
  const { profile, token } = access;
  return (
    <main id="main" className="shell directory operations">
      <h1>My profile</h1>
      <section className="profile-panel" aria-labelledby="account-details">
        <h2 id="account-details">Account details</h2>
        <dl className="billing-grid">
          <div>
            <dt>Mobile number</dt>
            <dd>{profile.mobile ?? 'Not set'}</dd>
          </div>
          <div>
            <dt>Account role</dt>
            <dd>{profile.role}</dd>
          </div>
        </dl>
        <AccountDetailsForm fullName={profile.fullName} email={profile.email} />
      </section>
      {profile.role === 'DOCTOR' && <DoctorEditor token={token} />}
    </main>
  );
}
