import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { STATUS_REFRESH_INTERVAL_MS } from './hooks/useColima';
import {
  ONBOARDING_STORAGE_KEY,
  type ColimaDiagnostics,
  type ColimaProfile,
  type ColimaProfileList,
  type ColimaStatus,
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
};

const RUNNING: ColimaStatus = {
  active: true,
  container_runtime: 'docker',
  cpu: 4,
  memory: '8 GB',
  disk: '100 GB',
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

function defaultHandlers(): Record<string, Handler> {
  return {
    list_colima_profiles: () => PROFILE_LIST,
    get_colima_status: () => STOPPED,
    get_diagnostics: () => DIAGNOSTICS,
    colima_start: () => undefined,
    colima_stop: () => undefined,
    set_selected_profile: () => undefined,
    cancel_colima_operation: () => true,
    open_install_guide: () => undefined,
    open_update_guide: () => undefined,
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
