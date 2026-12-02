import { expect, test } from '@playwright/test';
import type { APIRequestContext, Page, Route } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mkdir, readdir, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { checkCookieMetadata, inspectEvidence, invalidLogin, login, malformedLogin, mutationHeaders, revokedCookieStatus, safeCheck, safeRequest } from './auth';

type Project = { id: string; tenant_id: string; name: string; description: string; revision: number; task_count: number };
type Task = { id: string; tenant_id: string; project_id: string; title: string; description: string; status: string; assigned_user_id: string | null; revision: number };
const projects = (tenant: string) => `/api/tenants/${tenant}/projects`;
const tasks = (tenant: string, project: string) => `${projects(tenant)}/${project}/tasks`;
const body = { title: 'Fictional browser task', description: 'Local synthetic record.', status: 'todo', assigned_user_id: null };
async function get<T>(request: APIRequestContext, path: string): Promise<T> { const response = await safeRequest(request, path); expect(response.status()).toBe(200); return await response.json() as T; }
async function write(request: APIRequestContext, method: string, path: string, data: unknown) { return safeRequest(request, path, { method, headers: mutationHeaders, data }); }
async function selectProject(page: Page, id: string) { await page.getByRole('button', { name: new RegExp(`^Open project ${id}: `) }).click(); await expect(page.getByRole('table', { name: 'Tasks in selected project', exact: true })).toBeVisible(); }
async function fetchRoute(route: Route) { try { return await route.fetch(); } catch { throw new Error('Intercepted HTTP operation failed; transport diagnostics suppressed.'); } }
async function saveDialog(page: Page, label: string, path: string, method: string, status: number) {
  const pending = page.waitForResponse(response => new URL(response.url()).pathname === path && response.request().method() === method);
  await page.getByRole('dialog').getByRole('button', { name: label, exact: true }).click();
  const response = await pending; expect(response.status()).toBe(status); return response;
}
async function expireOwnedSessions(user: string) {
  try {
    const qa = await realpath(resolve('../.qa'));
    const directories = (await readdir(qa, { withFileTypes: true })).filter(entry => entry.isDirectory() && entry.name.startsWith('browser-')).map(entry => entry.name);
    safeCheck(directories.length === 1, 'Browser-owned database is ambiguous.');
    const database = await realpath(resolve(qa, directories[0], 'browser.sqlite3'));
    safeCheck(database.startsWith(`${qa}/browser-`), 'Browser-owned database escaped its scope.');
    await promisify(execFile)(resolve('../backend/.venv/bin/python'), ['-c', 'import sqlite3,sys\nwith sqlite3.connect(sys.argv[1]) as c: c.execute("UPDATE sessions SET created_at=1,expires_at=2 WHERE user_id=?", (sys.argv[2],))', database, user]);
  } catch { throw new Error('Owned expired-session fixture setup failed.'); }
}

test.afterEach(async ({ page }) => { try { await write(page.request, 'POST', '/api/auth/logout', {}); } catch { /* Context disposal still removes local client state. */ } });
test.afterAll(async () => { await inspectEvidence(); });

for (const width of [375, 768, 1440]) {
  test(`authenticated pristine ${width}px accessibility, keyboard, overflow and screenshot`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    let pageErrors = 0; page.on('pageerror', () => { pageErrors += 1; });
    await login(page, 'u1'); await page.reload();
    await expect(page.getByRole('heading', { name: 'A clear view of your work.', exact: true })).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to tenant workspace', exact: true })).toBeFocused();
    await page.keyboard.press('Enter'); await selectProject(page, 'p1');
    const records = await get<Task[]>(page.request, tasks('t1', 'p1'));
    expect(records.map(task => [task.id, task.status])).toEqual([['k1', 'todo'], ['k2', 'in_progress'], ['k3', 'done']]);
    await expect(page.getByRole('table', { name: 'Tasks in selected project', exact: true }).locator('tbody tr')).toHaveCount(3);
    await expect(page.getByLabel('Tenant', { exact: true }).locator('option')).toHaveCount(1);
    await checkCookieMetadata(page.context());
    expect(await page.evaluate(() => !document.cookie.includes('project100_session') && localStorage.length === 0 && sessionStorage.length === 0)).toBe(true);
    await page.getByRole('button', { name: 'Create task', exact: true }).click();
    await expect(page.getByRole('dialog').getByLabel('Task title', { exact: true })).toBeFocused();
    await page.keyboard.press('Escape'); await expect(page.getByRole('dialog')).toHaveCount(0);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(pageErrors).toBe(0);
    safeCheck(await page.locator('input[type=password]').count() === 0, 'Screenshot refused because a password field exists.');
    await page.evaluate(() => document.fonts.ready); await page.evaluate(() => window.scrollTo(0, 0));
    await mkdir(resolve('../docs/screenshots'), { recursive: true });
    await page.screenshot({ path: resolve(`../docs/screenshots/saas-${width}.png`), fullPage: true, animations: 'disabled' });
  });
}

test('two actual owner contexts reject guessed foreign lists and every resource mutation', async ({ browser, page }) => {
  const cedar = await browser.newContext({ baseURL: 'http://127.0.0.1:8040' });
  try {
    const other = await cedar.newPage(); await login(page, 'u1'); await login(other, 'u2');
    await selectProject(page, 'p1'); await selectProject(other, 'p3');
    await expect(page.getByText('Draft launch brief', { exact: true })).toBeVisible();
    await expect(other.getByText('Write release checklist', { exact: true })).toBeVisible();
    await expect(page.getByText('Write release checklist', { exact: true })).toHaveCount(0);
    await expect(other.getByText('Draft launch brief', { exact: true })).toHaveCount(0);
    const before = await get<Task[]>(cedar.request, tasks('t2', 'p3'));
    for (const [request, ownTenant, foreignTenant, ownProject, foreignProject, foreignTask] of [
      [page.request, 't1', 't2', 'p1', 'p3', 'k4'], [cedar.request, 't2', 't1', 'p3', 'p1', 'k1'],
    ] as const) {
      expect((await get<{ id: string }[]>(request, '/api/tenants')).map(item => item.id)).toEqual([ownTenant]);
      for (const path of [`/api/tenants/${foreignTenant}`, `/api/tenants/${foreignTenant}/members`, projects(foreignTenant), `${projects(foreignTenant)}/${foreignProject}`, tasks(foreignTenant, foreignProject), `${tasks(foreignTenant, foreignProject)}/${foreignTask}`, `${projects(ownTenant)}/${foreignProject}`, tasks(ownTenant, foreignProject), `${tasks(ownTenant, ownProject)}/${foreignTask}`]) expect((await safeRequest(request, path)).status()).toBe(404);
      for (const [method, path, data] of [
        ['POST', projects(foreignTenant), { name: 'Rejected', description: '' }],
        ['PUT', `${projects(foreignTenant)}/${foreignProject}`, { name: 'Rejected', description: '', expected_revision: 1 }],
        ['DELETE', `${projects(foreignTenant)}/${foreignProject}`, { expected_revision: 1 }],
        ['POST', tasks(foreignTenant, foreignProject), body],
        ['PUT', `${tasks(foreignTenant, foreignProject)}/${foreignTask}`, { ...body, expected_revision: 1 }],
        ['DELETE', `${tasks(foreignTenant, foreignProject)}/${foreignTask}`, { expected_revision: 1 }],
        ['POST', tasks(ownTenant, foreignProject), body],
        ['PUT', `${tasks(ownTenant, ownProject)}/${foreignTask}`, { ...body, expected_revision: 1 }],
        ['DELETE', `${tasks(ownTenant, ownProject)}/${foreignTask}`, { expected_revision: 1 }],
      ] as const) expect((await write(request, method, path, data)).status()).toBe(404);
    }
    expect((await write(page.request, 'POST', tasks('t1', 'p1'), { ...body, assigned_user_id: 'u2' })).status()).toBe(404);
    expect((await write(page.request, 'POST', tasks('t1', 'p1'), { ...body, tenant_id: 't2', created_by: 'u2' })).status()).toBe(422);
    expect((await safeRequest(page.request, projects('t2'), { headers: { 'X-Tenant-ID': 't2', 'X-Actor-ID': 'u2' } })).status()).toBe(404);
    expect(await get<Task[]>(cedar.request, tasks('t2', 'p3'))).toEqual(before);
  } finally { try { await write(cedar.request, 'POST', '/api/auth/logout', {}); } finally { await cedar.close(); } }
});

test('shared membership preserves role limits, clears tenant cache and rejects a delayed previous-scope response', async ({ page }) => {
  await login(page, 'u3'); await selectProject(page, 'p1');
  await expect(page.getByLabel('Tenant', { exact: true }).locator('option')).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Create project', exact: true })).toHaveCount(0);
  for (const [method, path, data] of [['POST', projects('t1'), { name: 'Rejected', description: '' }], ['PUT', `${projects('t1')}/p2`, { name: 'Rejected', description: '', expected_revision: 1 }], ['DELETE', `${projects('t1')}/p2`, { expected_revision: 1 }]] as const) expect((await write(page.request, method, path, data)).status()).toBe(403);
  let release!: () => void; let arrived!: () => void; let delivered!: () => void;
  const gate = new Promise<void>(done => { release = done; }); const received = new Promise<void>(done => { arrived = done; }); const complete = new Promise<void>(done => { delivered = done; });
  const pattern = '**/api/tenants/t1/projects/p1/tasks*';
  await page.route(pattern, async route => { const response = await fetchRoute(route); arrived(); await gate; try { await route.fulfill({ response }); } catch { /* The old request may already be aborted on switch. */ } finally { delivered(); } });
  await page.getByLabel('Search tasks', { exact: true }).fill('Draft'); await page.getByRole('button', { name: 'Apply filters', exact: true }).click();
  await received;
  await page.getByLabel('Tenant', { exact: true }).selectOption('t2');
  await expect(page.getByText('Draft launch brief', { exact: true })).toHaveCount(0);
  await selectProject(page, 'p3');
  release(); await complete; await page.unroute(pattern);
  await expect(page.getByText('Write release checklist', { exact: true })).toBeVisible();
  await expect(page.getByText('Draft launch brief', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Create task', exact: true }).click();
  await page.getByRole('dialog').getByLabel('Task title', { exact: true }).fill('Shared member task');
  await page.getByRole('dialog').getByRole('textbox', { name: 'Task description', exact: true }).fill('Only this fictional Cedar project.');
  const created = await (await saveDialog(page, 'Create task', tasks('t2', 'p3'), 'POST', 201)).json() as Task;
  expect(created).toMatchObject({ tenant_id: 't2', project_id: 'p3', title: 'Shared member task' });
  expect((await write(page.request, 'DELETE', `${tasks('t2', 'p3')}/${created.id}`, { expected_revision: 1 })).status()).toBe(204);
  await page.getByLabel('Tenant', { exact: true }).selectOption('t1'); await selectProject(page, 'p1');
  await expect(page.getByText('Draft launch brief', { exact: true })).toBeVisible();
  await expect(page.getByText('Write release checklist', { exact: true })).toHaveCount(0);
});

test('owner project/task CRUD, filters, revision conflict and confirmation persist through reload', async ({ page }) => {
  await login(page, 'u1');
  await page.getByRole('button', { name: 'Create project', exact: true }).click();
  await page.getByRole('dialog').getByLabel('Project name', { exact: true }).fill('Browser project');
  await page.getByRole('dialog').getByRole('textbox', { name: 'Project description', exact: true }).fill('Fictional isolated CRUD workflow.');
  const project = await (await saveDialog(page, 'Create project', projects('t1'), 'POST', 201)).json() as Project;
  await selectProject(page, project.id);
  await page.getByRole('button', { name: 'Create task', exact: true }).click();
  await page.getByRole('dialog').getByLabel('Task title', { exact: true }).fill('Browser task');
  await page.getByRole('dialog').getByRole('textbox', { name: 'Task description', exact: true }).fill("Literal <script>alert('demo')</script> description.");
  await page.getByRole('dialog').getByLabel('Assigned member', { exact: true }).selectOption('u3');
  const task = await (await saveDialog(page, 'Create task', tasks('t1', project.id), 'POST', 201)).json() as Task;
  expect(task).toMatchObject({ tenant_id: 't1', project_id: project.id, assigned_user_id: 'u3', revision: 1 });
  expect((await write(page.request, 'DELETE', `${projects('t1')}/${project.id}`, { expected_revision: 1 })).status()).toBe(409);
  await page.getByRole('button', { name: `Edit task ${task.id}`, exact: true }).click();
  await page.getByRole('dialog').getByLabel('Task status', { exact: true }).selectOption('done');
  let changed = await (await saveDialog(page, 'Save task', `${tasks('t1', project.id)}/${task.id}`, 'PUT', 200)).json() as Task;
  expect(changed.revision).toBe(2);
  await page.getByLabel('Status filter', { exact: true }).selectOption('done');
  await page.getByLabel('Assignee filter', { exact: true }).selectOption('u3');
  await page.getByRole('button', { name: 'Apply filters', exact: true }).click();
  await expect(page.getByRole('table', { name: 'Tasks in selected project', exact: true }).locator('tbody tr')).toHaveCount(1);
  expect((await get<Task[]>(page.request, `${tasks('t1', project.id)}?status=done&assigned_user_id=u3`)).map(value => value.id)).toEqual([task.id]);
  await page.reload(); await selectProject(page, project.id);
  await expect(page.getByText('Browser task', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: `Edit task ${task.id}`, exact: true }).click();
  await page.getByRole('dialog').getByLabel('Task title', { exact: true }).fill('Preserved stale task draft');
  const remote = await write(page.request, 'PUT', `${tasks('t1', project.id)}/${task.id}`, { title: 'Remote task revision', description: changed.description, status: 'done', assigned_user_id: 'u3', expected_revision: 2 });
  expect(remote.status()).toBe(200); changed = await remote.json() as Task;
  await saveDialog(page, 'Save task', `${tasks('t1', project.id)}/${task.id}`, 'PUT', 409);
  await expect(page.getByRole('dialog').getByLabel('Task title', { exact: true })).toHaveValue('Preserved stale task draft');
  await page.getByRole('dialog').getByRole('button', { name: 'Reload latest and discard edits', exact: true }).click();
  await expect(page.getByRole('dialog').getByLabel('Task title', { exact: true })).toHaveValue('Remote task revision');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: `Edit project ${project.id}`, exact: true }).click();
  await page.getByRole('dialog').getByLabel('Project name', { exact: true }).fill('Browser project revised');
  const revised = await (await saveDialog(page, 'Save project', `${projects('t1')}/${project.id}`, 'PUT', 200)).json() as Project;
  expect(revised.revision).toBe(2);
  const stale = await write(page.request, 'PUT', `${tasks('t1', project.id)}/${task.id}`, { title: changed.title, description: changed.description, status: changed.status, assigned_user_id: changed.assigned_user_id, expected_revision: 1 });
  expect(stale.status()).toBe(409); expect(await get<Task>(page.request, `${tasks('t1', project.id)}/${task.id}`)).toEqual(changed);
  await page.getByRole('button', { name: `Delete task ${task.id}`, exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
  expect((await get<Task[]>(page.request, tasks('t1', project.id))).length).toBe(1);
  await page.getByRole('button', { name: `Delete task ${task.id}`, exact: true }).click();
  await saveDialog(page, 'Delete task', `${tasks('t1', project.id)}/${task.id}`, 'DELETE', 204);
  await page.getByRole('button', { name: `Delete project ${project.id}`, exact: true }).click();
  await saveDialog(page, 'Delete project', `${projects('t1')}/${project.id}`, 'DELETE', 204);
  expect((await safeRequest(page.request, `${projects('t1')}/${project.id}`)).status()).toBe(404);
});

test('authentication failures, missing sessions and CSRF rejection stay generic and leave resources unchanged', async ({ page, request }) => {
  expect((await safeRequest(request, '/api/auth/me')).status()).toBe(401);
  expect((await safeRequest(request, projects('t1'))).status()).toBe(401);
  await malformedLogin(request); await invalidLogin(page);
  await login(page, 'u1');
  const before = await get<Task[]>(page.request, tasks('t1', 'p1'));
  expect((await safeRequest(page.request, tasks('t1', 'p1'), { method: 'POST', data: body })).status()).toBe(403);
  expect((await safeRequest(page.request, tasks('t1', 'p1'), { method: 'POST', headers: { ...mutationHeaders, Origin: 'http://example.invalid' }, data: body })).status()).toBe(403);
  expect((await safeRequest(page.request, tasks('t1', 'p1'), { method: 'POST', headers: { ...mutationHeaders, 'Content-Type': 'text/plain' }, data: '{}' })).status()).toBe(415);
  expect((await safeRequest(request, '/api/auth/me', { headers: { Cookie: 'project100_session=invalid' } })).status()).toBe(401);
  expect((await safeRequest(request, '/api/auth/logout', { method: 'POST', headers: { ...mutationHeaders, Cookie: 'project100_session=invalid' }, data: {} })).status()).toBe(401);
  expect(await get<Task[]>(page.request, tasks('t1', 'p1'))).toEqual(before);
});

test('real expired and revoked sessions return401 and clear authenticated UI state', async ({ page }) => {
  await login(page, 'u2'); await selectProject(page, 'p3');
  await expireOwnedSessions('u2');
  expect((await safeRequest(page.request, '/api/auth/me')).status()).toBe(401);
  await page.getByRole('button', { name: 'Apply filters', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  await expect(page.getByText('Write release checklist', { exact: true })).toHaveCount(0);
  await login(page, 'u2'); await selectProject(page, 'p3');
  expect(await revokedCookieStatus(page.context())).toBe(401);
  await page.getByRole('button', { name: 'Apply filters', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  await expect(page.getByLabel('Tenant', { exact: true })).toHaveCount(0);
});

test('committed logout with lost response locks cleared state and an idempotent retry confirms revocation', async ({ page }) => {
  await login(page, 'u1'); await selectProject(page, 'p1');
  let release!: () => void; let arrived!: () => void; let delivered!: () => void;
  const gate = new Promise<void>(done => { release = done; }); const received = new Promise<void>(done => { arrived = done; }); const complete = new Promise<void>(done => { delivered = done; });
  const taskPattern = '**/api/tenants/t1/projects/p1/tasks*';
  await page.route(taskPattern, async route => { const response = await fetchRoute(route); arrived(); await gate; try { await route.fulfill({ response }); } catch { /* Logout aborts obsolete workspace requests. */ } finally { delivered(); } });
  await page.getByLabel('Search tasks', { exact: true }).fill('Draft'); await page.getByRole('button', { name: 'Apply filters', exact: true }).click(); await received;
  let committed = false;
  await page.route('**/api/auth/logout', async route => { const response = await fetchRoute(route); committed = response.status() === 204; await route.abort('failed'); });
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Sign-out is not confirmed.', exact: true })).toBeVisible();
  release(); await complete; await page.unroute(taskPattern);
  expect(committed).toBe(true);
  await expect(page.getByText('Draft launch brief', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Tenant', { exact: true })).toHaveCount(0);
  expect((await safeRequest(page.request, '/api/auth/me')).status()).toBe(401);
  await page.unroute('**/api/auth/logout');
  await page.getByRole('button', { name: 'Retry sign out', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  await page.reload(); await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
});

test('failed task save preserves draft and dirty navigation requires explicit discard', async ({ page }) => {
  await login(page, 'u3'); await selectProject(page, 'p1');
  await page.getByRole('button', { name: 'Create task', exact: true }).click();
  await page.getByRole('dialog').getByLabel('Task title', { exact: true }).fill('Preserved draft task');
  const pattern = '**/api/tenants/t1/projects/p1/tasks';
  await page.route(pattern, async route => { if (route.request().method() === 'POST') await route.abort('failed'); else await route.continue(); });
  await page.getByRole('dialog').getByRole('button', { name: 'Create task', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible();
  await expect(page.getByRole('dialog').getByLabel('Task title', { exact: true })).toHaveValue('Preserved draft task');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: 'Discard unsaved changes?', exact: true }).getByRole('button', { name: 'Keep editing', exact: true }).click();
  await expect(page.getByRole('dialog').getByLabel('Task title', { exact: true })).toHaveValue('Preserved draft task');
  await page.unroute(pattern);
  const created = await (await saveDialog(page, 'Create task', tasks('t1', 'p1'), 'POST', 201)).json() as Task;
  expect((await write(page.request, 'DELETE', `${tasks('t1', 'p1')}/${created.id}`, { expected_revision: created.revision })).status()).toBe(204);
});
