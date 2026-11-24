import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Link } from 'react-router';
import { useT } from '../../i18n/i18n';

/*
 * The common pieces of the interface. The styles are in theme.css, with the tz- prefix.
 */

type Variant = 'primary' | 'secondary' | 'quiet';

export function Button({ variant = 'primary', className, type = 'button', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return <button type={type} className={`tz-button tz-button--${variant}${className ? ` ${className}` : ''}`} {...props} />;
}

/** An app link that looks like a button. */
export function ButtonLink({ to, variant = 'primary', children }: { to: string; variant?: Variant; children: ReactNode }) {
  return (
    <Link to={to} className={`tz-button tz-button--${variant}`}>
      {children}
    </Link>
  );
}

/**
 * A full-width notice. `alert` announces it right away (an error); otherwise, it is a `status` region. With `action` it
 * carries a button with that action (for example, reload) and with `onDismiss`, another to close it.
 */
export function Banner({
  tone,
  alert = false,
  action,
  onDismiss,
  children,
}: {
  tone: 'info' | 'warning' | 'error';
  alert?: boolean;
  action?: { label: string; onClick: () => void };
  onDismiss?: () => void;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <div className={`tz-banner tz-banner--${tone}`} role={alert ? 'alert' : 'status'}>
      <p className="tz-banner__text">{children}</p>
      {action && (
        <button type="button" className="tz-banner__action" onClick={action.onClick}>
          {action.label}
        </button>
      )}
      {onDismiss && (
        <button type="button" className="tz-banner__dismiss" onClick={onDismiss}>
          {t('common.dismiss')}
        </button>
      )}
    </div>
  );
}

/** A page's header: the title and, if there is one, an introductory line. */
export function PageHeader({ title, lead }: { title: string; lead?: ReactNode }) {
  return (
    <header className="tz-page-header">
      <h1 className="tz-page-title">{title}</h1>
      {lead && <p className="tz-lead">{lead}</p>}
    </header>
  );
}
