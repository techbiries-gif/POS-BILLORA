import type { ButtonHTMLAttributes, Ref } from 'react';

export type ButtonVariant = 'primary' | 'quiet' | 'danger';
export type ButtonSize = 'md' | 'xl';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** React 19: ref is a plain prop. */
  ref?: Ref<HTMLButtonElement>;
}

export function Button({
  variant = 'quiet',
  size = 'md',
  type = 'button',
  className,
  ...rest
}: ButtonProps): React.ReactElement {
  const cls = ['dl-btn', `dl-btn--${variant}`, `dl-btn--${size}`, className]
    .filter(Boolean)
    .join(' ');
  return <button type={type} className={cls} {...rest} />;
}
