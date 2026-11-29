'use client';

import { BookingSlots } from './booking-slots';

import {
  ArrowLeft,
  Bookmark,
  BriefcaseMedical,
  Clock3,
  MapPin,
  Star,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import {
  directoryRequest,
  errorMessage,
  RequestError,
} from '../lib/client-api';
import type { DoctorDetail, Page, Review } from '../lib/contracts';
import { Avatar, feeLabel } from './doctor-card';

export function DoctorProfile({
  id,
  back,
  canBook,
}: {
  id: string;
  back: string;
  canBook: boolean;
}) {
  const [doctor, setDoctor] = useState<DoctorDetail>();
  const [reviews, setReviews] = useState<Review[]>();
  const [failure, setFailure] = useState<RequestError | Error>();
  const [reviewFailure, setReviewFailure] = useState(false);
  const [favoriteFailure, setFavoriteFailure] = useState('');
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    directoryRequest<DoctorDetail>(`/${id}`, options)
      .then((result) => {
        setDoctor(result);
        return directoryRequest<Page<Review>>(`/${id}/reviews`, options)
          .then((response) => setReviews(response.data))
          .catch(() => {
            if (!controller.signal.aborted) setReviewFailure(true);
          });
      })
      .catch((problem: unknown) => {
        if (!controller.signal.aborted)
          setFailure(problem instanceof Error ? problem : new Error());
      });
    return () => controller.abort();
  }, [id, attempt]);

  function retry() {
    setFailure(undefined);
    setReviewFailure(false);
    setReviews(undefined);
    setAttempt((value) => value + 1);
  }

  async function save() {
    if (saving || !doctor) return;
    setSaving(true);
    setFavoriteFailure('');
    try {
      const result = await directoryRequest<{ isFavorite: boolean }>(
        `/${id}/favorite`,
        { method: doctor.isFavorite ? 'DELETE' : 'PUT' },
      );
      setDoctor(
        (current) => current && { ...current, isFavorite: result.isFavorite },
      );
    } catch (problem) {
      setFavoriteFailure(errorMessage(problem));
    } finally {
      setSaving(false);
    }
  }

  const missing = failure instanceof RequestError && failure.status === 404;
  return (
    <main id="main" className="shell profile">
      <Link href={back} className="back-link">
        <ArrowLeft size={17} aria-hidden="true" />{' '}
        {back === '/favorites' ? 'Back to saved doctors' : 'Back to doctors'}
      </Link>
      {failure ? (
        <section className="state-panel" role="alert">
          <h1>
            {missing
              ? 'Doctor profile not found'
              : 'We couldn’t load this profile'}
          </h1>
          <p>
            {missing
              ? 'This profile may no longer be listed in the directory.'
              : errorMessage(failure)}
          </p>
          {missing ? (
            <Link className="button secondary" href="/doctors">
              Find doctors
            </Link>
          ) : (
            <button className="button secondary" onClick={retry}>
              Try again
            </button>
          )}
        </section>
      ) : !doctor ? (
        <div className="skeleton profile-loading" role="status">
          <span className="sr-only">Loading doctor profile…</span>
        </div>
      ) : (
        <>
          <section className="profile-heading" aria-labelledby="doctor-name">
            <div className="profile-person">
              <Avatar name={doctor.fullName} source={doctor.avatar} />
              <div>
                <p className="specialty-label">{doctor.specialty}</p>
                <h1 id="doctor-name">{doctor.fullName}</h1>
                <p className="doctor-location">
                  <MapPin size={17} aria-hidden="true" /> {doctor.hospitalName}
                </p>
              </div>
            </div>
            <div className="profile-save">
              <button
                className="button secondary"
                type="button"
                aria-pressed={doctor.isFavorite}
                aria-label="Save doctor"
                disabled={saving}
                onClick={save}
              >
                <Bookmark
                  size={18}
                  fill={doctor.isFavorite ? 'currentColor' : 'none'}
                  aria-hidden="true"
                />{' '}
                {saving
                  ? 'Updating…'
                  : doctor.isFavorite
                    ? 'Saved'
                    : 'Save doctor'}
              </button>
              {favoriteFailure && (
                <p className="field-error" role="alert">
                  {favoriteFailure}
                </p>
              )}
            </div>
          </section>

          <div className="profile-grid">
            {canBook && <BookingSlots doctorId={doctor.id} />}
            <div className="profile-main">
              <section className="profile-panel">
                <h2>About the doctor</h2>
                <p className="about">
                  {doctor.about || 'A biography has not been provided yet.'}
                </p>
              </section>
              <section className="profile-panel">
                <h2>Reviews and rating</h2>
                <p className="profile-rating">
                  <Star size={20} aria-hidden="true" />
                  <strong>
                    {doctor.rating > 0
                      ? `${doctor.rating.toFixed(1)} / 5`
                      : 'New'}
                  </strong>
                  <span>
                    {doctor.reviewsCount}{' '}
                    {doctor.reviewsCount === 1 ? 'review' : 'reviews'}
                  </span>
                </p>
                {reviewFailure ? (
                  <p role="status">
                    Reviews are temporarily unavailable.{' '}
                    <button
                      onClick={retry}
                      type="button"
                      className="text-button"
                    >
                      Try again
                    </button>
                  </p>
                ) : !reviews ? (
                  <p role="status">Loading reviews…</p>
                ) : !reviews.length ? (
                  <p>No reviews yet.</p>
                ) : (
                  <ul className="reviews">
                    {reviews.map((review) => (
                      <li key={review.id}>
                        <div>
                          <strong>{review.patient.firstName}</strong>
                          <span className="rating">
                            <Star size={14} aria-hidden="true" />{' '}
                            {review.rating.toFixed(1)}
                            <span className="sr-only"> out of 5</span>
                          </span>
                        </div>
                        <time dateTime={review.createdAt}>
                          {new Intl.DateTimeFormat('en', {
                            dateStyle: 'medium',
                            timeZone: 'UTC',
                          }).format(new Date(review.createdAt))}
                        </time>
                        {review.comment && <p>{review.comment}</p>}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
            <aside
              className="profile-panel clinic-panel"
              aria-labelledby="clinic-title"
            >
              <h2 id="clinic-title">Clinic information</h2>
              <dl>
                <div>
                  <dt>
                    <MapPin size={17} aria-hidden="true" /> Clinic
                  </dt>
                  <dd>{doctor.hospitalName}</dd>
                </div>
                <div>
                  <dt>
                    <Clock3 size={17} aria-hidden="true" /> Working hours
                  </dt>
                  <dd>{doctor.workingHours || 'Unavailable'}</dd>
                </div>
                <div>
                  <dt>
                    <BriefcaseMedical size={17} aria-hidden="true" /> Experience
                  </dt>
                  <dd>
                    {doctor.experience}{' '}
                    {doctor.experience === 1 ? 'year' : 'years'}
                  </dd>
                </div>
              </dl>
              <div className="profile-fee">
                <span>Consultation fee</span>
                <strong>{feeLabel(doctor.consultationFee)}</strong>
              </div>
            </aside>
          </div>
        </>
      )}
    </main>
  );
}
