'use client';

import { Bookmark } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { directoryRequest, errorMessage } from '../lib/client-api';
import type { DoctorCard } from '../lib/contracts';
import { DoctorTile } from './doctor-card';

type FavoriteDoctor = Pick<
  DoctorCard,
  'id' | 'fullName' | 'avatar' | 'specialty' | 'hospitalName' | 'rating'
>;

export function Favorites() {
  const [doctors, setDoctors] = useState<FavoriteDoctor[]>();
  const [failure, setFailure] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    directoryRequest<FavoriteDoctor[]>('/favorites', {
      signal: controller.signal,
    })
      .then(setDoctors)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setFailure(errorMessage(error));
      });
    return () => controller.abort();
  }, [attempt]);

  return (
    <main id="main" className="shell directory">
      <section className="directory-intro">
        <div>
          <h1>Saved doctors</h1>
          <p>Find the doctor profiles you’ve saved.</p>
        </div>
        <div className="intro-art" aria-hidden="true">
          <Bookmark size={67} strokeWidth={1.05} />
        </div>
      </section>
      {failure ? (
        <div className="state-panel" role="alert">
          <h2>We couldn’t load your saved doctors</h2>
          <p>{failure}</p>
          <button
            className="button secondary"
            type="button"
            onClick={() => {
              setFailure('');
              setAttempt((value) => value + 1);
            }}
          >
            Try again
          </button>
        </div>
      ) : !doctors ? (
        <div className="state-panel" role="status">
          Loading saved doctors…
        </div>
      ) : doctors.length ? (
        <div className="doctor-grid">
          {doctors.map((doctor) => (
            <DoctorTile key={doctor.id} doctor={doctor} from="/favorites" />
          ))}
        </div>
      ) : (
        <div className="state-panel">
          <Bookmark size={28} aria-hidden="true" />
          <h2>No saved doctors yet</h2>
          <p>Save a doctor from their profile to find them here later.</p>
          <Link className="button primary" href="/doctors">
            Find doctors
          </Link>
        </div>
      )}
    </main>
  );
}
