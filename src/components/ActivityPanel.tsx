import { useEffect, useState } from 'react';
import { operationPhase, type Operation } from '../lib/colima';

interface ActivityPanelProps {
  operation: Operation | null;
  operationStartedAt: number | null;
  operationLog: string[];
  cancelling: boolean;
  onCancel: () => void;
  onCopy: () => void;
}

export function ActivityPanel({
  operation,
  operationStartedAt,
  operationLog,
  cancelling,
  onCancel,
  onCopy,
}: ActivityPanelProps) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (operation === null) return;

    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [operation]);

  if (operation === null && operationLog.length === 0) return null;

  const phase = operation ? operationPhase(operation, operationLog) : null;
  const elapsed =
    operation !== null && operationStartedAt !== null ? Math.max(0, Math.floor((now - operationStartedAt) / 1000)) : 0;
  const summary = phase ? `Activity — ${phase} · ${elapsed}s` : `Activity log (${operationLog.length} lines)`;

  return (
    <details className="activity-log">
      <summary>{summary}</summary>

      {operation && (
        <p className="operation-phase">
          Current operation: {phase}
          {cancelling ? ' · cancellation requested' : ''}
        </p>
      )}

      {operationLog.length > 0 ? (
        <pre className="activity-log-content" aria-label="Operation output" tabIndex={0}>
          {operationLog.join('\n')}
        </pre>
      ) : (
        <p className="activity-waiting">Waiting for Colima output...</p>
      )}

      <div className="activity-log-actions">
        {operationLog.length > 0 && (
          <button type="button" className="activity-log-copy" onClick={onCopy}>
            Copy log
          </button>
        )}
        {operation && (
          <button type="button" className="btn btn-outline activity-cancel" onClick={onCancel} disabled={cancelling}>
            {cancelling ? 'Cancelling...' : 'Cancel operation'}
          </button>
        )}
      </div>

      {operation && (
        <p className="cancel-warning">
          {operation === 'start'
            ? 'Cancelling a start can leave an incomplete VM. You may need to clean it up with colima delete.'
            : 'Cancelling a stop may leave the VM in an uncertain state.'}
        </p>
      )}
    </details>
  );
}
