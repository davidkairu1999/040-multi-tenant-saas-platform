import { useState } from 'react';
import type { FormEvent } from 'react';
import { messageFor, usernamePattern } from './api';

export default function Login({ onLogin, notice }: {
  onLogin: (username: string, password: string) => Promise<void>;
  notice: string;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError('');
    if (!usernamePattern.test(username) || !password || password.length > 128) {
      setPassword('');
      setError('Unable to sign in. Check the required fields.');
      return;
    }
    setBusy(true);
    // Invoke the request, then clear the controlled field before awaiting it.
    // Disposable credentials never enter persistent storage or diagnostics.
    const attempt = onLogin(username, password);
    setPassword('');
    try {
      await attempt;
    } catch (caught) {
      setError(messageFor(caught));
    } finally {
      setPassword('');
      setBusy(false);
    }
  }

  return (
    <main className="login-shell">
      <section className="login-story" aria-labelledby="welcome-heading">
        <a href="#sign-in" className="brand"><span className="brand-mark" aria-hidden="true">h</span>harbor<span>.</span></a>
        <div className="login-intro">
          <p className="eyebrow">ROOM FOR FOCUSED WORK</p>
          <h1 id="welcome-heading">Separate spaces.<br />A shared sense<br />of progress.</h1>
          <p>A local project workspace with clear tenant boundaries, focused tasks, and roles enforced by the server.</p>
        </div>
        <div className="workspace-illustration" aria-hidden="true">
          <div><span>ATLAS DEMO</span><i /><i /><i /><b>01</b></div>
          <div><span>CEDAR DEMO</span><i /><i /><i /><b>02</b></div>
          <p>Independent workspaces. Authorized access.</p>
        </div>
        <p className="login-footnote">Fictional teams. Local demonstration only.</p>
      </section>
      <section className="login-form-panel" id="sign-in" aria-labelledby="sign-in-heading">
        <div className="local-pill"><b />LOCAL WORKSPACE</div>
        <p className="eyebrow">WELCOME TO HARBOR</p>
        <h2 id="sign-in-heading">Sign in to your workspace.</h2>
        <p className="login-description">Use the disposable credentials generated for this local demonstration. No real identities or organizations.</p>
        {notice && <p className="notice" role="status">{notice}</p>}
        <form onSubmit={submit}>
          <label>Username<input autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={28} required value={username} disabled={busy} onChange={e => setUsername(e.target.value)} /></label>
          <label>Password<input type="password" autoComplete="current-password" maxLength={128} required value={password} disabled={busy} onChange={e => setPassword(e.target.value)} /></label>
          {error && <p className="error" role="alert">{error}</p>}
          <button disabled={busy || !username || !password}>{busy ? 'Signing in…' : 'Sign in'}<span aria-hidden="true"> →</span></button>
          <p className="login-status" role="status">{busy ? 'Checking your local session…' : ''}</p>
        </form>
        <div className="login-boundary"><span aria-hidden="true">◇</span><p>Your server-confirmed memberships determine which tenant workspaces are available.</p></div>
      </section>
    </main>
  );
}
