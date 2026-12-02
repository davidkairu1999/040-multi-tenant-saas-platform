import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { api, messageFor, statuses } from './api';
import type { Member, Profile, Project, Task, TaskFilters, TaskStatus } from './api';
import { dateLabel, statusNames } from './format';
import Dialog from './Dialog';
import { DeleteResource, ProjectForm, TaskForm } from './ResourceForms';

type Modal = { kind: 'project'; project?: Project } | { kind: 'task'; task?: Task } | { kind: 'deleteProject'; project: Project } | { kind: 'deleteTask'; task: Task };
const emptyFilters: TaskFilters = { q: '', status: '', assigned_user_id: '' };

export default function Workspace({ profile, notice, onSignOut, onAccessError }: {
  profile: Profile;
  notice: string;
  onSignOut: () => void;
  onAccessError: (error: unknown) => boolean;
}) {
  const [tenantId, setTenantId] = useState(profile.memberships[0]?.tenant_id ?? '');
  const [tenant, setTenant] = useState<Awaited<ReturnType<typeof api.tenant>> | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [tenantLoading, setTenantLoading] = useState(true);
  const [tasksLoading, setTasksLoading] = useState(false);
  const [tenantError, setTenantError] = useState('');
  const [taskError, setTaskError] = useState('');
  const [tenantVersion, setTenantVersion] = useState(0);
  const [taskVersion, setTaskVersion] = useState(0);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<TaskStatus | ''>('');
  const [assignee, setAssignee] = useState('');
  const [filters, setFilters] = useState<TaskFilters>(emptyFilters);
  const [modal, setModal] = useState<Modal | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ run: () => void; closing: boolean } | null>(null);
  const [savedNotice, setSavedNotice] = useState('');
  const generation = useRef(0);
  const project = projects.find(item => item.id === projectId);
  const owner = tenant?.role === 'owner';
  const renderGeneration = generation.current;

  function guardedAccess(error: unknown) {
    if (renderGeneration !== generation.current) return true;
    return onAccessError(error);
  }

  useEffect(() => {
    if (!tenantId) { setTenantLoading(false); return; }
    const controller = new AbortController();
    const requestGeneration = generation.current;
    setTenantLoading(true);
    setTenantError('');
    Promise.all([api.tenant(tenantId, controller.signal), api.projects(tenantId, controller.signal), api.members(tenantId, controller.signal)])
      .then(([nextTenant, nextProjects, nextMembers]) => {
        if (controller.signal.aborted || requestGeneration !== generation.current) return;
        setTenant(nextTenant);
        setProjects(nextProjects);
        setMembers(nextMembers);
        const nextProjectId = nextProjects.some(item => item.id === projectId) ? projectId : nextProjects[0]?.id ?? null;
        if (nextProjectId !== projectId) {
          // A concurrently removed project can change the fallback selection.
          // Treat it like explicit navigation before accepting any task result.
          generation.current += 1;
          resetProjectState();
          setProjectId(nextProjectId);
          setTenantLoading(false);
        }
      })
      .catch(error => {
        if (controller.signal.aborted || requestGeneration !== generation.current) return;
        if (!onAccessError(error)) setTenantError(messageFor(error));
      })
      .finally(() => {
        if (!controller.signal.aborted && requestGeneration === generation.current) setTenantLoading(false);
      });
    return () => controller.abort();
  }, [tenantId, tenantVersion, onAccessError]);

  useEffect(() => {
    if (!projectId || !tenantId) return;
    const controller = new AbortController();
    const requestGeneration = generation.current;
    setTasksLoading(true);
    setTaskError('');
    api.tasks({ tenantId, projectId }, filters, controller.signal)
      .then(items => {
        if (!controller.signal.aborted && requestGeneration === generation.current) setTasks(items);
      })
      .catch(error => {
        if (controller.signal.aborted || requestGeneration !== generation.current) return;
        if (!onAccessError(error)) setTaskError(messageFor(error));
      })
      .finally(() => {
        if (!controller.signal.aborted && requestGeneration === generation.current) setTasksLoading(false);
      });
    return () => controller.abort();
  }, [tenantId, projectId, filters, taskVersion, onAccessError]);

  useEffect(() => () => { generation.current += 1; }, []);

  function resetProjectState() {
    setTasks(null); setTaskError(''); setQuery(''); setStatus(''); setAssignee('');
    setFilters(emptyFilters); setModal(null); setDirty(false); setSavedNotice('');
  }
  function changeTenant(next: string) {
    if (next === tenantId) return;
    generation.current += 1;
    setTenant(null); setProjects([]); setMembers([]); setProjectId(null); setTenantError('');
    resetProjectState();
    setTenantId(next);
  }
  function changeProject(next: string) {
    if (next === projectId) return;
    generation.current += 1;
    resetProjectState();
    setProjectId(next);
  }
  function navigate(run: () => void, closing = false) {
    if (busy) return;
    if (dirty) setPending({ run, closing });
    else run();
  }
  function closeModal() {
    navigate(() => { setModal(null); setDirty(false); }, true);
  }
  function applyFilters(event: FormEvent) {
    event.preventDefault();
    setFilters({ q: query.trim(), status, assigned_user_id: assignee });
  }
  function saved(message: string) {
    setModal(null); setDirty(false); setBusy(false); setSavedNotice(message);
    setTenantVersion(value => value + 1); setTaskVersion(value => value + 1);
  }
  const modalTitle = modal?.kind === 'project' ? modal.project ? 'Edit project' : 'Create project'
    : modal?.kind === 'task' ? modal.task ? 'Edit task' : 'Create task'
      : modal?.kind === 'deleteTask' ? 'Delete task?' : 'Delete project?';

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">Skip to tenant workspace</a>
      <aside className="sidebar">
        <a className="brand" href="#main"><span className="brand-mark" aria-hidden="true">h</span>harbor<span>.</span></a>
        <p className="sidebar-eyebrow">YOUR AUTHORIZED WORKSPACES</p>
        <label className="tenant-select">Tenant
          <select aria-label="Tenant" value={tenantId} disabled={busy} onChange={e => { const next = e.target.value; navigate(() => changeTenant(next)); }}>
            {profile.memberships.map(item => <option key={item.tenant_id} value={item.tenant_id}>{item.tenant_name}</option>)}
          </select>
        </label>
        <div className="tenant-role"><span className={`role-badge ${owner ? 'owner' : ''}`}>{tenant ? owner ? 'Owner' : 'Member' : 'Checking access'}</span><p>{owner ? 'Manage projects and tasks.' : 'Read projects. Manage tenant tasks.'}</p></div>
        <nav aria-label="Tenant workspace navigation"><a href="#projects" className="active"><span aria-hidden="true">▦</span>Projects</a><a href="#members"><span aria-hidden="true">◉</span>Tenant members</a></nav>
        <div className="sidebar-note"><span aria-hidden="true">◇</span><h2>Focused work.<br />Clear boundaries.</h2><p>Every project and task belongs to one tenant. Access is checked on the server.</p></div>
        <div className="signed-in-card"><span className="user-avatar" aria-hidden="true">{profile.user.display_name[0]}</span><div><strong>{profile.user.display_name}</strong><p>{profile.user.username}</p></div></div>
        <button className="sign-out" onClick={onSignOut}>Sign out<span aria-hidden="true"> ↗</span></button>
      </aside>
      <main id="main">
        <header className="topbar"><span>Workspace <i>/</i> <strong>{tenant?.name ?? 'Authorized tenant'}</strong></span><span className="local-pill"><b />LOCAL DEMO</span></header>
        <div className="page-heading"><div><p className="eyebrow">ROOM FOR YOUR NEXT STEP</p><h1>A clear view of your work.</h1><p>Bring projects, tasks, and the right people into focus.</p></div>{owner && <button disabled={busy || tenantLoading} onClick={() => navigate(() => { setDirty(false); setModal({ kind: 'project' }); })}><span aria-hidden="true">＋ </span>Create project</button>}</div>
        {notice && <p className="notice" role="status">{notice}</p>}
        {!profile.memberships.length && <section className="empty"><h2>No authorized tenant memberships.</h2><p>This session cannot access any tenant workspace.</p></section>}
        <div className="workspace-status" role="status" aria-live="polite">{tenantLoading ? 'Loading authorized tenant data…' : savedNotice}</div>
        {tenantError && <div className="error" role="alert"><p>{tenantError}</p><button className="secondary" onClick={() => setTenantVersion(value => value + 1)}>Retry tenant</button></div>}
        {tenant && !tenantError && <>
          <section className="tenant-banner" aria-label="Current tenant boundary"><div><span className="tenant-emblem" aria-hidden="true">{tenant.name[0]}</span><div><p className="eyebrow">CURRENT TENANT</p><h2>{tenant.name}</h2><p>{projects.length} projects · {members.length} authorized members</p></div></div><p>{owner ? 'Owner access: create, edit and delete empty projects; manage all tenant tasks.' : 'Member access: view projects and create, edit or delete tasks. Project changes require an owner.'}</p></section>
          <div className="workspace-grid" id="projects">
            <aside className="projects-panel" aria-labelledby="projects-heading"><div className="panel-heading"><h2 id="projects-heading">Projects</h2><span className="count">{projects.length}</span></div>
              <div className="project-list" aria-busy={tenantLoading} inert={tenantLoading || busy}>
                {projects.map(item => <article className={item.id === projectId ? 'project-card selected' : 'project-card'} key={item.id}>
                  <button aria-label={`Open project ${item.id}: ${item.name}`} aria-current={item.id === projectId ? 'true' : undefined} onClick={() => navigate(() => changeProject(item.id))}>{item.name}<span aria-hidden="true">↗</span></button>
                  <p>{item.description || 'No description added.'}</p><div><span>{item.task_count} tasks</span><span>Revision {item.revision}</span></div>
                </article>)}
              </div>
              {!projects.length && <div className="empty"><strong>No projects in this tenant.</strong><p>{owner ? 'Create a project to get started.' : 'An owner can create the first project.'}</p></div>}
              <p className="project-note">Project lists and membership details are scoped to the selected tenant.</p>
            </aside>
            <section className="tasks-panel" aria-labelledby="tasks-heading">
              {project ? <>
                <div className="project-heading"><div><p className="eyebrow">SELECTED PROJECT</p><h2 id="tasks-heading">{project.name}</h2><p className="plain-text">{project.description || 'A focused place for this tenant’s tasks.'}</p></div>
                  {owner && <div className="project-actions"><button className="text-button" aria-label={`Edit project ${project.id}`} disabled={busy || tenantLoading} onClick={() => { setDirty(false); setModal({ kind: 'project', project }); }}>Edit project</button><button className="text-button danger-text" aria-label={`Delete project ${project.id}`} disabled={busy || tenantLoading} onClick={() => setModal({ kind: 'deleteProject', project })}>Delete project</button></div>}
                </div>
                <section className="task-metrics" aria-label="Tasks matching selected filters">{statuses.map(value => <article key={value}><span className={`metric-dot ${value}`} aria-hidden="true" /><span>{statusNames[value]}</span><strong>{tasks ? tasks.filter(task => task.status === value).length : '—'}</strong></article>)}</section>
                <div className="task-list-heading"><div><h3>Project tasks <span className="count">{tasks?.length ?? '…'}</span></h3><p>Counts follow the filters below.</p></div><button disabled={busy || tenantLoading} onClick={() => { setDirty(false); setModal({ kind: 'task' }); }}><span aria-hidden="true">＋ </span>Create task</button></div>
                <form className="filter-panel" onSubmit={applyFilters}>
                  <label>Search tasks<input type="search" maxLength={200} placeholder="Title or description…" value={query} onChange={e => setQuery(e.target.value)} /></label>
                  <label>Status filter<select aria-label="Status filter" value={status} onChange={e => setStatus(e.target.value as TaskStatus | '')}><option value="">All statuses</option>{statuses.map(value => <option key={value} value={value}>{statusNames[value]}</option>)}</select></label>
                  <label>Assignee filter<select aria-label="Assignee filter" value={assignee} onChange={e => setAssignee(e.target.value)}><option value="">All members</option><option value="unassigned">Unassigned</option>{members.map(member => <option key={member.user_id} value={member.user_id}>{member.display_name}</option>)}</select></label>
                  <div><button className="secondary">Apply filters</button><button type="button" className="text-button" onClick={() => { setQuery(''); setStatus(''); setAssignee(''); setFilters(emptyFilters); }}>Clear filters</button></div>
                </form>
                <div className="task-status" role="status">{tasksLoading ? 'Loading tasks for this tenant and project…' : ''}</div>
                {taskError && <div className="error" role="alert"><p>{taskError}</p><button className="secondary" onClick={() => setTaskVersion(value => value + 1)}>Retry tasks</button></div>}
                {!taskError && <div aria-busy={tasksLoading} inert={tasksLoading || busy}>
                  {tasks?.length === 0 && <div className="empty"><strong>No tasks match these filters.</strong><p>Clear filters or create a fictional task in this project.</p></div>}
                  <div className="table-scroll" role="region" aria-label="Tenant task table" tabIndex={0}><table><caption className="sr-only">Tasks in selected project</caption><thead><tr><th scope="col">Task</th><th scope="col">Status</th><th scope="col">Assigned to</th><th scope="col">Updated (UTC)</th><th scope="col">Actions</th></tr></thead><tbody>{tasks?.map(task => <tr key={task.id}>
                    <th scope="row"><button className="task-title" aria-label={`Open ${task.title}`} onClick={() => { setDirty(false); setModal({ kind: 'task', task }); }}>{task.title}</button><span className="task-description">{task.description || 'No description'}</span><span className="task-revision">Revision {task.revision}</span></th>
                    <td><span className={`status-badge ${task.status}`}>{statusNames[task.status]}</span></td><td>{task.assigned_user_name ?? 'Unassigned'}</td><td>{dateLabel(task.updated_at)}</td><td><div className="row-actions"><button className="text-button" aria-label={`Edit task ${task.id}`} onClick={() => { setDirty(false); setModal({ kind: 'task', task }); }}>Edit</button><button className="text-button danger-text" aria-label={`Delete task ${task.id}`} onClick={() => setModal({ kind: 'deleteTask', task })}>Delete</button></div></td>
                  </tr>)}</tbody></table></div>
                </div>}
              </> : <div className="empty project-empty"><h2 id="tasks-heading">A clear place to start.</h2><p>Select a project to see its tenant-scoped tasks.</p></div>}
            </section>
          </div>
          <section className="members-panel" id="members" aria-labelledby="members-heading"><div><p className="eyebrow">PEOPLE IN THIS TENANT</p><h2 id="members-heading">Authorized members</h2><p>Assignments stay within {tenant.name}.</p></div><div className="member-list">{members.map(member => <article key={member.user_id}><span className="member-avatar" aria-hidden="true">{member.display_name[0]}</span><div><strong>{member.display_name}</strong><span>{member.role === 'owner' ? 'Owner' : 'Member'}</span></div></article>)}</div></section>
        </>}
        <footer><span>Fictional tenants and identities. Loopback demonstration only.</span><span>Project 040 · Multi-Tenant SaaS Platform</span></footer>
      </main>
      {modal && <Dialog title={modalTitle} onClose={closeModal} busy={busy}>
        {modal.kind === 'project' && <ProjectForm tenantId={tenantId} project={modal.project} onAccessError={guardedAccess} onBusyChange={setBusy} onDirtyChange={setDirty} onCancel={closeModal} onSaved={result => {
          if (result.id !== projectId) { generation.current += 1; resetProjectState(); }
          setProjectId(result.id);
          saved('Project saved in the current tenant.');
        }} />}
        {modal.kind === 'task' && project && <TaskForm scope={{ tenantId, projectId: project.id }} members={members} task={modal.task} onAccessError={guardedAccess} onBusyChange={setBusy} onDirtyChange={setDirty} onCancel={closeModal} onSaved={() => saved('Task saved in the current tenant and project.')} />}
        {modal.kind === 'deleteProject' && <DeleteResource tenantId={tenantId} project={modal.project} onAccessError={guardedAccess} onBusyChange={setBusy} onCancel={closeModal} onDeleted={() => {
          generation.current += 1;
          resetProjectState();
          setProjectId(null);
          saved('Empty project deleted from this tenant.');
        }} />}
        {modal.kind === 'deleteTask' && project && <DeleteResource tenantId={tenantId} project={project} task={modal.task} onAccessError={guardedAccess} onBusyChange={setBusy} onCancel={closeModal} onDeleted={() => saved('Task deleted from this tenant and project.')} />}
      </Dialog>}
      {pending && <Dialog title="Discard unsaved changes?" onClose={() => setPending(null)}><div className="delete-copy"><p>Your unsaved form will be discarded. Saved records remain unchanged.</p><div className="form-actions"><button className="secondary" onClick={() => setPending(null)}>Keep editing</button><button onClick={() => { const run = pending.run; setPending(null); run(); }}>Discard and {pending.closing ? 'close' : 'switch'}</button></div></div></Dialog>}
    </div>
  );
}
