import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import type { APIRequestContext, APIResponse, BrowserContext, Page } from '@playwright/test';

export const mutationHeaders = { Origin: 'http://127.0.0.1:8040', 'X-Requested-With': 'Project100' };
const privateValues = new Set<string>();
type Credential = { id: string; username: string; password: string };
export function safeCheck(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
async function credential(id: string): Promise<Credential> {
  try {
    const path = resolve('../.qa/e2e-credentials.json');
    const metadata = await stat(path);
    safeCheck((metadata.mode & 0o777) === 0o600 && metadata.isFile(), 'Private credential file permissions are invalid.');
    safeCheck(await realpath(path) === path, 'Private credential path is invalid.');
    const data = JSON.parse(await readFile(path, 'utf8')) as { users: Credential[] };
    const entry = data.users.find(user => user.id === id);
    safeCheck(Boolean(entry && typeof entry.password === 'string' && entry.password.length > 20), 'Private fixture credentials are unavailable.');
    privateValues.add(entry!.password);
    return entry!;
  } catch { throw new Error('Private fixture credential loading failed.'); }
}
export async function safeRequest(request: APIRequestContext, url: string, options?: Parameters<APIRequestContext['fetch']>[1]): Promise<APIResponse> {
  try { return await request.fetch(url, options); }
  catch { throw new Error('HTTP operation failed; sensitive transport diagnostics suppressed.'); }
}
async function rememberSession(context: BrowserContext) {
  try {
    for (const cookie of await context.cookies()) if (cookie.name === 'project100_session') privateValues.add(cookie.value);
  } catch { throw new Error('Session inspection failed.'); }
}
export async function login(page: Page, id: string) {
  try {
    const entry = await credential(id);
    await page.goto('/');
    await page.getByLabel('Username', { exact: true }).fill(entry.username);
    await page.getByLabel('Password', { exact: true }).fill(entry.password);
    const pending = page.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/login' && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    safeCheck((await pending).status() === 200, 'Authentication did not succeed.');
    await page.getByRole('heading', { name: 'A clear view of your work.', exact: true }).waitFor();
    safeCheck(await page.getByLabel('Password', { exact: true }).count() === 0, 'Authenticated workspace retained a password field.');
    await rememberSession(page.context());
  } catch { throw new Error('Browser sign-in failed; credential diagnostics suppressed.'); }
  finally {
    try { if (await page.getByLabel('Password', { exact: true }).count()) await page.getByLabel('Password', { exact: true }).fill('', { timeout: 1000 }); }
    catch { /* The fixed error above is the only authentication diagnostic. */ }
  }
}
export async function invalidLogin(page: Page) {
  let stage = 'private fixture loading';
  try {
    const entry = await credential('u1');
    stage = 'opening login';
    await page.goto('/');
    stage = 'entering synthetic username';
    await page.getByLabel('Username', { exact: true }).fill(entry.username);
    stage = 'entering disposable password';
    await page.getByLabel('Password', { exact: true }).fill(`${entry.password}X`);
    privateValues.add(`${entry.password}X`);
    const pending = page.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/login' && response.request().method() === 'POST');
    stage = 'submitting login';
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    stage = 'waiting for generic rejection';
    const response = await pending;
    stage = 'checking generic rejection';
    safeCheck(response.status() === 401, 'Invalid credentials were not rejected.');
    stage = 'checking generic visible failure';
    await page.getByRole('alert').waitFor({ timeout: 5000 });
    safeCheck(await page.getByRole('alert').textContent() === 'Unable to sign in with those credentials.', 'Login failure was not generic.');
    stage = 'checking cleared password field';
    const remaining = await page.getByLabel('Password', { exact: true }).inputValue({ timeout: 5000 });
    safeCheck(remaining === '', 'Password was not cleared after failed authentication.');
  } catch { throw new Error(`Invalid-login verification failed during ${stage}; credential diagnostics suppressed.`); }
  finally { try { if (await page.getByLabel('Password', { exact: true }).count()) await page.getByLabel('Password', { exact: true }).fill('', { timeout: 1000 }); } catch { /* No credential diagnostics. */ } }
}
export async function malformedLogin(request: APIRequestContext) {
  try {
    const entry = await credential('u1');
    const response = await safeRequest(request, '/api/auth/login', { method: 'POST', headers: mutationHeaders, data: { username: entry.username, password: entry.password, extra: true } });
    safeCheck(response.status() === 422 && await response.text() === '{"detail":"Invalid request"}', 'Malformed authentication was not generically rejected.');
  } catch { throw new Error('Authentication validation check failed; input diagnostics suppressed.'); }
}
export async function checkCookieMetadata(context: BrowserContext) {
  try {
    const cookie = (await context.cookies()).find(value => value.name === 'project100_session');
    safeCheck(Boolean(cookie && cookie.httpOnly && cookie.sameSite === 'Strict' && cookie.path === '/' && !cookie.secure && cookie.value.length === 43), 'Session cookie attributes are invalid.');
  } catch { throw new Error('Session cookie metadata verification failed.'); }
}
export async function revokedCookieStatus(context: BrowserContext): Promise<number> {
  try {
    const cookie = (await context.cookies()).find(value => value.name === 'project100_session');
    safeCheck(Boolean(cookie), 'Session cookie missing before revocation.');
    const result = await safeRequest(context.request, '/api/auth/logout', { method: 'POST', headers: mutationHeaders, data: {} });
    safeCheck(result.status() === 204, 'Session revocation failed.');
    await context.addCookies([cookie!]);
    return (await safeRequest(context.request, '/api/auth/me')).status();
  } catch { throw new Error('Revoked-session verification failed; session diagnostics suppressed.'); }
}
export async function inspectEvidence() {
  try {
    async function walk(path: string): Promise<void> {
      const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        const current = join(path, entry.name);
        if (entry.isDirectory()) await walk(current);
        else if (entry.isFile()) {
          safeCheck(!/\.(zip|webm|har)$/i.test(entry.name), 'Unexpected sensitive browser artifact generated.');
          const bytes = await readFile(current);
          for (const value of privateValues) safeCheck(!bytes.includes(Buffer.from(value)) && !bytes.includes(Buffer.from(encodeURIComponent(value))), 'Sensitive value detected in generated evidence.');
        }
      }
    }
    await walk(resolve('test-results'));
    await walk(resolve('playwright-report'));
    await walk(resolve('../docs/screenshots'));
    const log = await readFile(resolve('../.qa/browser-run.log')).catch(() => Buffer.alloc(0));
    for (const value of privateValues) safeCheck(!log.includes(Buffer.from(value)) && !log.includes(Buffer.from(encodeURIComponent(value))), 'Sensitive value detected in browser diagnostics.');
  } catch { throw new Error('Secret-safe browser evidence inspection failed.'); }
}
