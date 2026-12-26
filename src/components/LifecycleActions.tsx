import { useId } from 'react';
import type { LifecycleAction } from './LifecycleDialog';

interface LifecycleActionsProps {
  profile: string;
  running: boolean;
  statusKnown: boolean;
  busy: boolean;
  onAction: (_action: LifecycleAction) => void;
}

const STATUS_UNAVAILABLE_HINT = 'Lifecycle actions are unavailable until Colima status can be checked.';

export function LifecycleActions({ profile, running, statusKnown, busy, onAction }: LifecycleActionsProps) {
  const id = useId();
  const restartHint =
    statusKnown && !running ? 'Start the profile to restart it.' : statusKnown ? null : STATUS_UNAVAILABLE_HINT;
  const updateHint =
    statusKnown && !running ? 'Start the profile to update its runtime.' : statusKnown ? null : STATUS_UNAVAILABLE_HINT;
  const deleteHint =
    statusKnown && running ? 'Stop the profile before deleting it.' : statusKnown ? null : STATUS_UNAVAILABLE_HINT;

  return (
    <section className="lifecycle-card" aria-labelledby={`${id}-heading`}>
      <div className="lifecycle-card-header">
        <h2 id={`${id}-heading`}>Lifecycle actions</h2>
        <p className="lifecycle-intro">
          Manage <strong>{profile}</strong>. Every action asks for confirmation before it runs.
        </p>
      </div>

      <div className="lifecycle-grid">
        <div className="lifecycle-action">
          <h3>Restart</h3>
          <p>Stop and start this VM while keeping its data. Running workloads are interrupted.</p>
          {restartHint && (
            <p id={`${id}-restart-hint`} className="lifecycle-action-hint">
              {restartHint}
            </p>
          )}
          <button
            type="button"
            className="btn btn-outline lifecycle-action-button"
            onClick={() => onAction('restart')}
            disabled={busy || !statusKnown || !running}
            aria-haspopup="dialog"
            aria-describedby={restartHint ? `${id}-restart-hint` : undefined}
          >
            Restart
          </button>
        </div>

        <div className="lifecycle-action">
          <h3>Update runtime</h3>
          <p>Update the container runtime for this profile. This may take a while.</p>
          {updateHint && (
            <p id={`${id}-update-hint`} className="lifecycle-action-hint">
              {updateHint}
            </p>
          )}
          <button
            type="button"
            className="btn btn-outline lifecycle-action-button"
            onClick={() => onAction('update')}
            disabled={busy || !statusKnown || !running}
            aria-haspopup="dialog"
            aria-describedby={updateHint ? `${id}-update-hint` : undefined}
          >
            Update runtime
          </button>
        </div>

        <div className="lifecycle-action">
          <h3>Prune caches</h3>
          <p>
            Clear the shared Colima cache used by all profiles. Cached downloads may need to be downloaded again later.
          </p>
          {!statusKnown && (
            <p id={`${id}-prune-hint`} className="lifecycle-action-hint">
              {STATUS_UNAVAILABLE_HINT}
            </p>
          )}
          <button
            type="button"
            className="btn btn-outline lifecycle-action-button"
            onClick={() => onAction('prune')}
            disabled={busy || !statusKnown}
            aria-haspopup="dialog"
            aria-describedby={!statusKnown ? `${id}-prune-hint` : undefined}
          >
            Prune caches
          </button>
        </div>

        <div className="lifecycle-action lifecycle-action-danger">
          <h3>Delete profile</h3>
          <p>Permanently remove all containers, data, and settings for this profile. This cannot be undone.</p>
          {deleteHint && (
            <p id={`${id}-delete-hint`} className="lifecycle-action-hint">
              {deleteHint}
            </p>
          )}
          <button
            type="button"
            className="btn btn-outline btn-outline-danger lifecycle-action-button"
            onClick={() => onAction('delete')}
            disabled={busy || !statusKnown || running}
            aria-haspopup="dialog"
            aria-describedby={deleteHint ? `${id}-delete-hint` : undefined}
          >
            Delete profile
          </button>
        </div>
      </div>
    </section>
  );
}
