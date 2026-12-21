import { useUpdateReady } from './update';

/** Slim, non-blocking notice; the update itself applies on its own once the bill is empty. */
export function UpdateNotice(): React.ReactElement | null {
  const ready = useUpdateReady();
  if (!ready) return null;
  return (
    <div
      role="status"
      style={{
        position: 'fixed',
        left: 16,
        bottom: 16,
        zIndex: 5,
        padding: '8px 16px',
        border: '1px solid var(--dl-accent, #11705a)',
        borderRadius: 'var(--dl-radius, 8px)',
        background: 'var(--dl-surface, #fff)',
        color: 'var(--dl-text, #1a1a1a)',
        fontSize: 'var(--dl-text-sm, 14px)',
      }}
    >
      Update ready — applies after this sale
    </div>
  );
}
