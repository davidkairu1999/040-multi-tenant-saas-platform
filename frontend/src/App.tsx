import Login from './Login';
import Workspace from './Workspace';
import { useSession } from './useSession';

export default function App() {
  const session = useSession();
  if (session.phase === 'checking' || session.phase === 'signing_out') {
    return (
      <main className="session-gate" aria-live="polite">
        <span className="brand-mark" aria-hidden="true">h</span>
        <h1>{session.phase === 'checking' ? 'Checking your session…' : 'Signing out…'}</h1>
        <p>{session.phase === 'checking' ? 'The workspace opens after the server confirms your memberships.' : 'Workspace data is cleared while the server revokes this session.'}</p>
      </main>
    );
  }
  if (session.phase === 'logout_unconfirmed') {
    return (
      <main className="session-gate">
        <span className="brand-mark" aria-hidden="true">h</span>
        <h1>Sign-out is not confirmed.</h1>
        <p role="alert">{session.notice}</p>
        <button onClick={() => void session.logout()}>Retry sign out</button>
      </main>
    );
  }
  if (session.phase !== 'authenticated' || !session.profile) {
    return <Login notice={session.notice} onLogin={session.login} />;
  }
  return (
    <Workspace
      key={session.epoch}
      profile={session.profile}
      notice={session.notice}
      onSignOut={() => void session.logout()}
      onAccessError={session.onAccessError}
    />
  );
}
