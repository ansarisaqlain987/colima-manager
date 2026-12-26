import type { KubernetesFailureKind } from '../lib/colima';

interface KubernetesFailureGuidanceProps {
  kind: KubernetesFailureKind;
  onOpenKubernetesGuide: () => void;
  onOpenK3sRequirements: () => void;
}

interface GuidanceCopy {
  title: string;
  body: string;
  causes?: string[];
}

const GUIDANCE: Record<KubernetesFailureKind, GuidanceCopy> = {
  port: {
    title: 'Kubernetes could not start: the API port is in use',
    body: 'Another process is already using the Kubernetes API port. Stop the other Kubernetes cluster or process that is listening on it, or choose a different Kubernetes port in the profile config, then start the profile again.',
  },
  memory: {
    title: 'Kubernetes could not start: not enough memory',
    body: 'k3s needs extra CPU and memory: at least about 2 CPU and 2 GiB, and Colima recommends 4 CPU and 8 GiB. Give this profile more memory, close other memory-heavy apps, then start it again.',
  },
  missing_kubectl: {
    title: 'kubectl was not found',
    body: 'Kubernetes can run inside the VM, but the kubectl command is not available on this Mac.',
  },
  generic: {
    title: 'Kubernetes did not start',
    body: 'Colima did not report a specific cause. Check the activity log for details, then try again. Common causes include:',
    causes: [
      'the Kubernetes API port is already in use',
      'the VM does not have enough memory',
      'kubectl is not installed or not on PATH',
    ],
  },
};

export function KubernetesFailureGuidance({
  kind,
  onOpenKubernetesGuide,
  onOpenK3sRequirements,
}: KubernetesFailureGuidanceProps) {
  const { title, body, causes } = GUIDANCE[kind];

  return (
    <section className="kubernetes-guidance" aria-label="Kubernetes start troubleshooting">
      <h2>{title}</h2>
      <p>{body}</p>
      {causes && (
        <ul>
          {causes.map((cause) => (
            <li key={cause}>{cause}</li>
          ))}
        </ul>
      )}
      {kind === 'missing_kubectl' && (
        <p>
          Install it with <code>brew install kubectl</code>, then check the cluster again.
        </p>
      )}
      <div className="kubernetes-guidance-actions">
        <button type="button" className="btn-link install-link" onClick={onOpenKubernetesGuide}>
          Colima Kubernetes guide
        </button>
        <button type="button" className="btn-link install-link" onClick={onOpenK3sRequirements}>
          k3s requirements
        </button>
      </div>
    </section>
  );
}
