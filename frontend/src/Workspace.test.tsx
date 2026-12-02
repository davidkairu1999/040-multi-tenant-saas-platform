import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, memberSchema, profileSchema, projectSchema, taskSchema } from './api';
import type { Profile, Task } from './api';
import fixtures from './test-fixtures.json';
import Workspace from './Workspace';
import App from './App';

const owner = () => profileSchema.parse({ ...fixtures.ownerProfile, expires_at: new Date(Date.now() + 3600000).toISOString() });
const shared = () => profileSchema.parse({ ...fixtures.sharedProfile, expires_at: new Date(Date.now() + 3600000).toISOString() });
const atlasTasks = () => fixtures.ownerTasks.map(item => taskSchema.parse(item));
const cedarTasks = () => fixtures.otherTasks.map(item => taskSchema.parse(item));
beforeEach(() => {
  vi.spyOn(api, 'tenant').mockImplementation(async id => {
    const value = id === 't1' ? fixtures.ownerTenants[0] : fixtures.otherTenants[0];
    return { ...value, role: 'owner' as const };
  });
  vi.spyOn(api, 'projects').mockImplementation(async id => (id === 't1' ? fixtures.ownerProjects : fixtures.otherProjects).map(item => projectSchema.parse(item)));
  vi.spyOn(api, 'members').mockImplementation(async id => (id === 't1' ? fixtures.ownerMembers : fixtures.otherMembers).map(item => memberSchema.parse(item)));
  vi.spyOn(api, 'tasks').mockImplementation(async scope => scope.projectId === 'p2' || scope.projectId === 'p4' ? [] : scope.tenantId === 't1' ? atlasTasks() : cedarTasks());
});
afterEach(() => vi.restoreAllMocks());
async function start(profile: Profile = owner()) {
  vi.mocked(api.tenant).mockImplementation(async id => {
    const tenant = id === 't1' ? fixtures.ownerTenants[0] : fixtures.otherTenants[0];
    return { ...tenant, role: profile.memberships.find(item => item.tenant_id === id)!.role };
  });
  const props = { profile, notice: '', onSignOut: vi.fn(), onAccessError: vi.fn().mockReturnValue(false) };
  const view = render(<Workspace {...props} />);
  await screen.findByRole('button', { name: `Open ${atlasTasks()[0].title}` });
  return { ...view, props };
}

describe('authorized workspace controls', () => {
  it('offers only authorized tenant choices and owner project actions', async () => {
    await start();
    expect(within(screen.getByRole('combobox', { name: 'Tenant' })).getAllByRole('option')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Create project' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit project p1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create task' })).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Tasks in selected project' })).toHaveTextContent(atlasTasks()[0].title);
  });

  it('hides owner-only project writes while retaining member task CRUD', async () => {
    await start(shared());
    expect(screen.queryByRole('button', { name: 'Create project' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit project p1' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete project p1' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create task' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: `Edit task ${atlasTasks()[0].id}` })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: `Delete task ${atlasTasks()[0].id}` })).toBeInTheDocument();
  });

  it('applies filters together and clears them on an explicit project change', async () => {
    await start();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search tasks' }), '  literal & query  ');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Status filter' }), 'todo');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Assignee filter' }), 'unassigned');
    await userEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
    await waitFor(() => expect(api.tasks).toHaveBeenLastCalledWith({ tenantId: 't1', projectId: 'p1' }, { q: 'literal & query', status: 'todo', assigned_user_id: 'unassigned' }, expect.any(AbortSignal)));
    await userEvent.click(screen.getByRole('button', { name: `Open project p2: ${fixtures.ownerProjects[1].name}` }));
    await screen.findByText('No tasks match these filters.');
    expect(screen.getByRole('searchbox', { name: 'Search tasks' })).toHaveValue('');
    expect(screen.getByRole('combobox', { name: 'Status filter' })).toHaveValue('');
    expect(screen.queryByRole('button', { name: `Open ${atlasTasks()[0].title}` })).not.toBeInTheDocument();
  });

  it('guards dirty modal closure and preserves the task draft when editing continues', async () => {
    await start();
    await userEvent.click(screen.getByRole('button', { name: `Edit task ${atlasTasks()[0].id}` }));
    const dialog = screen.getByRole('dialog', { name: 'Edit task' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Task title' }), { target: { value: 'Protected task draft' } });
    fireEvent(dialog, new Event('cancel', { bubbles: false, cancelable: true }));
    expect(dialog).toHaveAttribute('open');
    expect(screen.getByRole('dialog', { name: 'Discard unsaved changes?' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    expect(screen.getByRole('textbox', { name: 'Task title' })).toHaveValue('Protected task draft');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await userEvent.click(screen.getByRole('button', { name: 'Discard and close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('blocks tenant switching while a write is pending', async () => {
    let complete!: (value: Task) => void;
    vi.spyOn(api, 'createTask').mockImplementation(() => new Promise(resolve => { complete = resolve; }));
    await start(shared());
    await userEvent.click(screen.getByRole('button', { name: 'Create task' }));
    const dialog = screen.getByRole('dialog', { name: 'Create task' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Task title' }), { target: { value: 'Pending member task' } });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create task' }));
    expect(screen.getByRole('combobox', { name: 'Tenant' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Close dialog' })).toBeDisabled();
    await act(async () => complete(atlasTasks()[0]));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('retries a failed tenant read and a failed task read', async () => {
    vi.mocked(api.projects).mockRejectedValueOnce(new ApiError('Tenant unavailable.', 0)).mockResolvedValue(fixtures.ownerProjects.map(item => projectSchema.parse(item)));
    vi.mocked(api.tasks).mockRejectedValueOnce(new ApiError('Tasks unavailable.', 0)).mockResolvedValue(atlasTasks());
    render(<Workspace profile={owner()} notice="" onSignOut={vi.fn()} onAccessError={vi.fn().mockReturnValue(false)} />);
    await screen.findByText('Tenant unavailable.');
    await userEvent.click(screen.getByRole('button', { name: 'Retry tenant' }));
    await screen.findByText('Tasks unavailable.');
    await userEvent.click(screen.getByRole('button', { name: 'Retry tasks' }));
    expect(await screen.findByRole('button', { name: `Open ${atlasTasks()[0].title}` })).toBeInTheDocument();
  });
});

describe('tenant and project response isolation', () => {
  it('clears Atlas immediately and ignores a late Atlas response after Cedar loads', async () => {
    let complete!: (value: Task[]) => void;
    const original = vi.mocked(api.tasks).getMockImplementation()!;
    vi.mocked(api.tasks).mockImplementation((scope, filters, signal) => filters.q === 'waiting' ? new Promise(resolve => { complete = resolve; }) : original(scope, filters, signal));
    await start(shared());
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search tasks' }), 'waiting');
    await userEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
    const oldSignal = vi.mocked(api.tasks).mock.calls.at(-1)![2];
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Tenant' }), 't2');
    await screen.findByRole('button', { name: `Open ${cedarTasks()[0].title}` });
    expect(oldSignal?.aborted).toBe(true);
    await act(async () => complete(atlasTasks()));
    expect(screen.queryByRole('button', { name: `Open ${atlasTasks()[0].title}` })).not.toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: 'Search tasks' })).toHaveValue('');
    expect(screen.getByRole('combobox', { name: 'Tenant' })).toHaveValue('t2');
  });

  it('does not route an obsolete tenant401 to the newer workspace session boundary', async () => {
    let reject!: (reason: unknown) => void;
    const original = vi.mocked(api.tasks).getMockImplementation()!;
    vi.mocked(api.tasks).mockImplementation((scope, filters, signal) => filters.q === 'waiting' ? new Promise((_resolve, fail) => { reject = fail; }) : original(scope, filters, signal));
    const { props } = await start(shared());
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search tasks' }), 'waiting');
    await userEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Tenant' }), 't2');
    await screen.findByRole('button', { name: `Open ${cedarTasks()[0].title}` });
    await act(async () => reject(new ApiError('Obsolete authorization failure.', 401)));
    expect(props.onAccessError).not.toHaveBeenCalled();
    expect(screen.getByRole('combobox', { name: 'Tenant' })).toHaveValue('t2');
  });

  it('clears old tasks and filters when a refresh automatically falls back from a removed project', async () => {
    let oldComplete!: (value: Task[]) => void;
    let nextComplete!: (value: Task[]) => void;
    let atlasCalls = 0;
    vi.mocked(api.tasks).mockImplementation(async scope => {
      if (scope.projectId === 'p2') return new Promise(resolve => { nextComplete = resolve; });
      atlasCalls += 1;
      return atlasCalls <= 2 ? atlasTasks() : new Promise(resolve => { oldComplete = resolve; });
    });
    vi.spyOn(api, 'deleteTask').mockResolvedValue(undefined);
    vi.mocked(api.projects).mockResolvedValueOnce(fixtures.ownerProjects.map(item => projectSchema.parse(item))).mockResolvedValue([projectSchema.parse(fixtures.ownerProjects[1])]);
    await start();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search tasks' }), 'old-filter');
    await userEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
    await userEvent.click(screen.getByRole('button', { name: `Delete task ${atlasTasks()[0].id}` }));
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Delete task?' })).getByRole('button', { name: 'Delete task' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: fixtures.ownerProjects[1].name })).toBeInTheDocument());
    expect(screen.getByRole('searchbox', { name: 'Search tasks' })).toHaveValue('');
    expect(screen.queryByRole('button', { name: `Open ${atlasTasks()[0].title}` })).not.toBeInTheDocument();
    expect(oldComplete).toBeTypeOf('function');
    await act(async () => oldComplete(atlasTasks()));
    expect(screen.queryByRole('button', { name: `Open ${atlasTasks()[0].title}` })).not.toBeInTheDocument();
    await act(async () => nextComplete([]));
    expect(await screen.findByText('No tasks match these filters.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create project' })).toBeEnabled();
  });
});

describe('authenticated application boundary', () => {
  it('clears all tenant content on a current401', async () => {
    vi.spyOn(api, 'me').mockResolvedValue(owner());
    vi.mocked(api.tasks).mockRejectedValue(new ApiError('Authentication required.', 401));
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Sign in to your workspace.' })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Tenant' })).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('does not restore tenant content after logout fails and supports explicit revocation retry', async () => {
    vi.spyOn(api, 'me').mockResolvedValue(owner());
    vi.spyOn(api, 'logout').mockRejectedValueOnce(new ApiError('Retry.', 0)).mockResolvedValueOnce(undefined);
    render(<App />);
    await screen.findByRole('button', { name: `Open ${atlasTasks()[0].title}` });
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { name: 'Sign-out is not confirmed.' })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Tenant' })).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry sign out' }));
    expect(await screen.findByRole('heading', { name: 'Sign in to your workspace.' })).toBeInTheDocument();
    expect(api.me).toHaveBeenCalledOnce();
  });
});
