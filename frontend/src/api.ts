import { z } from 'zod';

const id = z.string().min(1);
const timestamp = z.iso.datetime({ offset: true });
const role = z.enum(['owner', 'member']);
const revision = z.number().int().min(1).max(2147483647);
export const usernamePattern = /^SYN-[A-Z0-9-]{1,24}(?![\s\S])/;
export const statuses = ['todo', 'in_progress', 'done'] as const;
export const membershipSchema = z.object({ tenant_id: id, tenant_name: z.string().min(1), role });
export const profileSchema = z.object({
  user: z.object({ id, username: z.string().regex(usernamePattern), display_name: z.string().min(1) }),
  memberships: z.array(membershipSchema),
  expires_at: timestamp,
}).refine(value => new Set(value.memberships.map(item => item.tenant_id)).size === value.memberships.length);
export const tenantSchema = z.object({ id, name: z.string().min(1), role });
export const memberSchema = z.object({ user_id: id, display_name: z.string().min(1), role });
export const projectSchema = z.object({
  id, tenant_id: id, name: z.string().min(1).max(120), description: z.string().max(2000),
  revision, task_count: z.number().int().min(0).max(200), created_by: id,
  created_at: timestamp, updated_at: timestamp,
});
export const taskSchema = z.object({
  id, tenant_id: id, project_id: id, title: z.string().min(1).max(160),
  description: z.string().max(4000), status: z.enum(statuses),
  assigned_user_id: id.nullable(), assigned_user_name: z.string().min(1).nullable(),
  revision, created_by: id, created_at: timestamp, updated_at: timestamp,
}).refine(value => (value.assigned_user_id === null) === (value.assigned_user_name === null));
export type Profile = z.infer<typeof profileSchema>;
export type Membership = z.infer<typeof membershipSchema>;
export type Member = z.infer<typeof memberSchema>;
export type Project = z.infer<typeof projectSchema>;
export type Task = z.infer<typeof taskSchema>;
export type TaskStatus = Task['status'];
export type TaskScope = { tenantId: string; projectId: string };
export type ProjectInput = { name: string; description: string };
export type TaskInput = { title: string; description: string; status: TaskStatus; assigned_user_id: string | null };
export type TaskFilters = { q: string; status: TaskStatus | ''; assigned_user_id: string };
export class ApiError extends Error {
  constructor(message: string, public status: number, public latest?: Project | Task) {
    super(message);
    this.name = 'ApiError';
  }
}

// Errors are fixed text. Never render or log an authentication response, submitted
// credentials, request options, exception cause, or arbitrary server error body.
function failure(status: number, login: boolean) {
  if (login && status === 401) return 'Unable to sign in with those credentials.';
  if (status === 401) return 'Your session has expired or is no longer available. Sign in again.';
  if (status === 403) return 'Your current role does not permit this action.';
  if (status === 404) return 'This resource is unavailable in the selected tenant.';
  if (status === 429) return 'Sign-in is temporarily limited. Wait a minute before trying again.';
  if (status === 422) return login ? 'Unable to sign in. Check the required fields.' : 'Check the supported field formats and limits.';
  if (status === 409) return 'The resource changed or cannot be deleted. Review the latest saved version.';
  return 'The server could not complete this request. Please retry.';
}
type RequestContext = { login?: boolean; conflict?: z.ZodType<Project | Task> };
async function request<T>(path: string, schema: z.ZodType<T>, options: RequestInit = {}, context: RequestContext = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      ...options,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Project100' },
    });
  } catch {
    throw new ApiError('Unable to reach the local server. Please retry.', 0);
  }
  if (!response.ok) {
    if (response.status === 409 && context.conflict) {
      const body: unknown = await response.json().catch(() => null);
      const parsed = z.object({ latest: context.conflict }).safeParse(body);
      if (!parsed.success) throw new ApiError('The server returned unexpected conflict data. Your draft is unchanged.', 409);
      throw new ApiError(failure(409, false), 409, parsed.data.latest);
    }
    throw new ApiError(failure(response.status, Boolean(context.login)), response.status);
  }
  const body: unknown = response.status === 204 ? undefined : await response.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ApiError('The server returned unexpected data. Please retry.', 0);
  return parsed.data;
}
const encoded = encodeURIComponent;
const tenantBase = (tenantId: string) => `/tenants/${encoded(tenantId)}`;
const projectBase = (tenantId: string) => `${tenantBase(tenantId)}/projects`;
const taskBase = (scope: TaskScope) => `${projectBase(scope.tenantId)}/${encoded(scope.projectId)}/tasks`;
const scopedProject = (tenantId: string, projectId?: string) => projectSchema.refine(value => value.tenant_id === tenantId && (projectId === undefined || value.id === projectId));
const scopedTask = (scope: TaskScope, taskId?: string) => taskSchema.refine(value => value.tenant_id === scope.tenantId && value.project_id === scope.projectId && (taskId === undefined || value.id === taskId));
function assertProject(tenantId: string, project: Project) {
  if (project.tenant_id !== tenantId) throw new ApiError('The project does not belong to the selected tenant.', 0);
}
function assertTask(scope: TaskScope, task: Task) {
  if (task.tenant_id !== scope.tenantId || task.project_id !== scope.projectId) throw new ApiError('The task does not belong to the selected tenant and project.', 0);
}
export function taskParams(filters: TaskFilters) {
  const params = new URLSearchParams();
  if (filters.q) params.set('q', filters.q);
  if (filters.status) params.set('status', filters.status);
  if (filters.assigned_user_id) params.set('assigned_user_id', filters.assigned_user_id);
  return params;
}
export const api = {
  me: (signal?: AbortSignal) => request('/auth/me', profileSchema, { signal }),
  login: (username: string, password: string, signal?: AbortSignal) => request('/auth/login', profileSchema, { method: 'POST', body: JSON.stringify({ username, password }), signal }, { login: true }),
  logout: () => request('/auth/logout', z.undefined(), { method: 'POST', body: '{}' }),
  tenants: (signal?: AbortSignal) => request('/tenants', z.array(tenantSchema).refine(items => new Set(items.map(item => item.id)).size === items.length), { signal }),
  tenant: (tenantId: string, signal?: AbortSignal) => request(tenantBase(tenantId), tenantSchema.refine(value => value.id === tenantId), { signal }),
  members: (tenantId: string, signal?: AbortSignal) => request(`${tenantBase(tenantId)}/members`, z.array(memberSchema).refine(items => new Set(items.map(item => item.user_id)).size === items.length), { signal }),
  projects: (tenantId: string, signal?: AbortSignal) => request(projectBase(tenantId), z.array(scopedProject(tenantId)).max(100).refine(items => new Set(items.map(item => item.id)).size === items.length), { signal }),
  project: (tenantId: string, projectId: string, signal?: AbortSignal) => request(`${projectBase(tenantId)}/${encoded(projectId)}`, scopedProject(tenantId, projectId), { signal }),
  createProject: (tenantId: string, input: ProjectInput) => request(projectBase(tenantId), scopedProject(tenantId).refine(value => value.revision === 1), { method: 'POST', body: JSON.stringify(input) }),
  updateProject: async (tenantId: string, project: Project, input: ProjectInput) => {
    assertProject(tenantId, project);
    return request(`${projectBase(tenantId)}/${encoded(project.id)}`, scopedProject(tenantId, project.id).refine(value => value.revision === project.revision || value.revision === project.revision + 1), { method: 'PUT', body: JSON.stringify({ ...input, expected_revision: project.revision }) }, { conflict: scopedProject(tenantId, project.id) });
  },
  deleteProject: async (tenantId: string, project: Project) => {
    assertProject(tenantId, project);
    return request(`${projectBase(tenantId)}/${encoded(project.id)}`, z.undefined(), { method: 'DELETE', body: JSON.stringify({ expected_revision: project.revision }) }, { conflict: scopedProject(tenantId, project.id) });
  },
  tasks: (scope: TaskScope, filters: TaskFilters, signal?: AbortSignal) => {
    const query = taskParams(filters).toString();
    return request(`${taskBase(scope)}${query ? `?${query}` : ''}`, z.array(scopedTask(scope)).max(200).refine(items => new Set(items.map(item => item.id)).size === items.length), { signal });
  },
  task: (scope: TaskScope, taskId: string, signal?: AbortSignal) => request(`${taskBase(scope)}/${encoded(taskId)}`, scopedTask(scope, taskId), { signal }),
  createTask: (scope: TaskScope, input: TaskInput) => request(taskBase(scope), scopedTask(scope).refine(value => value.revision === 1), { method: 'POST', body: JSON.stringify(input) }),
  updateTask: async (scope: TaskScope, task: Task, input: TaskInput) => {
    assertTask(scope, task);
    return request(`${taskBase(scope)}/${encoded(task.id)}`, scopedTask(scope, task.id).refine(value => value.revision === task.revision || value.revision === task.revision + 1), { method: 'PUT', body: JSON.stringify({ ...input, expected_revision: task.revision }) }, { conflict: scopedTask(scope, task.id) });
  },
  deleteTask: async (scope: TaskScope, task: Task) => {
    assertTask(scope, task);
    return request(`${taskBase(scope)}/${encoded(task.id)}`, z.undefined(), { method: 'DELETE', body: JSON.stringify({ expected_revision: task.revision }) }, { conflict: scopedTask(scope, task.id) });
  },
};
export const messageFor = (error: unknown) => error instanceof ApiError ? error.message : 'The request could not be completed. Please retry.';
