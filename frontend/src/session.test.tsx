import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, profileSchema } from './api';
import type { Profile } from './api';
import fixtures from './test-fixtures.json';
import Login from './Login';
import { useSession } from './useSession';

function profile() {
  return profileSchema.parse({ ...fixtures.ownerProfile, expires_at: new Date(Date.now() + 3600000).toISOString() });
}
function waitAuth(check: () => void) {
  return waitFor(check, { onTimeout: () => new Error('Authentication state did not settle.') });
}

function safeCheck(value: boolean, message: string) {
  if (!value) throw new Error(message);
}
// Filled authentication fields are exercised inside a fixed-error boundary.
// Never snapshot credentials or allow a locator/action exception to print them.
function submitDisposable(form: HTMLFormElement, username: HTMLInputElement, password: HTMLInputElement, secret: string) {
  try {
    fireEvent.change(username, { target: { value: 'SYN-ATLAS-OWNER' } });
    fireEvent.change(password, { target: { value: secret } });
    fireEvent.submit(form);
  } catch {
    password.value = '';
    throw new Error('Disposable authentication interaction failed.');
  }
}
afterEach(() => vi.restoreAllMocks());

describe('secret-safe login surface', () => {
  it('clears the password immediately while authentication is still pending', async () => {
    const secret = crypto.randomUUID();
    let complete!: () => void;
    let accepted = false;
    const login = (username: string, password: string) => {
      accepted = username === 'SYN-ATLAS-OWNER' && password === secret;
      return new Promise<void>(resolve => { complete = resolve; });
    };
    render(<Login onLogin={login} notice="" />);
    const username = screen.getByRole('textbox', { name: 'Username' }) as HTMLInputElement;
    const password = screen.getByLabelText('Password') as HTMLInputElement;
    submitDisposable(username.form!, username, password, secret);
    safeCheck(accepted, 'The disposable login input was not submitted correctly.');
    safeCheck(password.value === '', 'The password field was not cleared promptly.');
    safeCheck(!document.body.textContent?.includes(secret), 'A credential appeared in visible content.');
    expect(screen.getByRole('button', { name: 'Signing in…' })).toBeDisabled();
    await act(async () => complete());
    safeCheck(password.value === '', 'The password field was repopulated after login.');
  });

  it('shows a fixed failure without reflecting a raw exception or retaining a password', async () => {
    const secret = crypto.randomUUID();
    render(<Login onLogin={async () => { throw new Error(secret); }} notice="" />);
    const username = screen.getByRole('textbox', { name: 'Username' }) as HTMLInputElement;
    const password = screen.getByLabelText('Password') as HTMLInputElement;
    submitDisposable(username.form!, username, password, secret);
    await waitAuth(() => safeCheck(document.querySelector('[role="alert"]') !== null, 'A safe login failure was not displayed.'));
    safeCheck(!document.body.textContent?.includes(secret), 'The login failure reflected a credential.');
    safeCheck(password.value === '', 'A failed attempt retained the password.');
    expect(screen.getByRole('alert')).toHaveTextContent('The request could not be completed. Please retry.');
  });

  it('rejects a noncanonical username with a generic message and no authentication call', async () => {
    const login = vi.fn();
    render(<Login onLogin={login} notice="" />);
    const username = screen.getByRole('textbox', { name: 'Username' }) as HTMLInputElement;
    fireEvent.change(username, { target: { value: 'not-a-synthetic-user' } });
    fireEvent.submit(username.form!);
    expect(login).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Unable to sign in. Check the required fields.');
  });
});

describe('session generation and revocation', () => {
  it('gates the workspace until the authenticated profile arrives', async () => {
    let complete!: (value: Profile) => void;
    vi.spyOn(api, 'me').mockImplementation(() => new Promise(resolve => { complete = resolve; }));
    const { result } = renderHook(useSession);
    expect(result.current.phase).toBe('checking');
    expect(result.current.profile).toBeNull();
    await act(async () => complete(profile()));
    expect(result.current.phase).toBe('authenticated');
    expect(result.current.profile?.memberships).toEqual(fixtures.ownerProfile.memberships);
  });

  it('keeps cached data unavailable when profile checking fails', async () => {
    vi.spyOn(api, 'me').mockRejectedValue(new ApiError('Unable to reach the local server. Please retry.', 0));
    const { result } = renderHook(useSession);
    await waitAuth(() => expect(result.current.phase).toBe('anonymous'));
    expect(result.current.profile).toBeNull();
    expect(result.current.notice).toContain('Unable to reach');
  });

  it('clears a confirmed session on401 and refreshes memberships only after403', async () => {
    const memberProfile = { ...profile(), memberships: profile().memberships.map(item => ({ ...item, role: 'member' as const })) };
    vi.spyOn(api, 'me').mockResolvedValueOnce(profile()).mockResolvedValueOnce(memberProfile);
    const { result } = renderHook(useSession);
    await waitAuth(() => expect(result.current.phase).toBe('authenticated'));
    const firstEpoch = result.current.epoch;
    await act(async () => { result.current.onAccessError(new ApiError('Forbidden', 403)); });
    await waitAuth(() => expect(result.current.profile?.memberships[0].role).toBe('member'));
    expect(result.current.epoch).toBeGreaterThan(firstEpoch);
    act(() => { result.current.onAccessError(new ApiError('Expired', 401)); });
    expect(result.current.profile).toBeNull();
    expect(result.current.phase).toBe('anonymous');
    expect(result.current.notice).toContain('session has expired');
  });

  it('locks immediately on logout failure and only confirms revocation after retry succeeds', async () => {
    vi.spyOn(api, 'me').mockResolvedValue(profile());
    vi.spyOn(api, 'logout').mockRejectedValueOnce(new ApiError('Network unavailable', 0)).mockResolvedValueOnce(undefined);
    const { result } = renderHook(useSession);
    await waitAuth(() => expect(result.current.phase).toBe('authenticated'));
    await act(async () => { await result.current.logout(); });
    expect(result.current.profile).toBeNull();
    expect(result.current.phase).toBe('logout_unconfirmed');
    expect(result.current.notice).toContain('could not be confirmed');
    expect(api.me).toHaveBeenCalledOnce();
    await act(async () => { await result.current.logout(); });
    expect(result.current.phase).toBe('anonymous');
    expect(result.current.notice).toContain('server session has been revoked');
  });

  it('ignores a late authenticated profile after logout', async () => {
    let complete!: (value: Profile) => void;
    const read = vi.spyOn(api, 'me').mockImplementation(() => new Promise(resolve => { complete = resolve; }));
    vi.spyOn(api, 'logout').mockResolvedValue(undefined);
    const { result } = renderHook(useSession);
    await act(async () => { await result.current.logout(); });
    expect(read.mock.calls[0][0]?.aborted).toBe(true);
    await act(async () => complete(profile()));
    expect(result.current.profile).toBeNull();
    expect(result.current.phase).toBe('anonymous');
  });

  it('does not allow a late login completion to restore a signed-out session', async () => {
    vi.spyOn(api, 'me').mockRejectedValue(new ApiError('Authentication required', 401));
    let complete!: (value: Profile) => void;
    vi.spyOn(api, 'login').mockImplementation(() => new Promise(resolve => { complete = resolve; }));
    vi.spyOn(api, 'logout').mockResolvedValue(undefined);
    const { result } = renderHook(useSession);
    await waitAuth(() => expect(result.current.phase).toBe('anonymous'));
    const secret = crypto.randomUUID();
    let attempt!: Promise<void>;
    act(() => { attempt = result.current.login('SYN-ATLAS-OWNER', secret); });
    await act(async () => { await result.current.logout(); });
    await act(async () => { complete(profile()); await attempt; });
    safeCheck(result.current.profile === null && result.current.phase === 'anonymous', 'A late login restored a signed-out session.');
  });
});
