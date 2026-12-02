export const statusNames = { todo: 'To do', in_progress: 'In progress', done: 'Done' };
export const dateLabel = (value: string) => new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
}).format(new Date(value));
