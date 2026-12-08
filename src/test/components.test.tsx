import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConfigBanner } from '../components/ConfigBanner';
import { ConnectionStatus } from '../components/ConnectionStatus';
import { EmptyState, ErrorState, LoadingState } from '../components/States';
import type { ConnectionResult } from '../lib/connection';

const okConfig = { status: 'ok', url: 'https://abc.supabase.co', key: 'sb_publishable_x' } as const;

describe('state components', () => {
  it('loading state is announced politely', () => {
    render(<LoadingState label="Fetching posts…" />);
    expect(screen.getByRole('status')).toHaveTextContent('Fetching posts…');
  });

  it('error state is an alert and offers retry', async () => {
    const onRetry = vi.fn();
    render(<ErrorState onRetry={onRetry}>Boom</ErrorState>);
    expect(screen.getByRole('alert')).toHaveTextContent('Boom');
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('empty state shows its title, text and action', () => {
    render(<EmptyState title="Nothing yet" action={<button>Do it</button>}>Explanation</EmptyState>);
    expect(screen.getByText('Nothing yet')).toBeInTheDocument();
    expect(screen.getByText('Explanation')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Do it' })).toBeInTheDocument();
  });
});

describe('ConfigBanner', () => {
  it('renders nothing when configured', () => {
    const { container } = render(<ConfigBanner config={okConfig} />);
    expect(container).toBeEmptyDOMElement();
  });
  it('names the missing variables', () => {
    render(<ConfigBanner config={{ status: 'missing', missing: ['VITE_SUPABASE_URL'] }} />);
    expect(screen.getByRole('status')).toHaveTextContent('VITE_SUPABASE_URL');
  });
  it('raises an alert for an invalid config', () => {
    render(<ConfigBanner config={{ status: 'invalid', problems: ['Bad key'] }} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Bad key');
  });
});

describe('ConnectionStatus', () => {
  it('shows loading, then connected', async () => {
    let resolve!: (r: ConnectionResult) => void;
    const check = vi.fn(() => new Promise<ConnectionResult>((r) => (resolve = r)));
    render(<ConnectionStatus config={okConfig} check={check} />);
    expect(screen.getByRole('status')).toHaveTextContent(/Checking the connection/);
    resolve({ ok: true, checkedAt: new Date() });
    expect(await screen.findByText('Connected')).toBeInTheDocument();
    expect(check).toHaveBeenCalledWith('https://abc.supabase.co', 'sb_publishable_x');
  });

  it('shows the error and retries', async () => {
    const check = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, reason: 'Project paused', checkedAt: new Date() })
      .mockResolvedValueOnce({ ok: true, checkedAt: new Date() });
    render(<ConnectionStatus config={okConfig} check={check} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Project paused');
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByText('Connected')).toBeInTheDocument();
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('does not call the network when unconfigured', async () => {
    const check = vi.fn();
    render(<ConnectionStatus config={{ status: 'missing', missing: ['VITE_SUPABASE_URL'] }} check={check} />);
    expect(screen.getByText('No Supabase project configured')).toBeInTheDocument();
    await waitFor(() => expect(check).not.toHaveBeenCalled());
  });
});
