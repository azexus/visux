import type { ButtonHTMLAttributes } from 'react';

interface Props extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type'> {
  /** Filled in white, for the option that is on. */
  on?: boolean;
}

export const Button = ({ on = false, className = '', ...rest }: Props) => (
  <button type="button" className={`button ${on ? 'on' : ''} ${className}`} {...rest} />
);
