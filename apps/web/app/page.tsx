import { redirect } from 'next/navigation';
import { sessionRole } from '../lib/server-api';

export default async function HomePage() {
  const role = await sessionRole();
  if (role === 'DOCTOR') redirect('/doctor');
  if (role === 'ADMIN') redirect('/admin');
  redirect('/doctors');
}
