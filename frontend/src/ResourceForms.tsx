import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { api, ApiError, messageFor, statuses } from './api';
import type { Member, Project, Task, TaskScope, TaskStatus } from './api';
import { statusNames } from './format';

type Callbacks = {
  onCancel: () => void;
  onBusyChange: (busy: boolean) => void;
  onDirtyChange: (dirty: boolean) => void;
  onAccessError: (error: unknown) => boolean;
};

function useMounted() {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  return mounted;
}

export function ProjectForm({ tenantId, project, onSaved, onCancel, onBusyChange, onDirtyChange, onAccessError }: Callbacks & {
  tenantId: string;
  project?: Project;
  onSaved: (project: Project) => void;
}) {
  const [base, setBase] = useState(project);
  const [name, setName] = useState(project?.name ?? '');
  const [description, setDescription] = useState(project?.description ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [latest, setLatest] = useState<Project | null>(null);
  const mounted = useMounted();
  const dirty = name !== (base?.name ?? '') || description !== (base?.description ?? '');
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || latest) return;
    setBusy(true);
    onBusyChange(true);
    setError('');
    try {
      const input = { name: name.trim(), description };
      const result = base ? await api.updateProject(tenantId, base, input) : await api.createProject(tenantId, input);
      if (mounted.current) onSaved(result);
    } catch (caught) {
      if (!mounted.current || onAccessError(caught)) return;
      setError(messageFor(caught));
      if (caught instanceof ApiError && caught.latest && 'task_count' in caught.latest) setLatest(caught.latest);
    } finally {
      if (mounted.current) { setBusy(false); onBusyChange(false); }
    }
  }

  return (
    <form className="resource-form" onSubmit={submit}>
      <p className="muted">Project changes require the owner role. The server verifies this tenant membership for every request.</p>
      {base && <p className="revision-label">Editing project revision {base.revision}</p>}
      <label>Project name<input autoFocus required maxLength={120} value={name} disabled={busy} onChange={e => setName(e.target.value)} /></label>
      <label>Project description<textarea rows={4} maxLength={2000} value={description} disabled={busy} onChange={e => setDescription(e.target.value)} /></label>
      {error && <p role="alert" className="error">{error} Your draft is retained.</p>}
      {latest && <section className="conflict-panel" aria-label="Latest project version">
        <h3>Latest project revision {latest.revision}</h3>
        <p>{latest.name}</p><p className="plain-text">{latest.description}</p>
        <button type="button" className="secondary" onClick={() => {
          setBase(latest); setName(latest.name); setDescription(latest.description); setLatest(null); setError('');
        }}>Reload latest and discard edits</button>
      </section>}
      <div className="form-actions">
        <button type="button" className="secondary" disabled={busy} onClick={onCancel}>Cancel</button>
        <button disabled={busy || Boolean(latest) || !name.trim()}>{busy ? 'Saving…' : base ? 'Save project' : 'Create project'}</button>
      </div>
    </form>
  );
}

export function TaskForm({ scope, members, task, onSaved, onCancel, onBusyChange, onDirtyChange, onAccessError }: Callbacks & {
  scope: TaskScope;
  members: Member[];
  task?: Task;
  onSaved: (task: Task) => void;
}) {
  const [base, setBase] = useState(task);
  const [title, setTitle] = useState(task?.title ?? '');
  const [description, setDescription] = useState(task?.description ?? '');
  const [status, setStatus] = useState<TaskStatus>(task?.status ?? 'todo');
  const [assigned, setAssigned] = useState(task?.assigned_user_id ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [latest, setLatest] = useState<Task | null>(null);
  const mounted = useMounted();
  const dirty = title !== (base?.title ?? '') || description !== (base?.description ?? '') || status !== (base?.status ?? 'todo') || assigned !== (base?.assigned_user_id ?? '');
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || latest) return;
    setBusy(true);
    onBusyChange(true);
    setError('');
    try {
      const input = { title: title.trim(), description, status, assigned_user_id: assigned || null };
      const result = base ? await api.updateTask(scope, base, input) : await api.createTask(scope, input);
      if (mounted.current) onSaved(result);
    } catch (caught) {
      if (!mounted.current || onAccessError(caught)) return;
      setError(messageFor(caught));
      if (caught instanceof ApiError && caught.latest && 'status' in caught.latest) setLatest(caught.latest);
    } finally {
      if (mounted.current) { setBusy(false); onBusyChange(false); }
    }
  }

  return (
    <form className="resource-form" onSubmit={submit}>
      <p className="muted">Owners and members can manage tasks within their authorized tenant. Assignees must belong to this tenant.</p>
      {base && <p className="revision-label">Editing task revision {base.revision}</p>}
      <label>Task title<input autoFocus required maxLength={160} value={title} disabled={busy} onChange={e => setTitle(e.target.value)} /></label>
      <label>Task description<textarea rows={4} maxLength={4000} value={description} disabled={busy} onChange={e => setDescription(e.target.value)} /></label>
      <div className="form-grid">
        <label>Task status<select aria-label="Task status" value={status} disabled={busy} onChange={e => setStatus(e.target.value as TaskStatus)}>{statuses.map(value => <option key={value} value={value}>{statusNames[value]}</option>)}</select></label>
        <label>Assigned member<select aria-label="Assigned member" value={assigned} disabled={busy} onChange={e => setAssigned(e.target.value)}><option value="">Unassigned</option>{members.map(member => <option key={member.user_id} value={member.user_id}>{member.display_name}</option>)}</select></label>
      </div>
      {error && <p role="alert" className="error">{error} Your draft is retained.</p>}
      {latest && <section className="conflict-panel" aria-label="Latest task version">
        <h3>Latest task revision {latest.revision}</h3>
        <p>{latest.title}</p><p className="plain-text">{latest.description}</p>
        <p>{statusNames[latest.status]} · {latest.assigned_user_name ?? 'Unassigned'}</p>
        <button type="button" className="secondary" onClick={() => {
          setBase(latest); setTitle(latest.title); setDescription(latest.description); setStatus(latest.status); setAssigned(latest.assigned_user_id ?? ''); setLatest(null); setError('');
        }}>Reload latest and discard edits</button>
      </section>}
      <div className="form-actions">
        <button type="button" className="secondary" disabled={busy} onClick={onCancel}>Cancel</button>
        <button disabled={busy || Boolean(latest) || !title.trim()}>{busy ? 'Saving…' : base ? 'Save task' : 'Create task'}</button>
      </div>
    </form>
  );
}

export function DeleteResource({ tenantId, project, task, onDeleted, onCancel, onBusyChange, onAccessError }: {
  tenantId: string;
  project: Project;
  task?: Task;
  onDeleted: () => void;
  onCancel: () => void;
  onBusyChange: (busy: boolean) => void;
  onAccessError: (error: unknown) => boolean;
}) {
  const [base, setBase] = useState<Project | Task>(task ?? project);
  const [latest, setLatest] = useState<Project | Task | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const mounted = useMounted();
  const isTask = 'status' in base;
  const nonempty = !isTask && base.task_count > 0;
  async function remove() {
    if (busy || latest || nonempty) return;
    setBusy(true); onBusyChange(true); setError('');
    try {
      if ('status' in base) await api.deleteTask({ tenantId, projectId: project.id }, base);
      else await api.deleteProject(tenantId, base);
      if (mounted.current) onDeleted();
    } catch (caught) {
      if (!mounted.current || onAccessError(caught)) return;
      setError(messageFor(caught));
      if (caught instanceof ApiError && caught.latest) setLatest(caught.latest);
    } finally {
      if (mounted.current) { setBusy(false); onBusyChange(false); }
    }
  }
  return (
    <div className="delete-copy">
      <p>Delete <strong>{'title' in base ? base.title : base.name}</strong> from this tenant?</p>
      <p className="revision-label">Confirmation uses revision {base.revision}. This cannot be undone.</p>
      {nonempty && <p className="notice">Projects can only be deleted after their tasks have been removed.</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {latest && <section className="conflict-panel" aria-label="Latest deletion target">
        <h3>Review latest revision {latest.revision}</h3>
        <p>{'title' in latest ? latest.title : latest.name}</p>
        <p className="plain-text">{latest.description}</p>
        <button className="secondary" onClick={() => { setBase(latest); setLatest(null); setError(''); }}>Use latest version for confirmation</button>
      </section>}
      <div className="form-actions">
        <button className="secondary" disabled={busy} onClick={onCancel}>Cancel</button>
        <button className="danger-button" disabled={busy || Boolean(latest) || nonempty} onClick={() => void remove()}>{busy ? 'Deleting…' : isTask ? 'Delete task' : 'Delete project'}</button>
      </div>
    </div>
  );
}
