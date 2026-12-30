import type { ComponentPropsWithRef } from 'react';

export interface ButtonProps extends ComponentPropsWithRef<'button'> {
  variant?: 'primary' | 'secondary' | 'quiet';
  block?: boolean;
}

export function buttonClassName({ variant = 'primary', block = false }: Pick<ButtonProps, 'variant' | 'block'> = {}) {
  return `spark-btn spark-btn--${variant}${block ? ' spark-btn--block' : ''}`;
}

export function Button({ variant, block, className = '', type = 'button', ...props }: ButtonProps) {
  const classes = `${buttonClassName({ ...(variant && { variant }), ...(block && { block }) })} ${className}`.trim();
  return <button {...props} type={type} className={classes} />;
}
