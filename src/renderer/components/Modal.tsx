import { useEffect, type ReactNode } from 'react';
import { Icon, type IconName } from './Icons';

export function Modal({
  open,
  title,
  eyebrow,
  icon = 'info',
  tone = 'default',
  onClose,
  children,
  footer,
  wide = false,
  dismissable = true
}: {
  open: boolean;
  title: string;
  eyebrow?: string;
  icon?: IconName;
  tone?: 'default' | 'danger' | 'success';
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  dismissable?: boolean;
}) {
  useEffect(() => {
    if (!open || !dismissable) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, dismissable, onClose]);

  if (!open) return null;

  return (
    <div
      className="modal-backdrop"
      onMouseDown={event => {
        if (event.target === event.currentTarget && dismissable) onClose();
      }}
    >
      <div
        className={`modal ${wide ? 'modal-wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className={`modal-icon tone-${tone}`}>
          <Icon name={icon} size={22} />
        </div>
        <div className="modal-body">
          <div className="modal-head">
            {eyebrow && <span className="eyebrow">{eyebrow}</span>}
            <h2>{title}</h2>
          </div>
          <div className="modal-content">{children}</div>
          {footer && <div className="modal-footer">{footer}</div>}
        </div>
        {dismissable && (
          <button className="modal-close" onClick={onClose} aria-label="Close dialog">
            <Icon name="x" size={16} />
          </button>
        )}
      </div>
    </div>
  );
}
