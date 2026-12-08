import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Link } from 'react-router';

type Variant = 'primary' | 'secondary' | 'ghost';
type Size = 'normal' | 'small' | 'icon';

interface CommonProps {
  variant?: Variant;
  size?: Size;
  block?: boolean;
  children: ReactNode;
  className?: string;
}

function classes({ variant = 'secondary', size = 'normal', block, className }: Omit<CommonProps, 'children'>) {
  return [
    'button',
    `button--${variant}`,
    size !== 'normal' && `button--${size}`,
    block && 'button--block',
    className,
  ]
    .filter(Boolean)
    .join(' ');
}

export function Button({
  variant,
  size,
  block,
  className,
  type = 'button',
  ...rest
}: CommonProps & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type={type} className={classes({ variant, size, block, className })} {...rest} />;
}

/** A link that looks like a button (for navigation, not actions). */
export function ButtonLink({ to, variant, size, block, className, children, ...rest }: CommonProps & { to: string; 'aria-label'?: string }) {
  return (
    <Link to={to} className={classes({ variant, size, block, className })} {...rest}>
      {children}
    </Link>
  );
}
