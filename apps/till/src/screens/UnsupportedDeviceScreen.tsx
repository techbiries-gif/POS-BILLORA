/** Shown instead of everything else (no pairing, no login) on a device that cannot be a till. */
export function UnsupportedDeviceScreen(): React.ReactElement {
  return (
    <main
      style={{
        minHeight: '100vh',
        display: 'grid',
        placeItems: 'center',
        padding: 24,
        background: 'var(--dl-bg, #fbfaf7)',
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
          background: 'var(--dl-surface, #fff)',
        }}
      >
        <h1 style={{ fontFamily: 'var(--dl-font-heading, inherit)', margin: '0 0 12px' }}>
          This device can&apos;t be used as a till.
        </h1>
        <p style={{ fontSize: 18, margin: 0, color: 'var(--dl-text-muted, #555)' }}>
          Use a PC (Chrome or Edge on Windows or Linux) or an Android tablet (Chrome).
        </p>
        <p style={{ fontSize: 18, margin: '12px 0 0', color: 'var(--dl-text-muted, #555)' }}>
          You can still use this device for the back office: sign in to the back office in the
          browser.
        </p>
      </div>
    </main>
  );
}
