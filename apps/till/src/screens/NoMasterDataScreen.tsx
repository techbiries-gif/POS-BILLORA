import { Button } from '../ui/Button';

/** Shown when there is no cached menu and the hub has not been reachable yet. */
export function NoMasterDataScreen({ onRetry }: { onRetry: () => void }): React.ReactElement {
  return (
    <main
      style={{
        minHeight: '100vh',
        display: 'grid',
        placeItems: 'center',
        padding: 24,
        background: 'var(--dl-surface, #fff)',
        color: 'var(--dl-text, #1a1a1a)',
      }}
    >
      <div
        role="alert"
        style={{
          maxWidth: 560,
          border: '1px solid var(--dl-border, #d8d8d8)',
          borderRadius: 8,
          padding: 32,
        }}
      >
        <h1 style={{ fontFamily: 'var(--dl-font-heading, inherit)', margin: '0 0 12px' }}>
          Connect to the hub once to download the menu
        </h1>
        <p style={{ fontSize: 18, margin: '0 0 24px', color: 'var(--dl-text-muted, #555)' }}>
          This till has no menu saved yet. Make sure it is on the store network, then try again.
        </p>
        <Button variant="primary" size="xl" onClick={onRetry}>
          Try again
        </Button>
      </div>
    </main>
  );
}
