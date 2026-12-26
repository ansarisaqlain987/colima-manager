import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { cancellationWarning, type Operation } from '../lib/colima';

export type LifecycleAction = Exclude<Operation, 'start'>;

export interface LifecycleChoice {
  force: boolean;
  confirmName: string;
}

interface LifecycleDialogProps {
  action: LifecycleAction;
  profile: string;
  running: boolean;
  kubernetesEnabled: boolean;
  busy: boolean;
  cancelling: boolean;
  onCancel: () => void;
  onClose: () => void;
  onConfirm: (_choice: LifecycleChoice) => Promise<boolean>;
}

interface DialogCopy {
  title: string;
  description: string;
  confirmLabel: string;
}

function dialogCopy(action: LifecycleAction, profile: string): DialogCopy {
  switch (action) {
    case 'stop':
      return {
        title: `Stop profile "${profile}"?`,
        description:
          'Stopping interrupts running containers and Kubernetes workloads for this profile. Running workloads will be shut down.',
        confirmLabel: 'Confirm stop',
      };
    case 'restart':
      return {
        title: `Restart profile "${profile}"?`,
        description:
          'Restarting stops and starts this profile, interrupting running containers and Kubernetes workloads while it restarts.',
        confirmLabel: 'Confirm restart',
      };
    case 'update':
      return {
        title: `Update runtime for "${profile}"?`,
        description:
          'Updating the container runtime may take a while. The profile must be running and will be unavailable while the update completes.',
        confirmLabel: 'Confirm update',
      };
    case 'prune':
      return {
        title: 'Prune the shared Colima cache?',
        description:
          'Pruning clears the shared Colima cache used by all profiles. Cached downloads may need to be downloaded again later.',
        confirmLabel: 'Confirm prune',
      };
    case 'delete':
      return {
        title: `Delete profile "${profile}"?`,
        description:
          'All containers, data, and settings for this profile are permanently removed. This cannot be undone.',
        confirmLabel: 'Confirm delete',
      };
  }
}

function kubernetesWarning(action: LifecycleAction, enabled: boolean): string | null {
  if (!enabled) return null;
  if (action === 'stop') {
    return 'Kubernetes is enabled for this profile. Stopping also interrupts Kubernetes workloads.';
  }
  if (action === 'restart') {
    return 'Kubernetes is enabled for this profile. Kubernetes workloads will be interrupted while it restarts.';
  }
  return null;
}

function profileBlockedReason(action: LifecycleAction, running: boolean): string | null {
  if ((action === 'restart' || action === 'update') && !running) {
    return 'The profile must be running for this action. Start it, then try again.';
  }
  if (action === 'delete' && running) {
    return 'The profile is running. Stop it before deleting it.';
  }
  return null;
}

export function LifecycleDialog({
  action,
  profile,
  running,
  kubernetesEnabled,
  busy,
  cancelling,
  onCancel,
  onClose,
  onConfirm,
}: LifecycleDialogProps) {
  const [force, setForce] = useState(false);
  const [confirmName, setConfirmName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const headingId = useId();
  const descriptionId = useId();
  const forceWarningId = useId();
  const cancelWarningId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const cancelOperationRef = useRef<HTMLButtonElement>(null);

  const copy = dialogCopy(action, profile);
  const warning = kubernetesWarning(action, kubernetesEnabled);
  const blockedReason = profileBlockedReason(action, running);
  const canConfirm = !busy && !submitting && blockedReason === null && (action !== 'delete' || confirmName === profile);

  useEffect(() => {
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cancelRef.current?.focus();
    return () => previouslyFocused?.focus();
  }, []);

  useEffect(() => {
    if (busy) cancelOperationRef.current?.focus();
  }, [busy]);

  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitting && !busy) {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [busy, onClose, submitting]);

  const trapFocus = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab' || !dialogRef.current) return;

    const focusable = Array.from(
      dialogRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
      ),
    );

    if (focusable.length === 0) {
      event.preventDefault();
      dialogRef.current.focus();
      return;
    }

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;

    if (event.shiftKey) {
      if (active === first || active === dialogRef.current) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const handleConfirm = async () => {
    if (!canConfirm) return;
    setSubmitting(true);
    try {
      await onConfirm({
        force: action === 'stop' ? force : false,
        confirmName: action === 'delete' ? confirmName : '',
      });
    } finally {
      setSubmitting(false);
      onClose();
    }
  };

  const confirmButtonClass = action === 'stop' || action === 'delete' ? 'btn btn-danger' : 'btn btn-primary';

  return (
    <div className="lifecycle-dialog-backdrop">
      <div
        ref={dialogRef}
        className="lifecycle-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        aria-describedby={descriptionId}
        tabIndex={-1}
        onKeyDown={trapFocus}
      >
        <div className="lifecycle-dialog-header">
          <h2 id={headingId}>{copy.title}</h2>
          <button
            type="button"
            className="lifecycle-dialog-close"
            aria-label="Close dialog"
            onClick={onClose}
            disabled={submitting || busy}
          >
            ×
          </button>
        </div>

        <div id={descriptionId} className="lifecycle-dialog-body">
          <p>{copy.description}</p>
          {warning && <p className="lifecycle-dialog-warning">{warning}</p>}
          {blockedReason && (
            <p className="lifecycle-dialog-warning" role="status">
              {blockedReason}
            </p>
          )}
          {busy && (
            <p id={cancelWarningId} className="lifecycle-dialog-warning">
              {cancelling ? `Cancellation requested. ${cancellationWarning(action)}` : cancellationWarning(action)}
            </p>
          )}
        </div>

        {action === 'stop' && (
          <div className="lifecycle-dialog-force">
            <label>
              <input
                type="checkbox"
                checked={force}
                onChange={(event) => setForce(event.target.checked)}
                disabled={submitting || busy}
                aria-describedby={forceWarningId}
              />
              Force stop
            </label>
            <p id={forceWarningId}>
              Force stop skips graceful shutdown and may leave containers or filesystems inconsistent.
            </p>
          </div>
        )}

        {action === 'delete' && (
          <label className="lifecycle-dialog-confirm-field">
            Type the profile name &quot;{profile}&quot; to confirm
            <input
              type="text"
              value={confirmName}
              onChange={(event) => setConfirmName(event.target.value)}
              placeholder={profile}
              autoComplete="off"
              spellCheck={false}
              disabled={submitting || busy}
            />
          </label>
        )}

        <div className="lifecycle-dialog-actions">
          {busy && (
            <button
              ref={cancelOperationRef}
              type="button"
              className="btn btn-outline"
              onClick={onCancel}
              disabled={cancelling}
              aria-busy={cancelling}
              aria-describedby={cancelWarningId}
            >
              {cancelling ? 'Cancelling...' : 'Cancel operation'}
            </button>
          )}
          <button
            ref={cancelRef}
            type="button"
            className="btn btn-outline"
            onClick={onClose}
            disabled={submitting || busy}
          >
            Cancel
          </button>
          <button
            type="button"
            className={confirmButtonClass}
            onClick={() => void handleConfirm()}
            disabled={!canConfirm}
            aria-busy={submitting || busy}
          >
            {copy.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
