import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, messageFor, profileSchema, projectSchema, taskParams, taskSchema, usernamePattern } from './api';
import type { ProjectInput, TaskFilters, TaskInput, TaskScope } from './api';
import fixtures from './test-fixtures.json';

const scope: TaskScope = { tenantId: 't1', projectId: 'p1' };
const project = () => projectSchema.parse(structuredClone(fixtures.ownerProjects[0]));
const task = () => taskSchema.parse(structuredClone(fixtures.ownerTasks[0]));
const projectInput: ProjectInput = { name: 'Synthetic project', description: 'Local test project.' };
const taskInput: TaskInput = { title: 'Synthetic task', description: 'Local test task.', status: 'in_progress', assigned_user_id: 'u3' };
const filters: TaskFilters = { q: '', status: '', assigned_user_id: '' };

function respond(body: unknown, status = 200) {
  vi.mocked(fetch).mockResolvedValueOnce(new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
}
// Authentication assertions never pass raw values to a matcher or error. This
// keeps failed tests from displaying disposable inputs or request snapshots.
function safe(condition: boolean, message = 'Authentication boundary assertion failed') {
  if (!condition) throw new Error(message);
}
function disposable() {
  return Array.from(crypto.getRandomValues(new Uint8Array(24)), byte => byte.toString(16).padStart(2, '0')).join('');
}
async function failure(operation: Promise<unknown>): Promise<ApiError> {
  try { await operation; } catch (error) {
    if (error instanceof ApiError) return error;
    // Raw transport/auth failures may contain credentials; never attach a cause.
    // eslint-disable-next-line preserve-caught-error
    throw new Error('Unexpected client failure type');
  }
  throw new Error('Expected request rejection');
}
beforeEach(() => vi.stubGlobal('fetch', vi.fn()));
afterEach(() => vi.unstubAllGlobals());

describe('nonsecret actual response contracts', () => {
  it('accepts distinct owners and the shared member without inventing memberships', () => {
    expect(profileSchema.parse(fixtures.ownerProfile).memberships.map(item => [item.tenant_id, item.role])).toEqual([['t1', 'owner']]);
    expect(profileSchema.parse(fixtures.otherProfile).memberships.map(item => [item.tenant_id, item.role])).toEqual([['t2', 'owner']]);
    expect(profileSchema.parse(fixtures.sharedProfile).memberships.map(item => [item.tenant_id, item.role])).toEqual([['t1', 'member'], ['t2', 'member']]);
    expect(fixtures.ownerTasks.map(item => item.id)).toEqual(['k1', 'k2', 'k3']);
    expect(fixtures.otherTasks.map(item => item.id)).toEqual(['k4', 'k5']);
  });

  it('rejects duplicate memberships, unsupported roles and noncanonical usernames', () => {
    const duplicate = structuredClone(fixtures.ownerProfile); duplicate.memberships.push(duplicate.memberships[0]);
    expect(profileSchema.safeParse(duplicate).success).toBe(false);
    for (const username of ['syn-ATLAS-OWNER', 'SYN-', 'SYN-ATLAS-OWNER\n', 'SYN-ATLAS-OWNER\r', 'SYN-ATLAS-OWNER\u2028']) expect(usernamePattern.test(username)).toBe(false);
    expect(profileSchema.safeParse({ ...fixtures.ownerProfile, memberships: [{ ...fixtures.ownerProfile.memberships[0], role: 'admin' }] }).success).toBe(false);
  });

  it('rejects impossible task assignment pairs, counts and revision values', () => {
    expect(taskSchema.safeParse({ ...task(), assigned_user_name: null }).success).toBe(false);
    expect(taskSchema.safeParse({ ...task(), assigned_user_id: null }).success).toBe(false);
    for (const revision of [0, 2147483648, 1.5, '1', true]) expect(projectSchema.safeParse({ ...project(), revision }).success).toBe(false);
    for (const task_count of [-1, 201, 1.5, '1']) expect(projectSchema.safeParse({ ...project(), task_count }).success).toBe(false);
  });

  it('serializes literal task filters without adding absent values', () => {
    expect(taskParams(filters).toString()).toBe('');
    expect(Object.fromEntries(taskParams({ q: 'brief & status=done', status: 'todo', assigned_user_id: 'unassigned' }))).toEqual({ q: 'brief & status=done', status: 'todo', assigned_user_id: 'unassigned' });
  });
});

describe('secret-safe authentication transport', () => {
  it('submits disposable credentials only in the same-origin JSON request body', async () => {
    const secret = disposable(); const signal = new AbortController().signal;
    respond(fixtures.ownerProfile);
    const value = await api.login('SYN-ATLAS-OWNER', secret, signal);
    safe(value.user.id === 'u1');
    const calls = vi.mocked(fetch).mock.calls;
    safe(calls.length === 1);
    const [url, options] = calls[0];
    safe(url === '/api/auth/login' && options?.method === 'POST');
    safe(options?.credentials === 'same-origin' && options.signal === signal);
    const headers = options?.headers as Record<string, string>;
    safe(headers['Content-Type'] === 'application/json' && headers['X-Requested-With'] === 'Project100' && !('Authorization' in headers));
    safe(options?.body === JSON.stringify({ username: 'SYN-ATLAS-OWNER', password: secret }));
    safe(!String(url).includes(secret) && !JSON.stringify(value).includes(secret));
  });

  it('does not read or reflect authentication error bodies at any failure status', async () => {
    const secret = disposable();
    for (const status of [401, 403, 422, 429, 500]) {
      const response = new Response(JSON.stringify({ detail: secret, input: secret }), { status });
      const read = vi.spyOn(response, 'json');
      vi.mocked(fetch).mockResolvedValueOnce(response);
      const error = await failure(api.login('SYN-ATLAS-OWNER', secret));
      safe(error.status === status && read.mock.calls.length === 0);
      safe(!String(error).includes(secret) && !JSON.stringify(error).includes(secret) && !('cause' in error));
    }
  });

  it('replaces network exception messages and malformed successful data with fixed diagnostics', async () => {
    const secret = disposable();
    vi.mocked(fetch).mockRejectedValueOnce(new Error(secret));
    const network = await failure(api.login('SYN-ATLAS-OWNER', secret));
    safe(network.status === 0 && !String(network).includes(secret) && !('cause' in network));
    respond({ password: secret, token: secret });
    const malformed = await failure(api.login('SYN-ATLAS-OWNER', secret));
    safe(malformed.status === 0 && !String(malformed).includes(secret));
    safe(messageFor(new Error(secret)) === 'The request could not be completed. Please retry.');
  });

  it('retrieves a validated profile and uses explicit JSON logout with no token argument', async () => {
    const signal = new AbortController().signal;
    respond(fixtures.sharedProfile); respond(undefined, 204);
    expect(await api.me(signal)).toEqual(fixtures.sharedProfile);
    expect(await api.logout()).toBeUndefined();
    expect(fetch).toHaveBeenNthCalledWith(1, '/api/auth/me', expect.objectContaining({ signal, credentials: 'same-origin' }));
    expect(fetch).toHaveBeenNthCalledWith(2, '/api/auth/logout', expect.objectContaining({ method: 'POST', body: '{}', credentials: 'same-origin' }));
  });

  it('distinguishes expired sessions, role denial, hidden resources and retryable logout failures', async () => {
    respond({}, 401); expect(await failure(api.me())).toMatchObject({ status: 401, message: expect.stringContaining('session has expired') });
    respond({}, 403); expect(await failure(api.createProject('t1', projectInput))).toMatchObject({ status: 403, message: expect.stringContaining('role does not permit') });
    respond({}, 404); expect(await failure(api.projects('t2'))).toMatchObject({ status: 404, message: expect.stringContaining('unavailable in the selected tenant') });
    vi.mocked(fetch).mockRejectedValueOnce(new Error('offline'));
    expect(await failure(api.logout())).toMatchObject({ status: 0 });
  });
});

describe('tenant and resource isolation in the client', () => {
  it('loads scoped tenants, members, projects and tasks with abort signals', async () => {
    const signal = new AbortController().signal;
    respond(fixtures.ownerTenants); respond(fixtures.ownerTenants[0]); respond(fixtures.ownerMembers); respond(fixtures.ownerProjects); respond(project()); respond(fixtures.ownerTasks); respond(task());
    expect(await api.tenants(signal)).toEqual(fixtures.ownerTenants);
    expect(await api.tenant('t1', signal)).toEqual(fixtures.ownerTenants[0]);
    expect(await api.members('t1', signal)).toEqual(fixtures.ownerMembers);
    expect(await api.projects('t1', signal)).toEqual(fixtures.ownerProjects);
    expect(await api.project('t1', 'p1', signal)).toEqual(project());
    expect(await api.tasks(scope, filters, signal)).toEqual(fixtures.ownerTasks);
    expect(await api.task(scope, 'k1', signal)).toEqual(task());
    expect(fetch).toHaveBeenLastCalledWith('/api/tenants/t1/projects/p1/tasks/k1', expect.objectContaining({ signal }));
  });

  it('rejects foreign tenant, project and task list/detail responses', async () => {
    respond(fixtures.otherTenants[0]); await failure(api.tenant('t1'));
    respond(fixtures.otherProjects); await failure(api.projects('t1'));
    respond(fixtures.ownerProjects[1]); await failure(api.project('t1', 'p1'));
    respond(fixtures.otherTasks); await failure(api.tasks(scope, filters));
    respond(fixtures.ownerTasks[1]); await failure(api.task(scope, 'k1'));
  });

  it('rejects duplicate members and resources in returned lists', async () => {
    respond([fixtures.ownerMembers[0], fixtures.ownerMembers[0]]); await failure(api.members('t1'));
    respond([project(), project()]); await failure(api.projects('t1'));
    respond([task(), task()]); await failure(api.tasks(scope, filters));
  });

  it('refuses cross-tenant or cross-project mutations before any request is sent', async () => {
    await failure(api.updateProject('t2', project(), projectInput));
    await failure(api.deleteProject('t2', project()));
    await failure(api.updateTask({ tenantId: 't2', projectId: 'p3' }, task(), taskInput));
    await failure(api.deleteTask({ ...scope, projectId: 'p2' }, task()));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sends metadata and task edits with captured expected revisions and scoped paths', async () => {
    const nextProject = { ...project(), ...projectInput, revision: 2 };
    const nextTask = { ...task(), ...taskInput, assigned_user_name: 'Demo shared member', revision: 2 };
    respond(project(), 201); respond(nextProject); respond(undefined, 204); respond(task(), 201); respond(nextTask); respond(undefined, 204);
    await api.createProject('t1', projectInput); await api.updateProject('t1', project(), projectInput); await api.deleteProject('t1', project());
    await api.createTask(scope, taskInput); await api.updateTask(scope, task(), taskInput); await api.deleteTask(scope, task());
    expect(fetch).toHaveBeenNthCalledWith(2, '/api/tenants/t1/projects/p1', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ ...projectInput, expected_revision: 1 }) }));
    expect(fetch).toHaveBeenNthCalledWith(5, '/api/tenants/t1/projects/p1/tasks/k1', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ ...taskInput, expected_revision: 1 }) }));
    expect(fetch).toHaveBeenNthCalledWith(6, '/api/tenants/t1/projects/p1/tasks/k1', expect.objectContaining({ method: 'DELETE', body: '{"expected_revision":1}' }));
  });

  it('rejects impossible revision jumps and foreign successful creation responses', async () => {
    respond({ ...project(), revision: 3 }); await failure(api.updateProject('t1', project(), projectInput));
    respond({ ...task(), revision: 3 }); await failure(api.updateTask(scope, task(), taskInput));
    respond(fixtures.otherProjects[0], 201); await failure(api.createProject('t1', projectInput));
    respond(fixtures.otherTasks[0], 201); await failure(api.createTask(scope, taskInput));
  });

  it('exposes only a validated same-resource conflict snapshot', async () => {
    const latest = { ...task(), revision: 2, title: 'Other synthetic edit' };
    respond({ latest, detail: 'Untrusted text is never displayed' }, 409);
    expect(await failure(api.updateTask(scope, task(), taskInput))).toMatchObject({ status: 409, latest });
    for (const response of [{}, { latest: fixtures.otherTasks[0] }, { latest: fixtures.ownerTasks[1] }]) {
      respond(response, 409);
      const error = await failure(api.deleteTask(scope, task()));
      expect(error).toMatchObject({ status: 409, message: expect.stringContaining('unexpected conflict data') });
      expect(error.latest).toBeUndefined();
    }
  });

  it('retains a scoped project snapshot when deleting a nonempty project is denied', async () => {
    respond({ latest: project() }, 409);
    expect(await failure(api.deleteProject('t1', project()))).toMatchObject({ status: 409, latest: project() });
    respond({ latest: fixtures.otherProjects[0] }, 409);
    expect((await failure(api.deleteProject('t1', project()))).latest).toBeUndefined();
  });

  it('encodes all path IDs and literal filter values without changing scope', async () => {
    respond([]);
    await api.tasks({ tenantId: 'tenant/id', projectId: 'project/id' }, { q: 'x & status=done', status: 'todo', assigned_user_id: 'unassigned' });
    expect(fetch).toHaveBeenCalledWith('/api/tenants/tenant%2Fid/projects/project%2Fid/tasks?q=x+%26+status%3Ddone&status=todo&assigned_user_id=unassigned', expect.anything());
  });
});
