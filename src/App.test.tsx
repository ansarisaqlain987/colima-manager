import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { STATUS_REFRESH_INTERVAL_MS } from './hooks/useColima';
import { ONBOARDING_STORAGE_KEY, type ColimaStatus } from './lib/colima';

const api = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: api.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: api.listen }));

type EventHandler = (_event: { payload: unknown }) => void;

let listeners: Map<string, EventHandler>;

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

beforeEach(() => {
  api.invoke.mockReset();
  api.listen.mockReset();
  listeners = new Map();
  api.listen.mockImplementation((name: string, handler: EventHandler) => {
    listeners.set(name, handler);
    return Promise.resolve(() => {
      if (listeners.get(name) === handler) listeners.delete(name);
    });
  });
  localStorage.setItem(ONBOARDING_STORAGE_KEY, '1');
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

describe('status rendering', () => {
  it('shows running details from get_colima_status', async () => {
    api.invoke.mockResolvedValueOnce(RUNNING);
    render(<App />);

    expect(await screen.findByText('Running')).toBeInTheDocument();
    expect(screen.getByText('docker')).toBeInTheDocument();
    expect(screen.getByText('8 GB')).toBeInTheDocument();
    expect(screen.getByText('100 GB')).toBeInTheDocument();
    expect(api.invoke).toHaveBeenCalledWith('get_colima_status');
    expect(screen.getAllByRole('button', { name: 'Refresh status' })).toHaveLength(1);
  });

  it('announces loading and the current status with a live region', async () => {
    let resolveStatus!: (_status: ColimaStatus) => void;
    api.invoke.mockImplementationOnce(
      () =>
        new Promise<ColimaStatus>((resolve) => {
          resolveStatus = resolve;
        }),
    );
    render(<App />);

    expect(screen.getByRole('status')).toHaveTextContent('Checking Colima status...');
    await act(async () => {
      resolveStatus(STOPPED);
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Stopped'));
  });

  it('shows Unavailable and no Start button when the status call fails', async () => {
    api.invoke.mockRejectedValueOnce(new Error('colima not installed'));
    render(<App />);

    expect(await screen.findByText('Unavailable')).toBeInTheDocument();
    expect(screen.getByText('colima not installed')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});

describe('operation state', () => {
  it('keeps an action error after a successful status refresh until dismissed', async () => {
    api.invoke.mockResolvedValueOnce(STOPPED);
    render(<App />);
    await screen.findByText('Stopped');

    api.invoke.mockRejectedValueOnce(new Error('Start failed badly'));
    api.invoke.mockResolvedValueOnce(STOPPED);
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));

    expect(await screen.findByText('Start failed badly')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled());

    api.invoke.mockResolvedValueOnce(RUNNING);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    expect(await screen.findByText('Running')).toBeInTheDocument();
    expect(screen.getByText('Start failed badly')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('Start failed badly')).not.toBeInTheDocument();
  });

  it('keeps controls disabled until the post-action status refresh finishes', async () => {
    api.invoke.mockResolvedValueOnce(STOPPED);
    render(<App />);
    await screen.findByText('Stopped');

    let resolveStart!: () => void;
    let resolveRefresh!: (_status: ColimaStatus) => void;
    api.invoke.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveStart = resolve;
        }),
    );
    api.invoke.mockImplementationOnce(
      () =>
        new Promise<ColimaStatus>((resolve) => {
          resolveRefresh = resolve;
        }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(screen.getByRole('button', { name: 'Starting...' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Refresh status' })).toBeDisabled();

    await act(async () => {
      resolveStart();
      await Promise.resolve();
    });
    await waitFor(() => expect(api.invoke).toHaveBeenCalledTimes(3));
    expect(screen.getByRole('button', { name: 'Starting...' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Refresh status' })).toBeDisabled();

    await act(async () => {
      resolveRefresh(RUNNING);
      await Promise.resolve();
    });
    expect(await screen.findByText('Running')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh status' })).toBeEnabled();
  });

  it('ignores a stale status response', async () => {
    let resolveFirst!: (_status: ColimaStatus) => void;
    let resolveSecond!: (_status: ColimaStatus) => void;
    api.invoke
      .mockImplementationOnce(
        () =>
          new Promise<ColimaStatus>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<ColimaStatus>((resolve) => {
            resolveSecond = resolve;
          }),
      );
    render(<App />);

    await waitFor(() => expect(api.invoke).toHaveBeenCalledTimes(1));
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
    await waitFor(() => expect(api.invoke).toHaveBeenCalledTimes(2));

    await act(async () => {
      resolveSecond(RUNNING);
      await Promise.resolve();
    });
    expect(await screen.findByText('Running')).toBeInTheDocument();

    await act(async () => {
      resolveFirst(STOPPED);
      await Promise.resolve();
    });
    expect(screen.getByText('Running')).toBeInTheDocument();
    expect(screen.queryByText('Stopped')).not.toBeInTheDocument();
  });
});

describe('refresh behavior', () => {
  it('refreshes on focus and on backend status-change events', async () => {
    api.invoke.mockResolvedValueOnce(STOPPED);
    render(<App />);
    await screen.findByText('Stopped');

    api.invoke.mockResolvedValueOnce(RUNNING);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
    expect(await screen.findByText('Running')).toBeInTheDocument();

    api.invoke.mockResolvedValueOnce(STOPPED);
    await waitFor(() => expect(listeners.has('colima-status-changed')).toBe(true));
    emit('colima-status-changed', null);
    expect(await screen.findByText('Stopped')).toBeInTheDocument();
  });

  it('polls while the window is visible', async () => {
    vi.useFakeTimers();
    api.invoke.mockResolvedValueOnce(STOPPED).mockResolvedValueOnce(RUNNING);
    render(<App />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText('Stopped')).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(STATUS_REFRESH_INTERVAL_MS);
    });
    expect(screen.getByText('Running')).toBeInTheDocument();
  });

  it('shows a tray error in the action alert', async () => {
    api.invoke.mockResolvedValueOnce(STOPPED);
    render(<App />);
    await screen.findByText('Stopped');
    await waitFor(() => expect(listeners.has('colima-error')).toBe(true));

    api.invoke.mockResolvedValueOnce(STOPPED);
    emit('colima-error', 'Start failed from the tray');

    expect(await screen.findByRole('alert')).toHaveTextContent('Start failed from the tray');
  });

  it('collects streamed operation output and copies it', async () => {
    api.invoke.mockResolvedValueOnce(STOPPED);
    render(<App />);
    await screen.findByText('Stopped');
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

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Copy log' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('Provisioning VM\nstderr: warning: low disk'));
  });
});

describe('onboarding and start options', () => {
  it('shows the welcome card only until dismissed', async () => {
    localStorage.removeItem(ONBOARDING_STORAGE_KEY);
    api.invoke.mockResolvedValueOnce(STOPPED);
    render(<App />);

    expect(await screen.findByText('Welcome to Colima Manager')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss welcome' }));
    expect(screen.queryByText('Welcome to Colima Manager')).not.toBeInTheDocument();
    expect(localStorage.getItem(ONBOARDING_STORAGE_KEY)).toBe('1');
  });

  it('passes start options to colima_start', async () => {
    api.invoke.mockResolvedValueOnce(STOPPED);
    render(<App />);
    await screen.findByText('Stopped');

    fireEvent.click(screen.getByText('Start options'));
    fireEvent.change(screen.getByLabelText('CPUs'), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText('Memory (GiB)'), { target: { value: '8' } });
    fireEvent.change(screen.getByLabelText('Architecture'), { target: { value: 'aarch64' } });

    api.invoke.mockResolvedValueOnce(undefined);
    api.invoke.mockResolvedValueOnce(STOPPED);
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));

    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith('colima_start', {
        args: { cpu: 4, memory: 8, arch: 'aarch64' },
      }),
    );
  });
});
