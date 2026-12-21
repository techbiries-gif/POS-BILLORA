import type { BlockingError } from './blockingError';

/** Full-screen, calm blocking error. Plain elements; styled with --dl-* tokens. */
export function BlockingErrorScreen({ error }: { error: BlockingError }) {
  return (
    <div
      role="alert"
      className="blocking-error"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        display: 'grid',
        placeItems: 'center',
        padding: 24,
        background: 'var(--dl-surface, #fff)',
        color: 'var(--dl-text, #1a1a1a)',
      }}
    >
      <div
        style={{
          maxWidth: 560,
          border: '1px solid var(--dl-border, #d8d8d8)',
          borderRadius: 8,
          padding: 32,
        }}
      >
        <h1 style={{ fontFamily: 'var(--dl-font-heading, inherit)', margin: '0 0 12px' }}>
          Can’t continue
        </h1>
        <p style={{ fontSize: 20, margin: 0 }}>{error.message}</p>
        {error.detail !== undefined && (
          <p
            style={{
              fontFamily: 'var(--dl-font-mono, monospace)',
              fontSize: 14,
              marginTop: 16,
              color: 'var(--dl-text-muted, #555)',
            }}
          >
            {error.detail}
          </p>
        )}
      </div>
    </div>
  );
}
