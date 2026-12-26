import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { STATUS_REFRESH_INTERVAL_MS } from './hooks/useColima';
import {
  EMPTY_START_OPTIONS,
  ONBOARDING_STORAGE_KEY,
  type ColimaDiagnostics,
  type ColimaProfile,
  type ColimaProfileList,
  type ColimaStatus,
  type KubernetesInfo,
  type MacosSettings,
} from './lib/colima';

const api = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: api.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: api.listen }));

type EventHandler = (_event: { payload: unknown }) => void;
type Handler = (_args?: unknown) => unknown;

let listeners: Map<string, EventHandler>;
let handlers: Record<string, Handler>;
const clipboardWriteText = vi.fn();

const STOPPED: ColimaStatus = {
  active: false,
  container_runtime: null,
  cpu: null,
  memory: null,
  disk: null,
  kubernetes: false,
};

const RUNNING: ColimaStatus = {
  active: true,
  container_runtime: 'docker',
  cpu: 4,
  memory: '8 GB',
  disk: '100 GB',
  kubernetes: false,
};

const DOCKER_RUNNING: ColimaStatus = {
  ...RUNNING,
  disk: '20 GB',
};

const DEFAULT_PROFILE: ColimaProfile = {
  name: 'default',
  status: 'Stopped',
  active: false,
  arch: 'aarch64',
  cpu: 2,
  memory: '2 GB',
  disk: '100 GB',
  container_runtime: 'docker',
  kubernetes: null,
};

const RUNNING_PROFILE: ColimaProfile = {
  ...DEFAULT_PROFILE,
  status: 'Running',
  active: true,
};

const DOCKER_PROFILE: ColimaProfile = {
  ...DEFAULT_PROFILE,
  name: 'docker',
  disk: '20 GB',
  container_runtime: null,
};

const PROFILE_LIST: ColimaProfileList = {
  profiles: [DEFAULT_PROFILE],
  selected_profile: 'default',
};

const DIAGNOSTICS: ColimaDiagnostics = {
  app_version: '0.1.0',
  platform: 'macos (aarch64)',
  executable: {
    path: '/opt/homebrew/bin/colima',
    source: 'path',
    colima_path_value: null,
    error: null,
  },
  version: 'colima version 0.10.3',
  version_error: null,
  default_profile: DEFAULT_PROFILE,
  profiles_error: null,
  selected_profile: 'default',
};

function kubernetesInfo(overrides: Partial<KubernetesInfo> = {}): KubernetesInfo {
  return {
    profile: 'default',
    enabled: null,
    version: null,
    port: null,
    context_name: 'colima',
    kubeconfig_path: '/Users/test/.kube/config',
    kubeconfig_exists: false,
    kubectl_available: true,
    config_path: '/Users/test/.colima/default/colima.yaml',
    config_error: null,
    ...overrides,
  };
}

function defaultHandlers(): Record<string, Handler> {
  return {
    list_colima_profiles: () => PROFILE_LIST,
    get_colima_status: () => STOPPED,
    get_kubernetes_info: () => kubernetesInfo(),
    get_diagnostics: () => DIAGNOSTICS,
    colima_start: () => undefined,
    colima_stop: () => undefined,
    colima_restart: () => undefined,
    colima_update: () => undefined,
    colima_prune: () => undefined,
    colima_delete: () => undefined,
    set_selected_profile: () => undefined,
    cancel_colima_operation: () => true,
    open_install_guide: () => undefined,
    open_update_guide: () => undefined,
    open_kubernetes_guide: () => undefined,
    open_k3s_requirements: () => undefined,
    get_macos_settings: () => ({ launch_at_login: false, open_window_at_launch: true }),
    set_launch_at_login: (args) => (args as { enabled: boolean }).enabled,
    set_open_window_at_launch: (args) => (args as { enabled: boolean }).enabled,
  };
}

function deferred<T>() {
  let resolve!: (_value: T) => void;
  let reject!: (_reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  api.invoke.mockReset();
  api.listen.mockReset();
  listeners = new Map();
  handlers = defaultHandlers();
  api.listen.mockImplementation((name: string, handler: EventHandler) => {
    listeners.set(name, handler);
    return Promise.resolve(() => {
      if (listeners.get(name) === handler) listeners.delete(name);
    });
  });
  api.invoke.mockImplementation((command: string, args?: unknown) => {
    const handler = handlers[command];
    if (!handler) return Promise.reject(new Error(`Unhandled invoke: ${command}`));
    return handler(args);
  });

  localStorage.clear();
  localStorage.setItem(ONBOARDING_STORAGE_KEY, '1');
  clipboardWriteText.mockReset();
  clipboardWriteText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: clipboardWriteText },
  });
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: 'visible',
  });
});

afterEach(() => {
  vi.useRealTimers();
});

function emit(name: string, payload: unknown) {
  const handler = listeners.get(name);
  if (!handler) throw new Error(`No listener registered for ${name}`);
  act(() => handler({ payload }));
}

async function waitForStatus(label: string) {
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(label));
}

describe('status rendering', () => {
  it('shows running details from the selected profile', async () => {
    handlers.list_colima_profiles = () => ({
      profiles: [RUNNING_PROFILE],
      selected_profile: 'default',
    });
    handlers.get_colima_status = () => RUNNING;
    render(<App />);

    await waitForStatus('Running');
    expect(screen.getByText('docker')).toBeInTheDocument();
    expect(screen.getByText('8 GB')).toBeInTheDocument();
    expect(screen.getByText('100 GB')).toBeInTheDocument();
    expect(api.invoke).toHaveBeenCalledWith('list_colima_profiles');
    expect(api.invoke).toHaveBeenCalledWith('get_colima_status', { profile: 'default' });
    expect(screen.getAllByRole('button', { name: 'Refresh status' })).toHaveLength(1);
  });

  it('announces loading and the current status with a live region', async () => {
    const pending = deferred<ColimaStatus>();
    handlers.get_colima_status = () => pending.promise;
    render(<App />);

    expect(screen.getByRole('status')).toHaveTextContent('Checking Colima status...');
    await act(async () => {
      pending.resolve(STOPPED);
      await Promise.resolve();
    });
    await waitForStatus('Stopped');
  });

  it('shows Unavailable and no Start button when the status call fails', async () => {
    handlers.get_colima_status = () => Promise.reject(new Error('permission denied'));
    render(<App />);

    await waitForStatus('Unavailable');
    expect(screen.getByText('permission denied')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('shows a dedicated setup panel when Colima is missing', async () => {
    handlers.list_colima_profiles = () =>
      Promise.reject(new Error('Colima executable not found in PATH. Install Colima or set COLIMA_PATH.'));
    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Set up Colima' })).toBeInTheDocument();
    expect(screen.getByText('brew install colima')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start' })).not.toBeInTheDocument();
  });

  it('shows the setup panel when Colima disappears after a ready load', async () => {
    render(<App />);
    await waitForStatus('Stopped');

    handlers.get_colima_status = () =>
      Promise.reject(new Error('Colima executable not found in PATH. Install Colima or set COLIMA_PATH.'));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));

    expect(await screen.findByRole('heading', { name: 'Set up Colima' })).toBeInTheDocument();
    expect(screen.getByText('brew install colima')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start' })).not.toBeInTheDocument();
  });

  it('marks previously loaded status as stale when a refresh fails', async () => {
    render(<App />);
    await waitForStatus('Stopped');

    handlers.get_colima_status = () => Promise.reject(new Error('refresh failed'));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));

    await waitFor(() => expect(screen.getByText('Stale')).toBeInTheDocument());
    expect(screen.getByRole('status')).toHaveTextContent('Stopped');
    expect(screen.getByText(/Could not refresh: refresh failed/)).toBeInTheDocument();
  });

  it('shows an Updating indicator while a refresh is in flight', async () => {
    render(<App />);
    await waitForStatus('Stopped');

    const pending = deferred<ColimaStatus>();
    handlers.get_colima_status = () => pending.promise;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    expect(await screen.findByText('Updating...')).toBeInTheDocument();

    await act(async () => {
      pending.resolve(RUNNING);
      await Promise.resolve();
    });
    await waitForStatus('Running');
    expect(screen.queryByText('Updating...')).not.toBeInTheDocument();
  });
});

describe('profile manager', () => {
  it('switches the selected profile and refreshes its status', async () => {
    let selected = 'default';
    const dockerRunning: ColimaProfile = {
      ...DOCKER_PROFILE,
      status: 'Running',
      active: true,
    };
    handlers.list_colima_profiles = () => ({
      profiles: [DEFAULT_PROFILE, dockerRunning],
      selected_profile: selected,
    });
    handlers.set_selected_profile = (args) => {
      selected = (args as { profile: string }).profile;
    };
    handlers.get_colima_status = (args) => {
      const profile = (args as { profile?: string } | undefined)?.profile;
      return profile === 'docker' ? DOCKER_RUNNING : STOPPED;
    };
    render(<App />);
    await waitForStatus('Stopped');

    fireEvent.click(screen.getByRole('radio', { name: 'docker profile' }));

    await waitFor(() => expect(screen.getByRole('radio', { name: 'docker profile' })).toBeChecked());
    expect(api.invoke).toHaveBeenCalledWith('set_selected_profile', { profile: 'docker' });
    await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('get_colima_status', { profile: 'docker' }));
    await waitForStatus('Running');
    expect(screen.getByText('20 GB')).toBeInTheDocument();
  });

  it('creates a new profile from the shared start-options form', async () => {
    let profiles = [DEFAULT_PROFILE];
    let selected = 'default';
    handlers.list_colima_profiles = () => ({ profiles, selected_profile: selected });
    handlers.set_selected_profile = (args) => {
      selected = (args as { profile: string }).profile;
    };
    handlers.colima_start = vi.fn((args?: unknown) => {
      const profile = (args as { args: { profile: string } }).args.profile;
      profiles = [
        ...profiles,
        {
          ...DEFAULT_PROFILE,
          name: profile,
          status: 'Running',
          active: true,
        },
      ];
      return undefined;
    });
    handlers.get_colima_status = (args) => {
      const profile = (args as { profile?: string } | undefined)?.profile;
      return profile === 'dev' ? RUNNING : STOPPED;
    };
    render(<App />);
    await waitForStatus('Stopped');

    fireEvent.click(screen.getByRole('button', { name: 'New profile' }));
    fireEvent.change(screen.getByLabelText('Profile name'), { target: { value: 'dev' } });
    const newProfileSection = screen.getByRole('heading', { name: 'New profile' }).closest('section') as HTMLElement;
    fireEvent.click(within(newProfileSection).getByRole('button', { name: /Balanced/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Create and start' }));

    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith('colima_start', {
        args: { profile: 'dev', cpu: 4, memory: 8 },
      }),
    );
    await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('set_selected_profile', { profile: 'dev' }));
    await waitFor(() => expect(screen.getByRole('radio', { name: 'dev profile' })).toBeChecked());
  });

  it('does not label the previous profile status as current when a switch fails', async () => {
    let selected = 'default';
    handlers.list_colima_profiles = () => ({
      profiles: [DEFAULT_PROFILE, DOCKER_PROFILE],
      selected_profile: selected,
    });
    handlers.set_selected_profile = (args) => {
      selected = (args as { profile: string }).profile;
    };
    handlers.get_colima_status = (args) => {
      const profile = (args as { profile?: string } | undefined)?.profile;
      return profile === 'docker' ? Promise.reject(new Error('docker status failed')) : STOPPED;
    };
    render(<App />);
    await waitForStatus('Stopped');

    fireEvent.click(screen.getByRole('radio', { name: 'docker profile' }));
    await waitForStatus('Unavailable');
    expect(screen.getByText('docker status failed')).toBeInTheDocument();

    expect(screen.getByRole('radio', { name: 'default profile' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'default profile' }));
    await waitForStatus('Stopped');
  });

  it('shows an empty first-run state instead of a stopped profile', async () => {
    handlers.list_colima_profiles = () => ({ profiles: [], selected_profile: 'default' });
    render(<App />);

    expect(await screen.findByText(/No Colima profiles were found/)).toBeInTheDocument();
    expect(screen.getByText(/No Colima profiles were found/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start' })).not.toBeInTheDocument();
    expect(api.invoke).not.toHaveBeenCalledWith('get_colima_status', expect.anything());
  });
});

describe('operation state', () => {
  it('keeps an action error after a successful status refresh until dismissed', async () => {
    render(<App />);
    await waitForStatus('Stopped');

    handlers.colima_start = () => Promise.reject(new Error('Start failed badly'));
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));

    expect(await screen.findByText('Start failed badly')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled());

    handlers.get_colima_status = () => RUNNING;
    handlers.list_colima_profiles = () => ({
      profiles: [RUNNING_PROFILE],
      selected_profile: 'default',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    await waitForStatus('Running');
    expect(screen.getByText('Start failed badly')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('Start failed badly')).not.toBeInTheDocument();
  });

  it('keeps controls disabled until the post-action status refresh finishes', async () => {
    let statusCalls = 0;
    let resolveRefresh!: (_status: ColimaStatus) => void;
    handlers.get_colima_status = () => {
      statusCalls += 1;
      if (statusCalls === 1) return STOPPED;
      return new Promise<ColimaStatus>((resolve) => {
        resolveRefresh = resolve;
      });
    };
    render(<App />);
    await waitForStatus('Stopped');

    const start = deferred<void>();
    handlers.colima_start = () => start.promise;
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(screen.getByRole('button', { name: 'Starting...' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Refresh status' })).toBeDisabled();

    await act(async () => {
      start.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(statusCalls).toBe(2));
    expect(screen.getByRole('button', { name: 'Starting...' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Refresh status' })).toBeDisabled();

    await act(async () => {
      resolveRefresh(RUNNING);
      await Promise.resolve();
    });
    await waitForStatus('Running');
    expect(screen.getByRole('button', { name: 'Refresh status' })).toBeEnabled();
  });

  it('ignores a stale status response', async () => {
    render(<App />);
    await waitForStatus('Stopped');

    let calls = 0;
    let resolveFirst!: (_status: ColimaStatus) => void;
    let resolveSecond!: (_status: ColimaStatus) => void;
    handlers.get_colima_status = () => {
      calls += 1;
      return new Promise<ColimaStatus>((resolve) => {
        if (calls === 1) resolveFirst = resolve;
        else resolveSecond = resolve;
      });
    };

    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
    await waitFor(() => expect(calls).toBe(1));
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
    await waitFor(() => expect(calls).toBe(2));

    await act(async () => {
      resolveSecond(RUNNING);
      await Promise.resolve();
    });
    await waitForStatus('Running');
    await act(async () => {
      resolveFirst(STOPPED);
      await Promise.resolve();
    });
    expect(screen.getByRole('status')).toHaveTextContent('Running');
  });

  it('predicts the phase, warns about cancellation, and requests cancellation', async () => {
    render(<App />);
    await waitForStatus('Stopped');

    const start = deferred<void>();
    handlers.colima_start = () => start.promise;
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(screen.getByText(/Activity — Starting VM/)).toBeInTheDocument();
    expect(screen.getByText(/Cancelling a start can leave an incomplete VM/)).toBeInTheDocument();

    await waitFor(() => expect(listeners.has('colima-operation-output')).toBe(true));
    emit('colima-operation-output', {
      action: 'start',
      stream: 'stdout',
      line: 'Provisioning runtime',
    });
    expect(await screen.findByText(/Activity — Provisioning runtime/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel operation' }));
    await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('cancel_colima_operation'));
    expect(screen.getByRole('button', { name: 'Cancelling...' })).toBeDisabled();

    await act(async () => {
      start.resolve();
      await Promise.resolve();
    });
  });
});

describe('safe lifecycle actions', () => {
  it('opens a Stop confirmation dialog before invoking the backend', async () => {
    handlers.list_colima_profiles = () => ({ profiles: [RUNNING_PROFILE], selected_profile: 'default' });
    handlers.get_colima_status = () => RUNNING;
    render(<App />);
    await waitForStatus('Running');

    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: /Stop profile "default"/ })).toBeInTheDocument();
    expect(
      within(dialog).getByText(/Stopping interrupts running containers and Kubernetes workloads/),
    ).toBeInTheDocument();
    expect(within(dialog).queryByText(/Kubernetes is enabled/)).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    expect(api.invoke).not.toHaveBeenCalledWith('colima_stop', expect.anything());

    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm stop' }));

    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith('colima_stop', { args: { profile: 'default', force: false } }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('offers a warned Force stop path that passes force true', async () => {
    handlers.list_colima_profiles = () => ({ profiles: [RUNNING_PROFILE], selected_profile: 'default' });
    handlers.get_colima_status = () => RUNNING;
    render(<App />);
    await waitForStatus('Running');

    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    const dialog = screen.getByRole('dialog');
    const forceStop = within(dialog).getByRole('checkbox', { name: 'Force stop' });
    expect(forceStop).not.toBeChecked();
    expect(
      within(dialog).getByText(
        /Force stop skips graceful shutdown and may leave containers or filesystems inconsistent/,
      ),
    ).toBeInTheDocument();

    fireEvent.click(forceStop);
    expect(forceStop).toBeChecked();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm stop' }));

    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith('colima_stop', { args: { profile: 'default', force: true } }),
    );
  });

  it('shows the Kubernetes warning when the status reports Kubernetes enabled', async () => {
    handlers.list_colima_profiles = () => ({ profiles: [RUNNING_PROFILE], selected_profile: 'default' });
    handlers.get_colima_status = () => ({ ...RUNNING, kubernetes: true });
    render(<App />);
    await waitForStatus('Running');

    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/Kubernetes is enabled for this profile\./)).toBeInTheDocument();
  });

  it('shows the Kubernetes warning when the profile reports Kubernetes enabled', async () => {
    handlers.list_colima_profiles = () => ({
      profiles: [{ ...RUNNING_PROFILE, kubernetes: true }],
      selected_profile: 'default',
    });
    handlers.get_colima_status = () => RUNNING;
    render(<App />);
    await waitForStatus('Running');

    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/Kubernetes is enabled for this profile\./)).toBeInTheDocument();
  });

  it('disables Restart and Update while stopped but allows Prune and Delete', async () => {
    render(<App />);
    await waitForStatus('Stopped');

    expect(screen.getByRole('heading', { name: 'Lifecycle actions' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Restart' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Update runtime' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Prune caches' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Delete profile' })).toBeEnabled();
    expect(screen.getByText('Start the profile to restart it.')).toBeInTheDocument();
    expect(screen.getByText('Start the profile to update its runtime.')).toBeInTheDocument();
  });

  it('enables Restart and Update while running and disables Delete with a hint', async () => {
    handlers.list_colima_profiles = () => ({ profiles: [RUNNING_PROFILE], selected_profile: 'default' });
    handlers.get_colima_status = () => RUNNING;
    render(<App />);
    await waitForStatus('Running');

    expect(screen.getByRole('button', { name: 'Restart' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Update runtime' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Prune caches' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Delete profile' })).toBeDisabled();
    expect(screen.getByText('Stop the profile before deleting it.')).toBeInTheDocument();
  });

  it('confirms Restart and invokes colima_restart with the selected profile', async () => {
    handlers.list_colima_profiles = () => ({ profiles: [RUNNING_PROFILE], selected_profile: 'default' });
    handlers.get_colima_status = () => RUNNING;
    render(<App />);
    await waitForStatus('Running');

    fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: /Restart profile "default"/ })).toBeInTheDocument();
    expect(within(dialog).getByText(/interrupting running containers and Kubernetes workloads/)).toBeInTheDocument();
    expect(api.invoke).not.toHaveBeenCalledWith('colima_restart', expect.anything());

    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm restart' }));

    await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('colima_restart', { args: { profile: 'default' } }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('confirms Update runtime for the selected profile and invokes colima_update', async () => {
    const dockerRunning: ColimaProfile = { ...DOCKER_PROFILE, status: 'Running', active: true };
    handlers.list_colima_profiles = () => ({
      profiles: [DEFAULT_PROFILE, dockerRunning],
      selected_profile: 'docker',
    });
    handlers.get_colima_status = () => DOCKER_RUNNING;
    render(<App />);
    await waitForStatus('Running');

    fireEvent.click(screen.getByRole('button', { name: 'Update runtime' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: /Update runtime for "docker"/ })).toBeInTheDocument();
    expect(within(dialog).getByText(/Updating the container runtime may take a while/)).toBeInTheDocument();
    expect(within(dialog).getByText(/must be running/)).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm update' }));

    await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('colima_update', { args: { profile: 'docker' } }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('confirms Prune caches while stopped and invokes colima_prune', async () => {
    render(<App />);
    await waitForStatus('Stopped');

    expect(screen.getByText(/Clear the shared Colima cache used by all profiles/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Prune caches' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Prune the shared Colima cache?' })).toBeInTheDocument();
    expect(within(dialog).getByText(/shared Colima cache used by all profiles/)).toBeInTheDocument();
    expect(within(dialog).getByText(/downloaded again later/)).toBeInTheDocument();
    expect(within(dialog).queryByText(/assets/)).not.toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm prune' }));

    await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('colima_prune', { args: { profile: 'default' } }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('requires the exact profile name before enabling Delete and invokes colima_delete', async () => {
    render(<App />);
    await waitForStatus('Stopped');

    const deleteAction = screen.getByRole('button', { name: 'Delete profile' });
    expect(deleteAction).toBeEnabled();
    fireEvent.click(deleteAction);

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: /Delete profile "default"/ })).toBeInTheDocument();
    expect(
      within(dialog).getByText(/All containers, data, and settings for this profile are permanently removed/),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();

    const confirm = within(dialog).getByRole('button', { name: 'Confirm delete' });
    expect(confirm).toBeDisabled();
    const input = within(dialog).getByLabelText(/Type the profile name/);
    expect(input).toHaveValue('');

    fireEvent.change(input, { target: { value: 'defaul' } });
    expect(confirm).toBeDisabled();
    fireEvent.change(input, { target: { value: ' default ' } });
    expect(confirm).toBeDisabled();
    fireEvent.change(input, { target: { value: 'default' } });
    expect(confirm).toBeEnabled();
    expect(api.invoke).not.toHaveBeenCalledWith('colima_delete', expect.anything());

    fireEvent.click(confirm);

    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith('colima_delete', {
        args: { profile: 'default', confirm_name: 'default' },
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('updates the selected profile through the list fallback after deleting it', async () => {
    let profiles = [DEFAULT_PROFILE, DOCKER_PROFILE];
    let selected = 'default';
    handlers.list_colima_profiles = () => {
      if (profiles.length > 0 && !profiles.some((profile) => profile.name === selected)) {
        selected = profiles[0].name;
      }
      return { profiles, selected_profile: selected };
    };
    handlers.colima_delete = () => {
      profiles = profiles.filter((profile) => profile.name !== 'default');
    };
    handlers.get_colima_status = (args) => {
      const profile = (args as { profile?: string } | undefined)?.profile;
      return profile === 'docker' ? RUNNING : STOPPED;
    };
    render(<App />);
    await waitForStatus('Stopped');

    fireEvent.click(screen.getByRole('button', { name: 'Delete profile' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/Type the profile name/), { target: { value: 'default' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm delete' }));

    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith('colima_delete', {
        args: { profile: 'default', confirm_name: 'default' },
      }),
    );
    await waitFor(() => expect(screen.getByRole('radio', { name: 'docker profile' })).toBeChecked());
    await waitForStatus('Running');
  });

  it('resets the force choice when reopened and closes a dialog with Escape', async () => {
    handlers.list_colima_profiles = () => ({ profiles: [RUNNING_PROFILE], selected_profile: 'default' });
    handlers.get_colima_status = () => RUNNING;
    render(<App />);
    await waitForStatus('Running');

    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    let dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Force stop' }));
    expect(within(dialog).getByRole('checkbox', { name: 'Force stop' })).toBeChecked();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
    dialog = screen.getByRole('dialog');
    expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('checkbox', { name: 'Force stop' })).not.toBeChecked();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(api.invoke).not.toHaveBeenCalledWith('colima_stop', expect.anything());
  });

  it('resets the typed delete confirmation when reopened', async () => {
    render(<App />);
    await waitForStatus('Stopped');

    fireEvent.click(screen.getByRole('button', { name: 'Delete profile' }));
    let dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/Type the profile name/), { target: { value: 'default' } });
    expect(within(dialog).getByRole('button', { name: 'Confirm delete' })).toBeEnabled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    fireEvent.click(screen.getByRole('button', { name: 'Delete profile' }));
    dialog = screen.getByRole('dialog');
    expect(within(dialog).getByLabelText(/Type the profile name/)).toHaveValue('');
    expect(within(dialog).getByRole('button', { name: 'Confirm delete' })).toBeDisabled();
    expect(api.invoke).not.toHaveBeenCalledWith('colima_delete', expect.anything());
  });

  it('closes the dialog and surfaces backend failures in the existing alert', async () => {
    handlers.colima_prune = () => Promise.reject(new Error('prune failed badly'));
    render(<App />);
    await waitForStatus('Stopped');

    fireEvent.click(screen.getByRole('button', { name: 'Prune caches' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm prune' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('prune failed badly');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('keeps lifecycle controls disabled and shows activity while a lifecycle operation runs', async () => {
    handlers.list_colima_profiles = () => ({ profiles: [RUNNING_PROFILE], selected_profile: 'default' });
    handlers.get_colima_status = () => RUNNING;
    const restart = deferred<void>();
    handlers.colima_restart = () => restart.promise;
    render(<App />);
    await waitForStatus('Running');

    fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm restart' }));

    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(within(dialog).getByRole('button', { name: 'Confirm restart' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Restart' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Update runtime' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Prune caches' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Delete profile' })).toBeDisabled();
    expect(screen.getByText(/Activity — Restarting VM/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Cancelling a restart/)).toBeInTheDocument();

    await waitFor(() => expect(listeners.has('colima-operation-output')).toBe(true));
    emit('colima-operation-output', { action: 'restart', stream: 'stdout', line: 'Restarting the VM' });
    expect(await screen.findByText('Restarting the VM')).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel operation' }));
    await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('cancel_colima_operation'));
    expect(within(dialog).getByRole('button', { name: 'Cancelling...' })).toBeDisabled();
    expect(within(dialog).getByText(/Cancellation requested/)).toBeInTheDocument();

    await act(async () => {
      restart.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('offers a dialog-scoped Cancel operation control while a lifecycle operation runs', async () => {
    handlers.list_colima_profiles = () => ({ profiles: [RUNNING_PROFILE], selected_profile: 'default' });
    handlers.get_colima_status = () => RUNNING;
    const update = deferred<void>();
    handlers.colima_update = () => update.promise;
    render(<App />);
    await waitForStatus('Running');

    fireEvent.click(screen.getByRole('button', { name: 'Update runtime' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm update' }));

    // The dialog stays open for the whole operation, so cancellation must be
    // reachable from the dialog itself instead of the covered Activity panel.
    expect(screen.getByRole('dialog')).toBe(dialog);
    const cancelOperation = within(dialog).getByRole('button', { name: 'Cancel operation' });
    expect(cancelOperation).toBeEnabled();
    expect(cancelOperation).toHaveFocus();

    fireEvent.click(cancelOperation);
    await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('cancel_colima_operation'));
    expect(within(dialog).getByRole('button', { name: 'Cancelling...' })).toBeDisabled();
    expect(screen.getByRole('dialog')).toBe(dialog);

    await act(async () => {
      update.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});

describe('refresh behavior', () => {
  it('refreshes on focus and on backend status-change events', async () => {
    render(<App />);
    await waitForStatus('Stopped');

    handlers.get_colima_status = () => RUNNING;
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
    await waitForStatus('Running');

    handlers.get_colima_status = () => STOPPED;
    await waitFor(() => expect(listeners.has('colima-status-changed')).toBe(true));
    emit('colima-status-changed', null);
    await waitForStatus('Stopped');
  });

  it('polls while the window is visible', async () => {
    vi.useFakeTimers();
    let calls = 0;
    handlers.get_colima_status = () => {
      calls += 1;
      return calls === 1 ? STOPPED : RUNNING;
    };
    render(<App />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByRole('status')).toHaveTextContent('Stopped');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(STATUS_REFRESH_INTERVAL_MS);
    });
    expect(screen.getByRole('status')).toHaveTextContent('Running');
  });

  it('shows a tray error in the action alert', async () => {
    render(<App />);
    await waitForStatus('Stopped');
    await waitFor(() => expect(listeners.has('colima-error')).toBe(true));

    emit('colima-error', 'Start failed from the tray');

    expect(await screen.findByRole('alert')).toHaveTextContent('Start failed from the tray');
  });

  it('collects streamed operation output and copies it', async () => {
    render(<App />);
    await waitForStatus('Stopped');
    await waitFor(() => expect(listeners.has('colima-operation-output')).toBe(true));

    emit('colima-operation-output', {
      action: 'start',
      stream: 'stdout',
      line: 'Provisioning VM',
    });
    emit('colima-operation-output', {
      action: 'start',
      stream: 'stderr',
      line: 'warning: low disk',
    });

    expect(await screen.findByText('Activity log (2 lines)')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Activity log (2 lines)'));
    expect(screen.getByText(/Provisioning VM/)).toBeInTheDocument();
    expect(screen.getByText(/stderr: warning: low disk/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Copy log' }));
    await waitFor(() => expect(clipboardWriteText).toHaveBeenCalledWith('Provisioning VM\nstderr: warning: low disk'));
  });

  it('loads health diagnostics, re-checks them, and copies a report', async () => {
    const diagnosticsHandler = vi.fn(() => DIAGNOSTICS);
    handlers.get_diagnostics = diagnosticsHandler;
    render(<App />);
    await waitForStatus('Stopped');

    fireEvent.click(screen.getByText('Health and diagnostics'));
    expect(await screen.findByText('/opt/homebrew/bin/colima')).toBeInTheDocument();
    expect(screen.getByText('colima version 0.10.3')).toBeInTheDocument();
    expect(screen.getByText('PATH lookup')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Re-check' }));
    await waitFor(() => expect(diagnosticsHandler).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByRole('button', { name: 'Copy diagnostics' }));
    await waitFor(() => expect(clipboardWriteText).toHaveBeenCalledTimes(1));
    const report = clipboardWriteText.mock.calls[0][0] as string;
    expect(report).toContain('Colima Manager 0.1.0');
    expect(report).toContain('Colima executable: /opt/homebrew/bin/colima');
    expect(report).toContain('Default profile: default — Stopped');
  });
});

describe('onboarding and start options', () => {
  it('shows the welcome card only until dismissed', async () => {
    localStorage.removeItem(ONBOARDING_STORAGE_KEY);
    render(<App />);

    expect(await screen.findByText('Welcome to Colima Manager')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss welcome' }));
    expect(screen.queryByText('Welcome to Colima Manager')).not.toBeInTheDocument();
    expect(localStorage.getItem(ONBOARDING_STORAGE_KEY)).toBe('1');
  });

  it('passes the selected profile and changed start options to colima_start', async () => {
    const startHandler = vi.fn(() => undefined);
    handlers.colima_start = startHandler;
    render(<App />);
    await waitForStatus('Stopped');

    fireEvent.click(screen.getByText('Start options'));
    fireEvent.change(screen.getByLabelText('CPUs'), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText('Memory (GiB)'), { target: { value: '8' } });
    fireEvent.change(screen.getByLabelText('Disk (GiB)'), { target: { value: '200' } });
    fireEvent.change(screen.getByLabelText('Mount type'), { target: { value: 'virtiofs' } });

    expect(screen.getByLabelText('Architecture')).toBeDisabled();
    expect(screen.getByLabelText('Runtime')).toBeDisabled();
    expect(
      screen.getByText(
        'colima start --profile default --cpus 4 --memory 8 --disk 200 --arch aarch64 --runtime docker --mount-type virtiofs',
      ),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() =>
      expect(startHandler).toHaveBeenCalledWith({
        args: {
          profile: 'default',
          cpu: 4,
          memory: 8,
          disk: 200,
          arch: 'aarch64',
          container_runtime: 'docker',
          mount_type: 'virtiofs',
        },
      }),
    );
  });

  it('applies presets, remembers options, and rejects shrinking the disk', async () => {
    render(<App />);
    await waitForStatus('Stopped');

    fireEvent.click(screen.getByText('Start options'));
    fireEvent.click(screen.getByRole('button', { name: /Balanced/ }));
    expect(screen.getByLabelText('CPUs')).toHaveValue(4);
    expect(screen.getByLabelText('Memory (GiB)')).toHaveValue(8);

    const saved = JSON.parse(localStorage.getItem('colima-manager:start-options:default') ?? '{}') as {
      cpu?: unknown;
      memory?: unknown;
    };
    expect(saved.cpu).toBe('4');
    expect(saved.memory).toBe('8');

    fireEvent.change(screen.getByLabelText('Disk (GiB)'), { target: { value: '50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Disk can only grow/);
    expect(api.invoke).not.toHaveBeenCalledWith('colima_start', expect.anything());
  });
});

function lastStartArgs(): Record<string, unknown> | undefined {
  const starts = api.invoke.mock.calls.filter(([command]) => command === 'colima_start') as [
    string,
    { args?: Record<string, unknown> },
  ][];
  return starts[starts.length - 1]?.[1].args;
}

describe('Kubernetes panel', () => {
  it('shows live running and enabled-for-next-start states with details', async () => {
    handlers.list_colima_profiles = () => ({
      profiles: [{ ...RUNNING_PROFILE, kubernetes: true }],
      selected_profile: 'default',
    });
    handlers.get_colima_status = () => ({ ...RUNNING, kubernetes: true });
    handlers.get_kubernetes_info = () => kubernetesInfo({ enabled: true });
    render(<App />);
    await waitForStatus('Running');

    const region = await screen.findByRole('region', { name: 'Kubernetes' });
    expect(within(region).getByText('Running')).toBeInTheDocument();
    expect(within(region).getByText('Enabled for next start')).toBeInTheDocument();
    expect(await within(region).findByText('colima')).toBeInTheDocument();
    expect(api.invoke).toHaveBeenCalledWith('get_kubernetes_info', { profile: 'default' });
  });

  it('shows Unknown and an indeterminate toggle when saved Kubernetes state is unavailable', async () => {
    render(<App />);
    await waitForStatus('Stopped');

    const region = await screen.findByRole('region', { name: 'Kubernetes' });
    const toggle = within(region).getByRole('checkbox', { name: 'Kubernetes for next start' });
    await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('get_kubernetes_info', { profile: 'default' }));
    expect(within(region).getByText('Unknown')).toBeInTheDocument();
    expect(within(region).getByText('Not running')).toBeInTheDocument();
    await waitFor(() => expect(toggle).toBePartiallyChecked());
    expect(toggle).toBeEnabled();
  });

  it('shows a mismatch when Kubernetes is enabled for next start but not running now', async () => {
    handlers.list_colima_profiles = () => ({
      profiles: [{ ...RUNNING_PROFILE, kubernetes: true }],
      selected_profile: 'default',
    });
    handlers.get_colima_status = () => ({ ...RUNNING, kubernetes: false });
    handlers.get_kubernetes_info = () => kubernetesInfo({ enabled: true });
    render(<App />);
    await waitForStatus('Running');

    const region = await screen.findByRole('region', { name: 'Kubernetes' });
    expect(within(region).getByText('Enabled for next start')).toBeInTheDocument();
    expect(within(region).getByText('Not running')).toBeInTheDocument();
    expect(
      await within(region).findByText(/enabled for the next start but is not running in this VM/),
    ).toBeInTheDocument();
  });

  it('disables the toggle while running and warns when the next start would disable Kubernetes', async () => {
    handlers.list_colima_profiles = () => ({
      profiles: [{ ...RUNNING_PROFILE, kubernetes: false }],
      selected_profile: 'default',
    });
    handlers.get_colima_status = () => ({ ...RUNNING, kubernetes: true });
    handlers.get_kubernetes_info = () => kubernetesInfo({ enabled: false });
    render(<App />);
    await waitForStatus('Running');

    const region = await screen.findByRole('region', { name: 'Kubernetes' });
    const toggle = within(region).getByRole('checkbox', { name: 'Kubernetes for next start' });
    expect(toggle).toBeDisabled();
    expect(within(region).getByText('Stop this profile to change Kubernetes for the next start.')).toBeInTheDocument();
    expect(within(region).getByText('Running')).toBeInTheDocument();
    expect(within(region).getByText('Disabled for next start')).toBeInTheDocument();
    expect(await within(region).findByText(/running now, but it is disabled for the next start/)).toBeInTheDocument();
  });

  it('updates the Kubernetes preference and passes it to the next colima_start', async () => {
    const profile = { ...DEFAULT_PROFILE, kubernetes: false };
    handlers.list_colima_profiles = () => ({ profiles: [profile], selected_profile: 'default' });
    handlers.get_kubernetes_info = () => kubernetesInfo({ enabled: false });
    render(<App />);
    await waitForStatus('Stopped');

    const region = await screen.findByRole('region', { name: 'Kubernetes' });
    await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('get_kubernetes_info', { profile: 'default' }));
    const toggle = within(region).getByRole('checkbox', { name: 'Kubernetes for next start' });
    expect(toggle).not.toBeChecked();

    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
    expect(
      (JSON.parse(localStorage.getItem('colima-manager:start-options:default') ?? '{}') as { kubernetes?: unknown })
        .kubernetes,
    ).toBe('enable');

    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(lastStartArgs()?.kubernetes).toBe(true));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled());

    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(
      (JSON.parse(localStorage.getItem('colima-manager:start-options:default') ?? '{}') as { kubernetes?: unknown })
        .kubernetes,
    ).toBe('disable');

    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(lastStartArgs()?.kubernetes).toBe(false));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled());
  });

  it('derives the Kubernetes preference and start flag from the saved profile config', async () => {
    handlers.list_colima_profiles = () => ({
      profiles: [{ ...DEFAULT_PROFILE, kubernetes: true }],
      selected_profile: 'default',
    });
    handlers.get_kubernetes_info = () => kubernetesInfo({ enabled: true });
    render(<App />);
    await waitForStatus('Stopped');

    const region = await screen.findByRole('region', { name: 'Kubernetes' });
    expect(within(region).getByRole('checkbox', { name: 'Kubernetes for next start' })).toBeChecked();
    expect(screen.getByText(/colima start .* --kubernetes$/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(lastStartArgs()).toMatchObject({ profile: 'default', kubernetes: true }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled());
  });

  it('derives Kubernetes from the profile when stored options predate the field', async () => {
    handlers.list_colima_profiles = () => ({
      profiles: [{ ...DEFAULT_PROFILE, kubernetes: true }],
      selected_profile: 'default',
    });
    handlers.get_kubernetes_info = () => kubernetesInfo({ enabled: true });
    localStorage.setItem(
      'colima-manager:start-options:default',
      JSON.stringify({ profile: '', cpu: '4', memory: '8', disk: '', arch: '', containerRuntime: '', mountType: '' }),
    );
    render(<App />);
    await waitForStatus('Stopped');

    await waitFor(() => expect(screen.getByLabelText('CPUs')).toHaveValue(4));
    expect(screen.getByText(/colima start --profile default --cpus 4 --memory 8 .* --kubernetes$/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(lastStartArgs()).toMatchObject({ cpu: 4, memory: 8, kubernetes: true }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled());
  });

  it('honours explicitly stored Kubernetes preferences per profile', async () => {
    const devProfile = { ...DEFAULT_PROFILE, name: 'dev', kubernetes: true };
    let selected = 'default';
    handlers.list_colima_profiles = () => ({
      profiles: [{ ...DEFAULT_PROFILE, kubernetes: true }, devProfile],
      selected_profile: selected,
    });
    handlers.set_selected_profile = (args) => {
      selected = (args as { profile: string }).profile;
    };
    handlers.get_kubernetes_info = () => kubernetesInfo({ enabled: true });
    localStorage.setItem(
      'colima-manager:start-options:default',
      JSON.stringify({ ...EMPTY_START_OPTIONS, kubernetes: 'disable' }),
    );
    render(<App />);
    await waitForStatus('Stopped');

    let region = await screen.findByRole('region', { name: 'Kubernetes' });
    expect(within(region).getByRole('checkbox', { name: 'Kubernetes for next start' })).not.toBeChecked();

    fireEvent.click(screen.getByRole('radio', { name: 'dev profile' }));
    await waitFor(() => expect(screen.getByRole('radio', { name: 'dev profile' })).toBeChecked());
    await waitForStatus('Stopped');
    region = await screen.findByRole('region', { name: 'Kubernetes' });
    await waitFor(() =>
      expect(within(region).getByRole('checkbox', { name: 'Kubernetes for next start' })).toBeChecked(),
    );
  });

  it('shows copyable context and kubeconfig details and warns about a missing kubeconfig and kubectl', async () => {
    handlers.list_colima_profiles = () => ({
      profiles: [{ ...DEFAULT_PROFILE, kubernetes: true }],
      selected_profile: 'default',
    });
    handlers.get_kubernetes_info = () =>
      kubernetesInfo({
        enabled: true,
        context_name: 'colima',
        kubeconfig_path: '/Users/test/.kube/config',
        kubeconfig_exists: false,
        kubectl_available: false,
        version: 'v1.31.1+k3s1',
        port: 6443,
      });
    render(<App />);
    await waitForStatus('Stopped');

    const region = await screen.findByRole('region', { name: 'Kubernetes' });
    expect(await within(region).findByText('colima')).toBeInTheDocument();
    expect(within(region).getByText('/Users/test/.kube/config')).toBeInTheDocument();
    expect(within(region).getByText(/not created yet/i)).toBeInTheDocument();
    expect(within(region).getByText('brew install kubectl')).toBeInTheDocument();
    expect(within(region).getByText('v1.31.1+k3s1')).toBeInTheDocument();
    expect(within(region).getByText('6443')).toBeInTheDocument();

    fireEvent.click(within(region).getByRole('button', { name: 'Copy context name' }));
    await waitFor(() => expect(clipboardWriteText).toHaveBeenCalledWith('colima'));
    fireEvent.click(within(region).getByRole('button', { name: 'Copy kubeconfig path' }));
    await waitFor(() => expect(clipboardWriteText).toHaveBeenCalledWith('/Users/test/.kube/config'));
  });

  it('opens the Kubernetes guide and k3s requirements through Tauri commands', async () => {
    render(<App />);
    await waitForStatus('Stopped');
    const region = await screen.findByRole('region', { name: 'Kubernetes' });

    fireEvent.click(within(region).getByRole('button', { name: 'Colima Kubernetes guide' }));
    await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('open_kubernetes_guide'));
    fireEvent.click(within(region).getByRole('button', { name: 'k3s requirements' }));
    await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('open_k3s_requirements'));
  });

  it('reports failures opening Kubernetes documentation in the action alert', async () => {
    handlers.open_kubernetes_guide = () => Promise.reject(new Error('no browser'));
    render(<App />);
    await waitForStatus('Stopped');
    const region = await screen.findByRole('region', { name: 'Kubernetes' });

    fireEvent.click(within(region).getByRole('button', { name: 'Colima Kubernetes guide' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not open the Kubernetes guide: no browser');
  });

  it('shows Kubernetes info loading and load-error states and retries', async () => {
    const pending = deferred<KubernetesInfo>();
    let calls = 0;
    handlers.get_kubernetes_info = () => {
      calls += 1;
      return calls === 1 ? pending.promise : kubernetesInfo({ enabled: true });
    };
    render(<App />);
    await waitForStatus('Stopped');

    const region = await screen.findByRole('region', { name: 'Kubernetes' });
    expect(within(region).getByText('Loading Kubernetes details…')).toBeInTheDocument();
    await act(async () => {
      pending.reject(new Error('config unreadable'));
      await Promise.resolve();
    });
    expect(await within(region).findByRole('alert')).toHaveTextContent(
      'Could not load Kubernetes details: config unreadable',
    );

    fireEvent.click(within(region).getByRole('button', { name: 'Retry' }));
    expect(await within(region).findByText('colima')).toBeInTheDocument();
    await waitFor(() => expect(within(region).queryByRole('alert')).not.toBeInTheDocument());
    expect(calls).toBe(2);
  });

  it('shows config errors and keeps the next-start state unknown', async () => {
    handlers.get_kubernetes_info = () => kubernetesInfo({ enabled: null, config_error: 'colima.yaml is malformed' });
    render(<App />);
    await waitForStatus('Stopped');

    const region = await screen.findByRole('region', { name: 'Kubernetes' });
    expect(await within(region).findByText(/colima.yaml is malformed/)).toBeInTheDocument();
    expect(within(region).getByText('Unknown')).toBeInTheDocument();
  });

  it('disables the toggle while another operation is in progress', async () => {
    render(<App />);
    await waitForStatus('Stopped');
    const region = await screen.findByRole('region', { name: 'Kubernetes' });
    const toggle = within(region).getByRole('checkbox', { name: 'Kubernetes for next start' });
    expect(toggle).toBeEnabled();

    const start = deferred<void>();
    handlers.colima_start = () => start.promise;
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(toggle).toBeDisabled());
    expect(within(region).getByText(/Wait for the current operation to finish/)).toBeInTheDocument();

    await act(async () => {
      start.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled());
  });

  it('keeps the panel visible with disabled controls when Colima status is unavailable', async () => {
    handlers.get_colima_status = () => Promise.reject(new Error('status permission denied'));
    render(<App />);
    await waitForStatus('Unavailable');

    const region = await screen.findByRole('region', { name: 'Kubernetes' });
    expect(within(region).getByRole('checkbox', { name: 'Kubernetes for next start' })).toBeDisabled();
    expect(within(region).getByText(/Colima status is unavailable/)).toBeInTheDocument();
    expect(within(region).getByRole('button', { name: 'Colima Kubernetes guide' })).toBeEnabled();
  });

  it('disables the toggle for a runtime that does not support Kubernetes', async () => {
    handlers.list_colima_profiles = () => ({
      profiles: [{ ...DEFAULT_PROFILE, container_runtime: 'incus' }],
      selected_profile: 'default',
    });
    render(<App />);
    await waitForStatus('Stopped');

    const region = await screen.findByRole('region', { name: 'Kubernetes' });
    expect(within(region).getByRole('checkbox', { name: 'Kubernetes for next start' })).toBeDisabled();
    expect(await within(region).findByText(/runtime is incus/)).toBeInTheDocument();
  });

  it('treats docker+k3s as Kubernetes-capable and strips the suffix from start args', async () => {
    handlers.list_colima_profiles = () => ({
      profiles: [{ ...DEFAULT_PROFILE, container_runtime: 'docker+k3s', kubernetes: true }],
      selected_profile: 'default',
    });
    handlers.get_kubernetes_info = () => kubernetesInfo({ enabled: true });
    render(<App />);
    await waitForStatus('Stopped');

    const region = await screen.findByRole('region', { name: 'Kubernetes' });
    expect(within(region).getByRole('checkbox', { name: 'Kubernetes for next start' })).toBeEnabled();
    expect(screen.getByText(/--runtime docker --kubernetes$/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(lastStartArgs()?.container_runtime).toBe('docker'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled());
  });

  it('allows enabling Kubernetes with a caution when the runtime is not reported', async () => {
    handlers.list_colima_profiles = () => ({
      profiles: [{ ...DEFAULT_PROFILE, container_runtime: null }],
      selected_profile: 'default',
    });
    render(<App />);
    await waitForStatus('Stopped');

    const region = await screen.findByRole('region', { name: 'Kubernetes' });
    expect(within(region).getByRole('checkbox', { name: 'Kubernetes for next start' })).toBeEnabled();
    expect(within(region).getByText(/did not report this profile's container runtime/)).toBeInTheDocument();
  });

  it('uses the live status for the live tile even when the config says otherwise', async () => {
    handlers.list_colima_profiles = () => ({
      profiles: [{ ...RUNNING_PROFILE, kubernetes: false }],
      selected_profile: 'default',
    });
    handlers.get_colima_status = () => ({ ...RUNNING, kubernetes: null });
    handlers.get_kubernetes_info = () => kubernetesInfo({ enabled: false });
    render(<App />);
    await waitForStatus('Running');

    const region = await screen.findByRole('region', { name: 'Kubernetes' });
    expect(within(region).getByText('Unknown')).toBeInTheDocument();
    expect(within(region).getByText('Disabled for next start')).toBeInTheDocument();
    expect(within(region).queryByText('Running')).not.toBeInTheDocument();
  });
});

describe('Kubernetes failure guidance', () => {
  it('shows port guidance and dismisses it with the error', async () => {
    render(<App />);
    await waitForStatus('Stopped');
    handlers.colima_start = () =>
      Promise.reject(new Error('error starting kubernetes: listen tcp :6443: bind: address already in use'));
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));

    const guidance = await screen.findByRole('region', { name: 'Kubernetes start troubleshooting' });
    expect(
      within(guidance).getByRole('heading', { name: 'Kubernetes could not start: the API port is in use' }),
    ).toBeInTheDocument();
    expect(guidance).toHaveTextContent(/different Kubernetes port/);
    expect(screen.getByRole('alert')).toHaveTextContent('error starting kubernetes');

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('region', { name: 'Kubernetes start troubleshooting' })).not.toBeInTheDocument();
  });

  it('shows memory guidance from the failed start output and clears it when a new action starts', async () => {
    render(<App />);
    await waitForStatus('Stopped');
    const pendingStart = deferred<void>();
    handlers.colima_start = () => pendingStart.promise;
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));

    await waitFor(() => expect(listeners.has('colima-operation-output')).toBe(true));
    emit('colima-operation-output', {
      action: 'start',
      stream: 'stderr',
      line: 'Out of memory: Killed process 123 (k3s)',
    });
    await act(async () => {
      pendingStart.reject(
        new Error('Colima start failed with exit code 1.\nstderr:\nOut of memory: Killed process 123 (k3s)'),
      );
      await Promise.resolve();
    });

    const guidance = await screen.findByRole('region', { name: 'Kubernetes start troubleshooting' });
    expect(
      within(guidance).getByRole('heading', { name: 'Kubernetes could not start: not enough memory' }),
    ).toBeInTheDocument();
    expect(guidance).toHaveTextContent(/2 CPU and 2 GiB/);

    const next = deferred<void>();
    handlers.colima_start = () => next.promise;
    fireEvent.click(await screen.findByRole('button', { name: 'Start' }));
    expect(screen.queryByRole('region', { name: 'Kubernetes start troubleshooting' })).not.toBeInTheDocument();

    await act(async () => {
      next.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled());
  });

  it('lists common causes for a generic Kubernetes failure and opens its docs', async () => {
    render(<App />);
    await waitForStatus('Stopped');
    handlers.colima_start = () => Promise.reject(new Error('error starting kubernetes: exit status 1'));
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));

    const guidance = await screen.findByRole('region', { name: 'Kubernetes start troubleshooting' });
    expect(within(guidance).getByRole('heading', { name: 'Kubernetes did not start' })).toBeInTheDocument();
    expect(within(guidance).getByText(/Common causes include/)).toBeInTheDocument();
    expect(within(guidance).getByText('the Kubernetes API port is already in use')).toBeInTheDocument();
    expect(within(guidance).getByText('the VM does not have enough memory')).toBeInTheDocument();
    expect(within(guidance).getByText('kubectl is not installed or not on PATH')).toBeInTheDocument();

    fireEvent.click(within(guidance).getByRole('button', { name: 'k3s requirements' }));
    await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('open_k3s_requirements'));
  });

  it('shows kubectl install guidance for a missing-kubectl failure', async () => {
    render(<App />);
    await waitForStatus('Stopped');
    handlers.colima_start = () => Promise.reject(new Error('kubectl: command not found'));
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));

    const guidance = await screen.findByRole('region', { name: 'Kubernetes start troubleshooting' });
    expect(within(guidance).getByRole('heading', { name: 'kubectl was not found' })).toBeInTheDocument();
    expect(within(guidance).getByText('brew install kubectl')).toBeInTheDocument();
  });

  it('does not show Kubernetes guidance for unrelated errors', async () => {
    render(<App />);
    await waitForStatus('Stopped');
    handlers.colima_start = () => Promise.reject(new Error('address already in use'));
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('address already in use');
    expect(screen.queryByRole('region', { name: 'Kubernetes start troubleshooting' })).not.toBeInTheDocument();
  });

  it('does not reuse stale operation-log lines for a later validation error', async () => {
    render(<App />);
    await waitForStatus('Stopped');
    const pendingStart = deferred<void>();
    handlers.colima_start = () => pendingStart.promise;
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));

    await waitFor(() => expect(listeners.has('colima-operation-output')).toBe(true));
    emit('colima-operation-output', {
      action: 'start',
      stream: 'stderr',
      line: 'error starting kubernetes: exit status 1',
    });
    await act(async () => {
      pendingStart.reject(new Error('error starting kubernetes: exit status 1'));
      await Promise.resolve();
    });

    expect(await screen.findByRole('region', { name: 'Kubernetes start troubleshooting' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('region', { name: 'Kubernetes start troubleshooting' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('Start options'));
    fireEvent.change(screen.getByLabelText('CPUs'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('CPU must be a whole number between 1 and 64.');
    expect(screen.getByLabelText('Operation output')).toHaveTextContent('error starting kubernetes: exit status 1');
    expect(screen.queryByRole('region', { name: 'Kubernetes start troubleshooting' })).not.toBeInTheDocument();
  });
});

describe('macOS settings', () => {
  it('loads settings on mount and stays available when Colima is missing', async () => {
    handlers.list_colima_profiles = () =>
      Promise.reject(new Error('Colima executable not found in PATH. Install Colima or set COLIMA_PATH.'));
    const pending = deferred<MacosSettings>();
    handlers.get_macos_settings = () => pending.promise;

    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Set up Colima' })).toBeInTheDocument();
    const region = await screen.findByRole('region', { name: 'macOS settings' });
    expect(within(region).getByRole('status')).toHaveTextContent('Loading macOS settings…');
    expect(within(region).queryByRole('switch')).not.toBeInTheDocument();

    await act(async () => {
      pending.resolve({ launch_at_login: true, open_window_at_launch: false });
      await Promise.resolve();
    });

    const launchAtLogin = await within(region).findByRole('switch', { name: 'Launch at login' });
    expect(launchAtLogin).toBeChecked();
    expect(within(region).getByRole('switch', { name: 'Open window at launch' })).not.toBeChecked();
    expect(within(region).getByText(/The first launch always opens this window/)).toBeInTheDocument();
    expect(within(region).getByText(/macOS notification permission is managed in System Settings/)).toBeInTheDocument();
    expect(within(region).getByText(/menu-bar icon/)).toBeInTheDocument();
    expect(api.invoke).toHaveBeenCalledWith('get_macos_settings');
  });

  it('invokes the matching commands with enabled and reflects the returned values', async () => {
    handlers.get_macos_settings = () => ({ launch_at_login: false, open_window_at_launch: true });
    const launchAtLogin = vi.fn(() => true);
    const openWindowAtLaunch = vi.fn(() => false);
    handlers.set_launch_at_login = launchAtLogin;
    handlers.set_open_window_at_launch = openWindowAtLaunch;

    render(<App />);

    const launch = await screen.findByRole('switch', { name: 'Launch at login' });
    const openWindow = screen.getByRole('switch', { name: 'Open window at launch' });
    expect(launch).not.toBeChecked();
    expect(openWindow).toBeChecked();

    fireEvent.click(launch);
    await waitFor(() => expect(launchAtLogin).toHaveBeenCalledWith({ enabled: true }));
    await waitFor(() => expect(launch).toBeChecked());

    fireEvent.click(openWindow);
    await waitFor(() => expect(openWindowAtLaunch).toHaveBeenCalledWith({ enabled: false }));
    await waitFor(() => expect(openWindow).not.toBeChecked());
  });

  it('disables the toggle while saving and applies the actual returned value', async () => {
    handlers.get_macos_settings = () => ({ launch_at_login: true, open_window_at_launch: true });
    const pending = deferred<boolean>();
    const launchAtLogin = vi.fn(() => pending.promise);
    handlers.set_launch_at_login = launchAtLogin;

    render(<App />);

    const launch = await screen.findByRole('switch', { name: 'Launch at login' });
    expect(launch).toBeChecked();
    fireEvent.click(launch);
    await waitFor(() => expect(launchAtLogin).toHaveBeenCalledWith({ enabled: false }));

    expect(launch).toBeDisabled();
    expect(launch).toBeChecked();
    expect(screen.getByText('Saving…')).toBeInTheDocument();

    await act(async () => {
      pending.resolve(true);
      await Promise.resolve();
    });

    await waitFor(() => expect(launch).not.toBeDisabled());
    expect(launch).toBeChecked();
    expect(screen.queryByText('Saving…')).not.toBeInTheDocument();
  });

  it('shows a load error with Retry and reloads the settings', async () => {
    let attempts = 0;
    handlers.get_macos_settings = () => {
      attempts += 1;
      return attempts === 1
        ? Promise.reject(new Error('settings store unavailable'))
        : { launch_at_login: false, open_window_at_launch: true };
    };

    render(<App />);

    const region = await screen.findByRole('region', { name: 'macOS settings' });
    expect(await within(region).findByRole('alert')).toHaveTextContent(
      'Could not load macOS settings: settings store unavailable',
    );
    expect(within(region).queryByRole('switch')).not.toBeInTheDocument();

    fireEvent.click(within(region).getByRole('button', { name: 'Retry' }));

    const launch = await within(region).findByRole('switch', { name: 'Launch at login' });
    expect(launch).not.toBeChecked();
    expect(within(region).queryByRole('alert')).not.toBeInTheDocument();
    expect(api.invoke.mock.calls.filter(([command]) => command === 'get_macos_settings')).toHaveLength(2);
  });

  it('shows an inline error and keeps the previous value when saving fails', async () => {
    handlers.get_macos_settings = () => ({ launch_at_login: false, open_window_at_launch: true });
    handlers.set_launch_at_login = () => Promise.reject(new Error('autostart unavailable'));

    render(<App />);

    const region = await screen.findByRole('region', { name: 'macOS settings' });
    const launch = await within(region).findByRole('switch', { name: 'Launch at login' });
    fireEvent.click(launch);

    expect(await within(region).findByRole('alert')).toHaveTextContent(
      'Could not update Launch at login: autostart unavailable',
    );
    expect(launch).not.toBeChecked();
    expect(launch).not.toBeDisabled();
  });
});
