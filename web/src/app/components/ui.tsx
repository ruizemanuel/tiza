import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Link } from 'react-router';
import { useT } from '../../i18n/i18n';

/*
 * Las piezas comunes de la interfaz. Los estilos están en theme.css, con el prefijo tz-.
 */

type Variant = 'primary' | 'secondary' | 'quiet';

export function Button({ variant = 'primary', className, type = 'button', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return <button type={type} className={`tz-button tz-button--${variant}${className ? ` ${className}` : ''}`} {...props} />;
}

/** Un enlace de la app con aspecto de botón. */
export function ButtonLink({ to, variant = 'primary', children }: { to: string; variant?: Variant; children: ReactNode }) {
  return (
    <Link to={to} className={`tz-button tz-button--${variant}`}>
      {children}
    </Link>
  );
}

/**
 * Un aviso de ancho completo. `alert` lo anuncia enseguida (un error); si no, es una región `status`. Con `action`
 * lleva un botón con esa acción (por ejemplo, recargar) y con `onDismiss`, otro para cerrarlo.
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

/** El encabezado de una página: el título y, si hay, una línea de presentación. */
export function PageHeader({ title, lead }: { title: string; lead?: ReactNode }) {
  return (
    <header className="tz-page-header">
      <h1 className="tz-page-title">{title}</h1>
      {lead && <p className="tz-lead">{lead}</p>}
    </header>
  );
}
