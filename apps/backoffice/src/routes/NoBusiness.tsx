import { SignOutButton } from '../components/SignOutButton';

export function NoBusiness() {
  return (
    <main className="page-center">
      <h1>No business yet</h1>
      <p>Your account isn&apos;t linked to a business yet. Contact pos-base support.</p>
      <div>
        <SignOutButton />
      </div>
    </main>
  );
}
