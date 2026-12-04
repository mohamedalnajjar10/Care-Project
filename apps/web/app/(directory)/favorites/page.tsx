import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Favorites } from '../../../components/favorites';
import { accessToken, refreshToken, sessionRole } from '../../../lib/server-api';

export const metadata: Metadata = { title: 'Saved doctors' };

export default async function FavoritesPage() {
  if (!(await accessToken()) && !(await refreshToken()))
    redirect('/sign-in?next=%2Ffavorites');
  const role = await sessionRole();
  if (role === 'DOCTOR') redirect('/doctor');
  if (role === 'ADMIN') redirect('/admin');
  return <Favorites />;
}
