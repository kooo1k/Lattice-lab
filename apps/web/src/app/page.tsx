import { redirect } from 'next/navigation';

// The landing page (UI-12) will live here; until then, go straight to the app.
export default function Home() {
  redirect('/app');
}
