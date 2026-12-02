import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, memberSchema, projectSchema, taskSchema } from './api';
import type { Task } from './api';
import fixtures from './test-fixtures.json';
import { DeleteResource, ProjectForm, TaskForm } from './ResourceForms';

const project = () => projectSchema.parse(structuredClone(fixtures.ownerProjects[0]));
const task = () => taskSchema.parse(structuredClone(fixtures.ownerTasks[0]));
const members = fixtures.ownerMembers.map(member => memberSchema.parse(member));
const scope = { tenantId: 't1', projectId: 'p1' };
const callbacks = () => ({ onCancel: vi.fn(), onBusyChange: vi.fn(), onDirtyChange: vi.fn(), onAccessError: vi.fn().mockReturnValue(false), onSaved: vi.fn() });
function input(name: string, value: string) { fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } }); }
afterEach(() => vi.restoreAllMocks());

describe('tenant-scoped project forms', () => {
  it('creates trimmed metadata with only permitted fields', async () => {
    vi.spyOn(api, 'createProject').mockResolvedValue(project());
    const props = callbacks(); render(<ProjectForm tenantId="t1" {...props} />);
    input('Project name', '  Fictional plan  '); input('Project description', '<script>literal()</script>\n context');
    await userEvent.click(screen.getByRole('button', { name: 'Create project' }));
    expect(api.createProject).toHaveBeenCalledWith('t1', { name: 'Fictional plan', description: '<script>literal()</script>\n context' });
    expect(props.onSaved).toHaveBeenCalledWith(project());
  });

  it('retains rejected metadata and requires explicit conflict review', async () => {
    const latest = { ...project(), name: 'Remote project edit', revision: 2 };
    vi.spyOn(api, 'updateProject').mockRejectedValue(new ApiError('Review latest version.', 409, latest));
    render(<ProjectForm tenantId="t1" project={project()} {...callbacks()} />);
    input('Project name', 'My project draft'); await userEvent.click(screen.getByRole('button', { name: 'Save project' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('draft is retained');
    expect(screen.getByRole('textbox', { name: 'Project name' })).toHaveValue('My project draft');
    expect(screen.getByText('Editing project revision 1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save project' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Reload latest and discard edits' }));
    expect(screen.getByRole('textbox', { name: 'Project name' })).toHaveValue('Remote project edit');
    expect(screen.getByText('Editing project revision 2')).toBeInTheDocument();
  });

  it('routes authorization failures to the session boundary', async () => {
    vi.spyOn(api, 'createProject').mockRejectedValue(new ApiError('Forbidden', 403));
    const props = callbacks(); props.onAccessError.mockReturnValue(true);
    render(<ProjectForm tenantId="t1" {...props} />);
    input('Project name', 'Role changed'); await userEvent.click(screen.getByRole('button', { name: 'Create project' }));
    expect(props.onAccessError).toHaveBeenCalledWith(expect.objectContaining({ status: 403 }));
    expect(props.onSaved).not.toHaveBeenCalled(); expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('task writes and draft retention', () => {
  it('saves task state and a current-tenant assignee against the displayed revision', async () => {
    const next = { ...task(), title: 'Revised task', status: 'done' as const, revision: 2 };
    vi.spyOn(api, 'updateTask').mockResolvedValue(next);
    const props = callbacks(); render(<TaskForm scope={scope} members={members} task={task()} {...props} />);
    input('Task title', '  Revised task  '); await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Task status' }), 'done');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Assigned member' }), 'u3');
    await userEvent.click(screen.getByRole('button', { name: 'Save task' }));
    expect(api.updateTask).toHaveBeenCalledWith(scope, task(), { title: 'Revised task', description: task().description, status: 'done', assigned_user_id: 'u3' });
    expect(props.onSaved).toHaveBeenCalledWith(next);
  });

  it('preserves a failed create draft and retries without supplying an actor or tenant body field', async () => {
    vi.spyOn(api, 'createTask').mockRejectedValueOnce(new ApiError('Please retry.', 0)).mockResolvedValueOnce(task());
    const props = callbacks(); render(<TaskForm scope={scope} members={members} {...props} />);
    input('Task title', 'Retained fictional task'); input('Task description', '<script>plain text</script>');
    await userEvent.click(screen.getByRole('button', { name: 'Create task' })); await screen.findByRole('alert');
    expect(screen.getByRole('textbox', { name: 'Task title' })).toHaveValue('Retained fictional task');
    await userEvent.click(screen.getByRole('button', { name: 'Create task' }));
    expect(api.createTask).toHaveBeenLastCalledWith(scope, { title: 'Retained fictional task', description: '<script>plain text</script>', status: 'todo', assigned_user_id: null });
    expect(props.onSaved).toHaveBeenCalledOnce();
  });

  it('keeps stale task drafts and reloads only on explicit request', async () => {
    const latest = { ...task(), title: 'Latest task', description: 'Remote description', status: 'done' as const, revision: 2 };
    vi.spyOn(api, 'updateTask').mockRejectedValue(new ApiError('Review latest.', 409, latest));
    render(<TaskForm scope={scope} members={members} task={task()} {...callbacks()} />);
    input('Task title', 'Local retained title'); await userEvent.click(screen.getByRole('button', { name: 'Save task' }));
    await screen.findByText('Latest task revision 2'); expect(screen.getByRole('textbox', { name: 'Task title' })).toHaveValue('Local retained title');
    expect(screen.getByText('Editing task revision 1')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Reload latest and discard edits' }));
    expect(screen.getByRole('textbox', { name: 'Task title' })).toHaveValue('Latest task');
    expect(screen.getByRole('combobox', { name: 'Task status' })).toHaveValue('done');
  });

  it('ignores a mutation completion after the session surface unmounts', async () => {
    let complete!: (value: Task) => void;
    vi.spyOn(api, 'createTask').mockImplementation(() => new Promise(resolve => { complete = resolve; }));
    const props = callbacks(); const view = render(<TaskForm scope={scope} members={members} {...props} />);
    input('Task title', 'Pending task'); await userEvent.click(screen.getByRole('button', { name: 'Create task' }));
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    view.unmount(); await act(async () => complete(task()));
    expect(props.onSaved).not.toHaveBeenCalled(); expect(props.onAccessError).not.toHaveBeenCalled();
  });
});

describe('explicit revision-bound deletion', () => {
  it('prevents deleting a nonempty project and cancels without any write', async () => {
    vi.spyOn(api, 'deleteProject'); const cancel = vi.fn();
    render(<DeleteResource tenantId="t1" project={project()} onDeleted={vi.fn()} onCancel={cancel} onBusyChange={vi.fn()} onAccessError={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Delete project' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' })); expect(cancel).toHaveBeenCalled(); expect(api.deleteProject).not.toHaveBeenCalled();
  });

  it('deletes an empty project only at the captured revision', async () => {
    const empty = projectSchema.parse(fixtures.ownerProjects[1]); vi.spyOn(api, 'deleteProject').mockResolvedValue(undefined); const deleted = vi.fn();
    render(<DeleteResource tenantId="t1" project={empty} onDeleted={deleted} onCancel={vi.fn()} onBusyChange={vi.fn()} onAccessError={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Delete project' })); expect(api.deleteProject).toHaveBeenCalledWith('t1', empty); expect(deleted).toHaveBeenCalledOnce();
  });

  it('requires another explicit confirmation after a stale task deletion', async () => {
    const latest = { ...task(), revision: 2, title: 'Latest deletion target' };
    vi.spyOn(api, 'deleteTask').mockRejectedValueOnce(new ApiError('Review latest.', 409, latest)).mockResolvedValueOnce(undefined); const deleted = vi.fn();
    render(<DeleteResource tenantId="t1" project={project()} task={task()} onDeleted={deleted} onCancel={vi.fn()} onBusyChange={vi.fn()} onAccessError={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Delete task' })); await screen.findByText('Review latest revision 2');
    expect(deleted).not.toHaveBeenCalled(); expect(screen.getByRole('button', { name: 'Delete task' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Use latest version for confirmation' })); expect(api.deleteTask).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole('button', { name: 'Delete task' })); expect(api.deleteTask).toHaveBeenNthCalledWith(2, scope, latest); expect(deleted).toHaveBeenCalledOnce();
  });
});
