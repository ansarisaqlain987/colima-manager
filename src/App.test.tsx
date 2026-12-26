import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { DownloadEvent } from '@tauri-apps/plugin-updater';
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
  type Preferences,
} from './lib/colima';

const api = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
}));

const updaterMock = vi.hoisted(() => ({
  check: vi.fn<() => Promise<unknown>>(),
  relaunch: vi.fn<() => Promise<void>>(),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: api.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: api.listen }));
vi.mock('@tauri-apps/plugin-updater', () => ({ check: updaterMock.check }));
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: updaterMock.relaunch }));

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

const PREFERENCES: Preferences = {
  launch_at_login: false,
  open_window_at_launch: false,
  auto_refresh: true,
  refresh_interval_seconds: 10,
  notifications_enabled: true,
  confirm_before_stop: true,
  settings_path: '/Users/test/Library/Application Support/com.colima-manager/settings.json',
};

function makePreferences(overrides: Partial<Preferences> = {}): Preferences {
  return { ...PREFERENCES, ...overrides };
}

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
  let currentPreferences = makePreferences();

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
    open_repository: () => undefined,
    get_preferences: () => currentPreferences,
    update_preferences: (args) => {
      const { patch } = args as { patch: Partial<Preferences> };
      currentPreferences = { ...currentPreferences, ...patch };
      return currentPreferences;
    },
    reset_preferences: () => {
      currentPreferences = makePreferences();
      return { preferences: currentPreferences, warning: null };
    },
    set_launch_at_login: (args) => {
      const enabled = (args as { enabled: boolean }).enabled;
      currentPreferences = { ...currentPreferences, launch_at_login: enabled };
      return enabled;
    },
  };
}

type DownloadHandler = (_event: DownloadEvent) => void;

interface UpdateMock {
  currentVersion: string;
  version: string;
  date?: string;
  body?: string;
  downloadAndInstall: Mock<(_onEvent?: DownloadHandler) => Promise<void>>;
  close: Mock<() => Promise<void>>;
}

function makeUpdate(overrides: Partial<UpdateMock> = {}): UpdateMock {
  return {
    currentVersion: '0.1.0',
    version: '0.2.0',
    date: '2026-12-20T00:00:00Z',
    body: 'Faster startup\nBug fixes',
    downloadAndInstall: vi.fn<(_onEvent?: DownloadHandler) => Promise<void>>(() => Promise.resolve()),
    close: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    ...overrides,
  };
}

function aboutRegion(): HTMLElement {
  const heading = screen.getByRole('heading', { name: 'About & updates' });
  const section = heading.closest('section');
  if (!section) throw new Error('About & updates section not found');
  return section;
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
  updaterMock.check.mockReset();
  updaterMock.relaunch.mockReset();
  updaterMock.check.mockResolvedValue(null);
  updaterMock.relaunch.mockResolvedValue(undefined);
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

function openPreferences(): HTMLElement {
  fireEvent.click(screen.getByRole('button', { name: 'Preferences' }));
  return screen.getByRole('dialog', { name: 'Preferences' });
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

describe('preferences dialog', () => {
  it('opens an accessible dialog, loads values, traps focus, and restores focus on close', async () => {
    handlers.list_colima_profiles = () =>
      Promise.reject(new Error('Colima executable not found in PATH. Install Colima or set COLIMA_PATH.'));
    const pending = deferred<Preferences>();
    handlers.get_preferences = () => pending.promise;

    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Set up Colima' })).toBeInTheDocument();

    const opener = screen.getByRole('button', { name: 'Preferences' });
    opener.focus();
    fireEvent.click(opener);

    const dialog = screen.getByRole('dialog', { name: 'Preferences' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAccessibleName('Preferences');
    const close = within(dialog).getByRole('button', { name: 'Close preferences' });
    expect(close).toHaveFocus();
    expect(within(dialog).getByRole('status')).toHaveTextContent('Loading preferences…');
    expect(within(dialog).queryByRole('switch')).not.toBeInTheDocument();

    await act(async () => {
      pending.resolve(
        makePreferences({
          launch_at_login: true,
          open_window_at_launch: true,
          auto_refresh: false,
          refresh_interval_seconds: 30,
          notifications_enabled: false,
          confirm_before_stop: false,
        }),
      );
      await Promise.resolve();
    });

    expect(await within(dialog).findByRole('switch', { name: 'Launch at login' })).toBeChecked();
    expect(within(dialog).getByRole('switch', { name: 'Open window at launch' })).toBeChecked();
    expect(within(dialog).getByRole('switch', { name: 'Auto-refresh' })).not.toBeChecked();
    const interval = within(dialog).getByRole('combobox', { name: 'Refresh interval' });
    expect(interval).toHaveValue('30');
    expect(interval).toBeDisabled();
    expect(within(dialog).getByRole('switch', { name: 'Background notifications' })).not.toBeChecked();
    expect(within(dialog).getByRole('switch', { name: 'Confirm before stopping' })).not.toBeChecked();
    expect(within(dialog).getByText(/first launch always opens this window/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/macOS System Settings/)).toBeInTheDocument();
    expect(within(dialog).getByRole('combobox', { name: 'Default profile' })).toBeDisabled();
    expect(within(dialog).getByText(/menu-bar icon/)).toBeInTheDocument();
    expect(api.invoke).toHaveBeenCalledWith('get_preferences');

    // Focus is contained: Shift+Tab from the first control wraps to the last,
    // and Tab from the last returns to the close button.
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    const reset = within(dialog).getByRole('button', { name: 'Reset to defaults' });
    expect(reset).toHaveFocus();
    fireEvent.keyDown(reset, { key: 'Tab' });
    expect(close).toHaveFocus();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Preferences' })).not.toBeInTheDocument();
    expect(opener).toHaveFocus();

    fireEvent.click(opener);
    const reopened = screen.getByRole('dialog', { name: 'Preferences' });
    fireEvent.click(within(reopened).getByRole('button', { name: 'Close preferences' }));
    expect(screen.queryByRole('dialog', { name: 'Preferences' })).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it('moves focus into the reset confirmation and restores it after cancelling or resolving', async () => {
    const user = userEvent.setup();

    render(<App />);
    await waitForStatus('Stopped');
    const dialog = openPreferences();
    const resetStart = await within(dialog).findByRole('button', { name: 'Reset to defaults' });

    resetStart.focus();
    await user.click(resetStart);

    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
    expect(cancel).toHaveFocus();
    expect(within(dialog).getByRole('group', { name: 'Confirm reset preferences' })).toBeInTheDocument();

    // Tab from the last confirmation control stays inside the dialog instead of
    // escaping to the background Preferences opener.
    const confirm = within(dialog).getByRole('button', { name: 'Reset preferences' });
    confirm.focus();
    await user.tab();
    expect(within(dialog).getByRole('button', { name: 'Close preferences' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Preferences' })).not.toHaveFocus();

    await user.click(cancel);
    expect(within(dialog).getByRole('button', { name: 'Reset to defaults' })).toHaveFocus();

    await user.click(within(dialog).getByRole('button', { name: 'Reset to defaults' }));
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.click(within(dialog).getByRole('button', { name: 'Reset preferences' }));
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Reset to defaults' })).toHaveFocus());
  });

  it('saves each preference with only the changed field and applies the returned snapshot', async () => {
    handlers.get_preferences = () => makePreferences();
    const updates: unknown[] = [];
    let serverPreferences = makePreferences();
    handlers.update_preferences = (args) => {
      updates.push(args);
      const { patch } = args as { patch: Partial<Preferences> };
      serverPreferences = { ...serverPreferences, ...patch };
      if ('auto_refresh' in patch) {
        // The response is authoritative: a returned change to another field
        // must also be applied to the UI.
        serverPreferences = { ...serverPreferences, refresh_interval_seconds: 60 };
      }
      return serverPreferences;
    };

    render(<App />);
    await waitForStatus('Stopped');
    const dialog = openPreferences();
    await within(dialog).findByRole('switch', { name: 'Auto-refresh' });

    const interval = within(dialog).getByRole('combobox', { name: 'Refresh interval' });
    expect(
      within(interval)
        .getAllByRole('option')
        .map((option) => Number(option.getAttribute('value'))),
    ).toEqual([5, 10, 30, 60]);
    fireEvent.change(interval, { target: { value: '30' } });
    await waitFor(() => expect(interval).toHaveValue('30'));

    const notifications = within(dialog).getByRole('switch', { name: 'Background notifications' });
    fireEvent.click(notifications);
    await waitFor(() => expect(notifications).not.toBeChecked());

    const confirmStop = within(dialog).getByRole('switch', { name: 'Confirm before stopping' });
    fireEvent.click(confirmStop);
    await waitFor(() => expect(confirmStop).not.toBeChecked());

    const openWindow = within(dialog).getByRole('switch', { name: 'Open window at launch' });
    fireEvent.click(openWindow);
    await waitFor(() => expect(openWindow).toBeChecked());

    const autoRefresh = within(dialog).getByRole('switch', { name: 'Auto-refresh' });
    fireEvent.click(autoRefresh);
    await waitFor(() => expect(autoRefresh).not.toBeChecked());
    await waitFor(() => expect(interval).toHaveValue('60'));

    expect(updates).toEqual([
      { patch: { refresh_interval_seconds: 30 } },
      { patch: { notifications_enabled: false } },
      { patch: { confirm_before_stop: false } },
      { patch: { open_window_at_launch: true } },
      { patch: { auto_refresh: false } },
    ]);
  });

  it('shows the backend refresh interval error and keeps the previous interval', async () => {
    handlers.get_preferences = () => makePreferences();
    handlers.update_preferences = () =>
      Promise.reject(new Error('Refresh interval must be between 5 and 300 seconds.'));

    render(<App />);
    await waitForStatus('Stopped');
    const dialog = openPreferences();
    const interval = await within(dialog).findByRole('combobox', { name: 'Refresh interval' });
    expect(
      within(interval)
        .getAllByRole('option')
        .map((option) => Number(option.getAttribute('value'))),
    ).toEqual([5, 10, 30, 60]);

    fireEvent.change(interval, { target: { value: '30' } });

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Could not update Refresh interval: Refresh interval must be between 5 and 300 seconds.',
    );
    expect(interval).toHaveValue('10');
    expect(interval).toBeEnabled();
  });

  it('tracks saving and error state independently for each control', async () => {
    const pending = deferred<Preferences>();
    handlers.update_preferences = (args) => {
      const { patch } = args as { patch: Partial<Preferences> };
      if ('notifications_enabled' in patch) return pending.promise;
      if ('confirm_before_stop' in patch) return Promise.reject(new Error('Could not write settings'));
      return makePreferences(patch);
    };

    render(<App />);
    await waitForStatus('Stopped');
    const dialog = openPreferences();
    const notifications = await within(dialog).findByRole('switch', { name: 'Background notifications' });
    const autoRefresh = within(dialog).getByRole('switch', { name: 'Auto-refresh' });
    const confirmStop = within(dialog).getByRole('switch', { name: 'Confirm before stopping' });

    fireEvent.click(notifications);
    await waitFor(() => expect(notifications).toBeDisabled());
    expect(notifications).toBeChecked();
    expect(autoRefresh).toBeEnabled();
    expect(confirmStop).toBeEnabled();
    expect(within(dialog).getByText('Saving…')).toBeInTheDocument();

    await act(async () => {
      pending.resolve(makePreferences({ notifications_enabled: false }));
      await Promise.resolve();
    });
    await waitFor(() => expect(notifications).not.toBeChecked());
    expect(notifications).toBeEnabled();
    expect(within(dialog).queryByText('Saving…')).not.toBeInTheDocument();

    fireEvent.click(confirmStop);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Could not update Confirm before stopping: Could not write settings',
    );
    expect(confirmStop).toBeChecked();
    expect(confirmStop).toBeEnabled();
    expect(autoRefresh).toBeEnabled();

    fireEvent.click(autoRefresh);
    await waitFor(() => expect(autoRefresh).not.toBeChecked());
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/Confirm before stopping/);
  });

  it('saves launch at login through the OS command and applies the actual returned value', async () => {
    handlers.get_preferences = () => makePreferences({ launch_at_login: true });
    const pending = deferred<boolean>();
    const launchAtLogin = vi.fn(() => pending.promise);
    handlers.set_launch_at_login = launchAtLogin;

    render(<App />);
    await waitForStatus('Stopped');
    const dialog = openPreferences();
    const launch = await within(dialog).findByRole('switch', { name: 'Launch at login' });
    expect(launch).toBeChecked();

    fireEvent.click(launch);
    await waitFor(() => expect(launchAtLogin).toHaveBeenCalledWith({ enabled: false }));
    expect(launch).toBeDisabled();
    expect(launch).toBeChecked();
    expect(within(dialog).getByText('Saving…')).toBeInTheDocument();
    expect(within(dialog).getByRole('switch', { name: 'Background notifications' })).toBeEnabled();

    await act(async () => {
      pending.resolve(true);
      await Promise.resolve();
    });

    await waitFor(() => expect(launch).not.toBeDisabled());
    expect(launch).toBeChecked();
    expect(within(dialog).queryByText('Saving…')).not.toBeInTheDocument();
    expect(api.invoke).not.toHaveBeenCalledWith('update_preferences', expect.anything());
  });

  it('shows a launch-at-login error and keeps the previous value', async () => {
    handlers.get_preferences = () => makePreferences({ launch_at_login: false });
    handlers.set_launch_at_login = () => Promise.reject(new Error('autostart unavailable'));

    render(<App />);
    await waitForStatus('Stopped');
    const dialog = openPreferences();
    const launch = await within(dialog).findByRole('switch', { name: 'Launch at login' });
    fireEvent.click(launch);

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Could not update Launch at login: autostart unavailable',
    );
    expect(launch).not.toBeChecked();
    expect(launch).not.toBeDisabled();
  });

  it('changes the default profile through the shared selected-profile path', async () => {
    let selected = 'default';
    const profiles = [DEFAULT_PROFILE, DOCKER_PROFILE];
    handlers.list_colima_profiles = () => ({ profiles, selected_profile: selected });
    handlers.set_selected_profile = (args) => {
      selected = (args as { profile: string }).profile;
    };

    render(<App />);
    await waitForStatus('Stopped');
    const dialog = openPreferences();
    const select = await within(dialog).findByRole('combobox', { name: 'Default profile' });
    expect(select).toHaveValue('default');
    expect(
      within(dialog).getByText(
        'The selected profile is remembered across launches and drives the window and menu-bar tray.',
      ),
    ).toBeInTheDocument();

    fireEvent.change(select, { target: { value: 'docker' } });

    await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('set_selected_profile', { profile: 'docker' }));
    await waitFor(() => expect(select).toHaveValue('docker'));
  });

  it('shows the default profile select as busy while its change is pending', async () => {
    const pending = deferred<void>();
    let selected = 'default';
    handlers.list_colima_profiles = () => ({
      profiles: [DEFAULT_PROFILE, DOCKER_PROFILE],
      selected_profile: selected,
    });
    handlers.set_selected_profile = (args) => {
      selected = (args as { profile: string }).profile;
      return pending.promise;
    };

    render(<App />);
    await waitForStatus('Stopped');
    const dialog = openPreferences();
    const select = await within(dialog).findByRole('combobox', { name: 'Default profile' });

    fireEvent.change(select, { target: { value: 'docker' } });
    await waitFor(() => expect(select).toBeDisabled());
    expect(select).toHaveAttribute('aria-busy', 'true');
    expect(within(dialog).getByText('Saving…')).toBeInTheDocument();

    await act(async () => {
      pending.resolve();
      await Promise.resolve();
    });

    await waitFor(() => expect(select).toBeEnabled());
    await waitFor(() => expect(select).toHaveValue('docker'));
    expect(within(dialog).queryByText('Saving…')).not.toBeInTheDocument();
  });

  it('shows a default profile change failure inline in the preferences dialog', async () => {
    const selected = 'default';
    handlers.list_colima_profiles = () => ({
      profiles: [DEFAULT_PROFILE, DOCKER_PROFILE],
      selected_profile: selected,
    });
    handlers.set_selected_profile = () => Promise.reject(new Error('Could not save the selected profile'));

    render(<App />);
    await waitForStatus('Stopped');
    const dialog = openPreferences();
    const select = await within(dialog).findByRole('combobox', { name: 'Default profile' });
    expect(select).toHaveValue('default');

    fireEvent.change(select, { target: { value: 'docker' } });

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Could not update Default profile: Could not save the selected profile',
    );
    expect(select).toHaveValue('default');
    expect(select).toBeEnabled();
    expect(selected).toBe('default');
  });

  it('disables the default profile select when there are no profiles', async () => {
    handlers.list_colima_profiles = () => ({ profiles: [], selected_profile: 'default' });

    render(<App />);
    expect(await screen.findByText(/No Colima profiles were found/)).toBeInTheDocument();
    const dialog = openPreferences();
    const select = await within(dialog).findByRole('combobox', { name: 'Default profile' });
    expect(select).toBeDisabled();
    expect(within(select).getByRole('option', { name: 'No profiles available' })).toBeInTheDocument();
  });

  it('shows the settings path and copies it, including copy errors', async () => {
    const settingsPath = '/Users/test/Library/Application Support/com.colima-manager/settings.json';
    handlers.get_preferences = () => makePreferences({ settings_path: settingsPath });

    render(<App />);
    await waitForStatus('Stopped');
    const dialog = openPreferences();
    await within(dialog).findByRole('switch', { name: 'Launch at login' });
    expect(within(dialog).getByText(settingsPath)).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Copy settings path' }));
    await waitFor(() => expect(clipboardWriteText).toHaveBeenCalledWith(settingsPath));
    expect(await within(dialog).findByText('Settings path copied.')).toBeInTheDocument();

    clipboardWriteText.mockRejectedValueOnce(new Error('clipboard denied'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Copy settings path' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Could not copy the settings path: clipboard denied',
    );
  });

  it('resets preferences, turns off launch at login, and returns to the default profile', async () => {
    let selected = 'docker';
    handlers.list_colima_profiles = () => ({ profiles: [DOCKER_PROFILE, DEFAULT_PROFILE], selected_profile: selected });
    handlers.set_selected_profile = (args) => {
      selected = (args as { profile: string }).profile;
    };
    handlers.get_preferences = () =>
      makePreferences({
        launch_at_login: true,
        auto_refresh: false,
        refresh_interval_seconds: 60,
        notifications_enabled: false,
        confirm_before_stop: false,
        open_window_at_launch: true,
      });
    const reset = vi.fn(() => ({ preferences: makePreferences(), warning: null }));
    handlers.reset_preferences = reset;

    render(<App />);
    await waitForStatus('Stopped');
    const dialog = openPreferences();
    const autoRefresh = await within(dialog).findByRole('switch', { name: 'Auto-refresh' });
    expect(autoRefresh).not.toBeChecked();
    expect(within(dialog).getByRole('switch', { name: 'Launch at login' })).toBeChecked();
    expect(within(dialog).getByRole('combobox', { name: 'Default profile' })).toHaveValue('docker');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Reset to defaults' }));
    expect(reset).not.toHaveBeenCalled();
    expect(within(dialog).getByText(/turn off Launch at login/i)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reset preferences' }));

    await waitFor(() => expect(reset).toHaveBeenCalledTimes(1));
    expect(
      await within(dialog).findByText('Preferences reset to defaults. Launch at login was turned off.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('switch', { name: 'Auto-refresh' })).toBeChecked();
    expect(within(dialog).getByRole('switch', { name: 'Launch at login' })).not.toBeChecked();
    expect(within(dialog).getByRole('combobox', { name: 'Refresh interval' })).toHaveValue('10');

    await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('set_selected_profile', { profile: 'default' }));
    await waitFor(() =>
      expect(within(dialog).getByRole('combobox', { name: 'Default profile' })).toHaveValue('default'),
    );
    expect(api.invoke).not.toHaveBeenCalledWith('update_preferences', expect.anything());
  });

  it('applies the reset snapshot and still returns to the default profile after a partial reset warning', async () => {
    let selected = 'docker';
    handlers.list_colima_profiles = () => ({
      profiles: [DOCKER_PROFILE, DEFAULT_PROFILE],
      selected_profile: selected,
    });
    handlers.set_selected_profile = (args) => {
      selected = (args as { profile: string }).profile;
    };
    handlers.get_preferences = () =>
      makePreferences({
        launch_at_login: true,
        auto_refresh: false,
        refresh_interval_seconds: 60,
        notifications_enabled: false,
        confirm_before_stop: false,
        open_window_at_launch: true,
      });
    const warning = 'Preferences were reset, but launch at login could not be disabled: autostart unavailable';
    handlers.reset_preferences = () => ({
      // Launch at login stays on when disabling it failed.
      preferences: makePreferences({ launch_at_login: true }),
      warning,
    });

    render(<App />);
    await waitForStatus('Stopped');
    const dialog = openPreferences();
    const autoRefresh = await within(dialog).findByRole('switch', { name: 'Auto-refresh' });
    expect(autoRefresh).not.toBeChecked();
    expect(within(dialog).getByRole('combobox', { name: 'Default profile' })).toHaveValue('docker');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Reset to defaults' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reset preferences' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(warning);
    // The backend snapshot is applied immediately, not left stale until restart.
    expect(within(dialog).getByRole('switch', { name: 'Auto-refresh' })).toBeChecked();
    expect(within(dialog).getByRole('combobox', { name: 'Refresh interval' })).toHaveValue('10');
    expect(within(dialog).getByRole('switch', { name: 'Background notifications' })).toBeChecked();
    expect(within(dialog).getByRole('switch', { name: 'Confirm before stopping' })).toBeChecked();
    expect(within(dialog).getByRole('switch', { name: 'Open window at launch' })).not.toBeChecked();
    expect(within(dialog).getByRole('switch', { name: 'Launch at login' })).toBeChecked();
    expect(
      within(dialog).queryByText('Preferences reset to defaults. Launch at login was turned off.'),
    ).not.toBeInTheDocument();

    // The persisted reset succeeded, so the selection still returns to default.
    await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('set_selected_profile', { profile: 'default' }));
    await waitFor(() =>
      expect(within(dialog).getByRole('combobox', { name: 'Default profile' })).toHaveValue('default'),
    );
  });

  it('shows a reset-triggered default profile failure inline and hides the reset success message', async () => {
    handlers.list_colima_profiles = () => ({
      profiles: [DOCKER_PROFILE, DEFAULT_PROFILE],
      selected_profile: 'docker',
    });
    const selection = deferred<void>();
    handlers.set_selected_profile = () => selection.promise;
    handlers.get_preferences = () => makePreferences({ auto_refresh: false });
    handlers.reset_preferences = () => ({ preferences: makePreferences(), warning: null });

    render(<App />);
    await waitForStatus('Stopped');
    const dialog = openPreferences();
    await within(dialog).findByRole('switch', { name: 'Auto-refresh' });
    const select = within(dialog).getByRole('combobox', { name: 'Default profile' });
    expect(select).toHaveValue('docker');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Reset to defaults' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reset preferences' }));

    await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('set_selected_profile', { profile: 'default' }));
    expect(select).toBeDisabled();
    expect(select).toHaveAttribute('aria-busy', 'true');

    await act(async () => {
      selection.reject(new Error('Could not save the selected profile'));
      await Promise.resolve();
    });

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Could not update Default profile: Could not save the selected profile',
    );
    expect(
      within(dialog).queryByText('Preferences reset to defaults. Launch at login was turned off.'),
    ).not.toBeInTheDocument();
    expect(select).toHaveValue('docker');
    expect(select).toBeEnabled();
    expect(within(dialog).getByRole('switch', { name: 'Auto-refresh' })).toBeChecked();
  });

  it('resets to the first profile when no profile named default exists', async () => {
    let selected = 'other';
    const devProfile: ColimaProfile = { ...DOCKER_PROFILE, name: 'dev' };
    const otherProfile: ColimaProfile = { ...DEFAULT_PROFILE, name: 'other' };
    handlers.list_colima_profiles = () => ({
      profiles: [devProfile, otherProfile],
      selected_profile: selected,
    });
    handlers.set_selected_profile = (args) => {
      selected = (args as { profile: string }).profile;
    };
    handlers.reset_preferences = () => ({ preferences: makePreferences(), warning: null });

    render(<App />);
    await waitForStatus('Stopped');
    const dialog = openPreferences();
    await within(dialog).findByRole('switch', { name: 'Auto-refresh' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reset to defaults' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reset preferences' }));

    await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('set_selected_profile', { profile: 'dev' }));
  });

  it('shows a reset error and leaves the previous preferences in place', async () => {
    handlers.get_preferences = () => makePreferences({ auto_refresh: false });
    handlers.reset_preferences = () => Promise.reject(new Error('Could not save the app settings'));

    render(<App />);
    await waitForStatus('Stopped');
    const dialog = openPreferences();
    const autoRefresh = await within(dialog).findByRole('switch', { name: 'Auto-refresh' });
    expect(autoRefresh).not.toBeChecked();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Reset to defaults' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reset preferences' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Could not reset preferences: Could not save the app settings',
    );
    expect(autoRefresh).not.toBeChecked();
    expect(within(dialog).getByRole('button', { name: 'Reset to defaults' })).toBeInTheDocument();
    expect(api.invoke).not.toHaveBeenCalledWith('set_selected_profile', expect.anything());
  });

  it('shows a load error with Retry and reloads the preferences', async () => {
    let attempts = 0;
    handlers.get_preferences = () => {
      attempts += 1;
      return attempts === 1
        ? Promise.reject(new Error('settings store unavailable'))
        : makePreferences({ launch_at_login: true, open_window_at_launch: true });
    };

    render(<App />);
    await waitForStatus('Stopped');
    const dialog = openPreferences();

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Could not load preferences: settings store unavailable',
    );
    expect(within(dialog).queryByRole('switch')).not.toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Retry' }));

    expect(await within(dialog).findByRole('switch', { name: 'Launch at login' })).toBeChecked();
    expect(within(dialog).getByRole('switch', { name: 'Open window at launch' })).toBeChecked();
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
    expect(api.invoke.mock.calls.filter(([command]) => command === 'get_preferences')).toHaveLength(2);
  });

  it('keeps safe default confirmation behavior when preferences fail to load', async () => {
    handlers.list_colima_profiles = () => ({ profiles: [RUNNING_PROFILE], selected_profile: 'default' });
    handlers.get_colima_status = () => RUNNING;
    handlers.get_preferences = () => Promise.reject(new Error('settings unavailable'));

    render(<App />);
    await waitForStatus('Running');
    const dialog = openPreferences();
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Could not load preferences: settings unavailable',
    );
    fireEvent.keyDown(document, { key: 'Escape' });

    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(screen.getByRole('dialog', { name: /Stop profile "default"/ })).toBeInTheDocument();
    expect(api.invoke).not.toHaveBeenCalledWith('colima_stop', expect.anything());
  });
});

describe('preferences behavior', () => {
  it('stops directly when Confirm before stopping is turned off in preferences', async () => {
    handlers.list_colima_profiles = () => ({ profiles: [RUNNING_PROFILE], selected_profile: 'default' });
    handlers.get_colima_status = () => RUNNING;

    render(<App />);
    await waitForStatus('Running');
    const dialog = openPreferences();
    const confirmStop = await within(dialog).findByRole('switch', { name: 'Confirm before stopping' });
    expect(confirmStop).toBeChecked();

    fireEvent.click(confirmStop);
    await waitFor(() => expect(confirmStop).not.toBeChecked());
    expect(api.invoke).toHaveBeenCalledWith('update_preferences', { patch: { confirm_before_stop: false } });

    fireEvent.keyDown(document, { key: 'Escape' });
    const stop = screen.getByRole('button', { name: 'Stop' });
    expect(stop).not.toHaveAttribute('aria-haspopup');
    fireEvent.click(stop);

    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith('colima_stop', { args: { profile: 'default', force: false } }),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('disables timer, focus, and visibility polling when auto-refresh is off', async () => {
    vi.useFakeTimers();
    handlers.get_preferences = () => makePreferences({ auto_refresh: false });
    const getStatus = vi.fn(() => STOPPED);
    handlers.get_colima_status = getStatus;

    render(<App />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByRole('status')).toHaveTextContent('Stopped');
    const initialCalls = getStatus.mock.calls.length;
    expect(initialCalls).toBeGreaterThan(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(getStatus).toHaveBeenCalledTimes(initialCalls);

    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
    expect(getStatus).toHaveBeenCalledTimes(initialCalls);

    expect(listeners.has('colima-status-changed')).toBe(true);
    emit('colima-status-changed', null);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(getStatus.mock.calls.length).toBe(initialCalls + 1);

    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(getStatus.mock.calls.length).toBe(initialCalls + 2);
  });

  it('applies a changed refresh interval to polling without a reload', async () => {
    vi.useFakeTimers();
    let calls = 0;
    handlers.get_colima_status = () => {
      calls += 1;
      return STOPPED;
    };

    render(<App />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByRole('status')).toHaveTextContent('Stopped');
    const baseline = calls;

    const dialog = openPreferences();
    const interval = within(dialog).getByRole('combobox', { name: 'Refresh interval' });
    expect(interval).toHaveValue('10');
    fireEvent.change(interval, { target: { value: '30' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(interval).toHaveValue('30');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Close preferences' }));
    expect(screen.queryByRole('dialog', { name: 'Preferences' })).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(29_000);
    });
    expect(calls).toBe(baseline);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(calls).toBe(baseline + 1);
  });
});

describe('about and updates', () => {
  it('does not check for updates on mount or on a timer', async () => {
    vi.useFakeTimers();
    render(<App />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.getByRole('heading', { name: 'About & updates' })).toBeInTheDocument();
    expect(updaterMock.check).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(STATUS_REFRESH_INTERVAL_MS * 3);
    });
    expect(updaterMock.check).not.toHaveBeenCalled();
  });

  it('shows app and Colima versions and the About controls even when Colima is missing', async () => {
    handlers.list_colima_profiles = () =>
      Promise.reject(new Error('Colima executable not found in PATH. Install Colima or set COLIMA_PATH.'));
    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Set up Colima' })).toBeInTheDocument();
    const about = aboutRegion();
    expect(within(about).getByText('App version')).toBeInTheDocument();
    expect(await within(about).findByText('0.1.0')).toBeInTheDocument();
    expect(await within(about).findByText('0.10.3')).toBeInTheDocument();
    expect(within(about).getByRole('button', { name: 'View repository' })).toBeEnabled();
    expect(within(about).getByRole('button', { name: 'Check for updates' })).toBeEnabled();
    expect(updaterMock.check).not.toHaveBeenCalled();
  });

  it('keeps About visible when Colima is unavailable and shows version fallbacks', async () => {
    handlers.get_colima_status = () => Promise.reject(new Error('permission denied'));
    const pending = deferred<ColimaDiagnostics>();
    handlers.get_diagnostics = () => pending.promise;

    render(<App />);
    await waitForStatus('Unavailable');

    const about = aboutRegion();
    expect(within(about).getAllByText('Checking…')).toHaveLength(2);

    await act(async () => {
      pending.reject(new Error('diagnostics unavailable'));
      await Promise.resolve();
    });

    await waitFor(() => expect(within(about).getAllByText('Unavailable')).toHaveLength(2));
    expect(within(about).getByRole('button', { name: 'Check for updates' })).toBeEnabled();
  });

  it('checks only on request, shows a clear busy state, and reports up to date', async () => {
    const pending = deferred<null>();
    updaterMock.check.mockReturnValue(pending.promise);
    render(<App />);
    await waitForStatus('Stopped');
    const about = aboutRegion();
    const checkButton = within(about).getByRole('button', { name: 'Check for updates' });
    expect(updaterMock.check).not.toHaveBeenCalled();

    fireEvent.click(checkButton);
    const checkingButton = await within(about).findByRole('button', { name: 'Checking for updates…' });
    expect(checkingButton).toBeDisabled();
    expect(checkingButton).toHaveAttribute('aria-busy', 'true');
    expect(updaterMock.check).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve(null);
      await Promise.resolve();
    });
    expect(await within(about).findByRole('status')).toHaveTextContent(/up to date/i);
    expect(within(about).getByRole('button', { name: 'Check for updates' })).toBeEnabled();
  });

  it('shows update details and installs only after confirmation, without relaunching automatically', async () => {
    const update = makeUpdate();
    updaterMock.check.mockResolvedValue(update);
    render(<App />);
    await waitForStatus('Stopped');
    const about = aboutRegion();

    fireEvent.click(within(about).getByRole('button', { name: 'Check for updates' }));
    expect(await within(about).findByRole('heading', { name: /update available/i })).toHaveTextContent('0.2.0');
    expect(within(about).getByText('Release notes')).toBeInTheDocument();
    expect(within(about).getByText(/Faster startup/)).toBeInTheDocument();
    expect(within(about).getByText(/Released/)).toBeInTheDocument();
    expect(about.querySelector('time')).toHaveAttribute('dateTime', '2026-12-20T00:00:00Z');
    expect(update.downloadAndInstall).not.toHaveBeenCalled();
    expect(updaterMock.relaunch).not.toHaveBeenCalled();

    fireEvent.click(within(about).getByRole('button', { name: 'Download and install update' }));

    await waitFor(() => expect(update.downloadAndInstall).toHaveBeenCalledTimes(1));
    expect(await within(about).findByRole('button', { name: 'Restart now' })).toBeInTheDocument();
    expect(updaterMock.relaunch).not.toHaveBeenCalled();
    expect(within(about).queryByRole('button', { name: 'Download and install update' })).not.toBeInTheDocument();
    await waitFor(() => expect(update.close).toHaveBeenCalledTimes(1));

    fireEvent.click(within(about).getByRole('button', { name: 'Restart now' }));
    await waitFor(() => expect(updaterMock.relaunch).toHaveBeenCalledTimes(1));
  });

  it('shows download progress from Started, Progress, and Finished events', async () => {
    const install = deferred<void>();
    let onEvent: DownloadHandler | undefined;
    const update = makeUpdate({
      downloadAndInstall: vi.fn<(_handler?: DownloadHandler) => Promise<void>>((handler) => {
        onEvent = handler;
        return install.promise;
      }),
    });
    updaterMock.check.mockResolvedValue(update);
    render(<App />);
    await waitForStatus('Stopped');
    const about = aboutRegion();

    fireEvent.click(within(about).getByRole('button', { name: 'Check for updates' }));
    fireEvent.click(await within(about).findByRole('button', { name: 'Download and install update' }));
    await waitFor(() => expect(onEvent).toBeTypeOf('function'));
    const emit = onEvent;
    if (!emit) throw new Error('download handler was not registered');

    act(() => emit({ event: 'Started', data: { contentLength: 1000 } }));
    expect(within(about).getByText('Downloading update… 0%')).toBeInTheDocument();
    act(() => emit({ event: 'Progress', data: { chunkLength: 250 } }));
    expect(within(about).getByText('Downloading update… 25%')).toBeInTheDocument();
    act(() => emit({ event: 'Finished' }));
    expect(within(about).getByText('Download complete. Installing update…')).toBeInTheDocument();

    await act(async () => {
      install.resolve(undefined);
      await Promise.resolve();
    });
    expect(await within(about).findByRole('button', { name: 'Restart now' })).toBeInTheDocument();
    expect(updaterMock.relaunch).not.toHaveBeenCalled();
  });

  it('falls back to downloaded bytes when the content length is unavailable', async () => {
    const install = deferred<void>();
    let onEvent: DownloadHandler | undefined;
    const update = makeUpdate({
      downloadAndInstall: vi.fn<(_handler?: DownloadHandler) => Promise<void>>((handler) => {
        onEvent = handler;
        return install.promise;
      }),
    });
    updaterMock.check.mockResolvedValue(update);
    render(<App />);
    await waitForStatus('Stopped');
    const about = aboutRegion();

    fireEvent.click(within(about).getByRole('button', { name: 'Check for updates' }));
    fireEvent.click(await within(about).findByRole('button', { name: 'Download and install update' }));
    await waitFor(() => expect(onEvent).toBeTypeOf('function'));
    const emit = onEvent;
    if (!emit) throw new Error('download handler was not registered');

    act(() => emit({ event: 'Started', data: {} }));
    expect(within(about).getByText('Starting update download…')).toBeInTheDocument();
    act(() => emit({ event: 'Progress', data: { chunkLength: 512 } }));
    expect(within(about).getByText('Downloading update… 512 B downloaded')).toBeInTheDocument();

    await act(async () => {
      install.resolve(undefined);
      await Promise.resolve();
    });
    expect(await within(about).findByRole('button', { name: 'Restart now' })).toBeInTheDocument();
  });

  it('shows an inline alert when checking fails and lets the user retry', async () => {
    updaterMock.check.mockRejectedValueOnce(new Error('network unreachable')).mockResolvedValueOnce(null);
    render(<App />);
    await waitForStatus('Stopped');
    const about = aboutRegion();

    fireEvent.click(within(about).getByRole('button', { name: 'Check for updates' }));
    expect(await within(about).findByRole('alert')).toHaveTextContent(
      'Could not check for updates: network unreachable',
    );
    const retry = within(about).getByRole('button', { name: 'Check for updates' });
    expect(retry).toBeEnabled();

    fireEvent.click(retry);
    expect(await within(about).findByRole('status')).toHaveTextContent(/up to date/i);
    expect(within(about).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps the update available and shows an inline alert when installation fails', async () => {
    const update = makeUpdate();
    update.downloadAndInstall.mockRejectedValueOnce(new Error('signature verification failed'));
    updaterMock.check.mockResolvedValue(update);
    render(<App />);
    await waitForStatus('Stopped');
    const about = aboutRegion();

    fireEvent.click(within(about).getByRole('button', { name: 'Check for updates' }));
    fireEvent.click(await within(about).findByRole('button', { name: 'Download and install update' }));
    expect(await within(about).findByRole('alert')).toHaveTextContent(
      'Could not download and install the update: signature verification failed',
    );
    expect(within(about).getByRole('button', { name: 'Download and install update' })).toBeEnabled();
    expect(update.close).not.toHaveBeenCalled();
    expect(updaterMock.relaunch).not.toHaveBeenCalled();
  });

  it('shows an inline alert when relaunch fails and keeps Restart now available', async () => {
    const update = makeUpdate();
    updaterMock.check.mockResolvedValue(update);
    updaterMock.relaunch.mockRejectedValueOnce(new Error('restart failed'));
    render(<App />);
    await waitForStatus('Stopped');
    const about = aboutRegion();

    fireEvent.click(within(about).getByRole('button', { name: 'Check for updates' }));
    fireEvent.click(await within(about).findByRole('button', { name: 'Download and install update' }));
    fireEvent.click(await within(about).findByRole('button', { name: 'Restart now' }));

    expect(await within(about).findByRole('alert')).toHaveTextContent(
      'Could not restart Colima Manager: restart failed',
    );
    expect(within(about).getByRole('button', { name: 'Restart now' })).toBeEnabled();
  });

  it('disables install and restart while a Colima operation is busy and asks the user to wait', async () => {
    const update = makeUpdate();
    updaterMock.check.mockResolvedValue(update);
    render(<App />);
    await waitForStatus('Stopped');
    const about = aboutRegion();

    fireEvent.click(within(about).getByRole('button', { name: 'Check for updates' }));
    await within(about).findByRole('button', { name: 'Download and install update' });

    let operation = deferred<void>();
    handlers.colima_start = () => operation.promise;
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));

    expect(
      await within(about).findByText('Wait for the current Colima operation to finish before installing the update.'),
    ).toBeInTheDocument();
    expect(within(about).getByRole('button', { name: 'Download and install update' })).toBeDisabled();
    expect(within(about).getByRole('button', { name: 'Check for updates' })).toBeEnabled();
    expect(update.downloadAndInstall).not.toHaveBeenCalled();

    await act(async () => {
      operation.resolve(undefined);
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(within(about).getByRole('button', { name: 'Download and install update' })).toBeEnabled(),
    );

    fireEvent.click(within(about).getByRole('button', { name: 'Download and install update' }));
    await within(about).findByRole('button', { name: 'Restart now' });

    operation = deferred<void>();
    handlers.colima_start = () => operation.promise;
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));

    expect(
      await within(about).findByText(
        'Wait for the current Colima operation to finish before restarting Colima Manager.',
      ),
    ).toBeInTheDocument();
    expect(within(about).getByRole('button', { name: 'Restart now' })).toBeDisabled();
    expect(updaterMock.relaunch).not.toHaveBeenCalled();

    await act(async () => {
      operation.resolve(undefined);
      await Promise.resolve();
    });
    await waitFor(() => expect(within(about).getByRole('button', { name: 'Restart now' })).toBeEnabled());
  });

  it('opens the repository through the backend command and reports failures', async () => {
    render(<App />);
    await waitForStatus('Stopped');
    const about = aboutRegion();

    fireEvent.click(within(about).getByRole('button', { name: 'View repository' }));
    await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('open_repository'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    handlers.open_repository = () => Promise.reject(new Error('no browser available'));
    fireEvent.click(within(about).getByRole('button', { name: 'View repository' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not open the repository: no browser available');
  });

  it('closes a previous update object when checking again and on unmount', async () => {
    const first = makeUpdate({ version: '0.2.0' });
    const second = makeUpdate({ version: '0.3.0' });
    updaterMock.check.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const view = render(<App />);
    await waitForStatus('Stopped');
    const about = aboutRegion();

    fireEvent.click(within(about).getByRole('button', { name: 'Check for updates' }));
    expect(await within(about).findByRole('heading', { name: /update available/i })).toHaveTextContent('0.2.0');
    fireEvent.click(within(about).getByRole('button', { name: 'Check for updates' }));
    expect(await within(about).findByRole('heading', { name: /update available/i })).toHaveTextContent('0.3.0');
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(second.close).not.toHaveBeenCalled();

    view.unmount();
    expect(second.close).toHaveBeenCalledTimes(1);
  });
});
