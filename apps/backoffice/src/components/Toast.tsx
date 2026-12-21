export function Toast({ message }: { message: string | null }) {
  return (
    <div role="status" aria-live="polite" className="toast-region">
      {message ? <p className="toast">{message}</p> : null}
    </div>
  );
}
