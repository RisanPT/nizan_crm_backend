// Who may change what on a Team Dashboard task (pure — controllers/marketingTeamController.js applies them).
//
// • A task the system made for a piece of work — an edit job of a shoot, or a work's footage handed to an editor — follows that work:
//   its status, title and editor (and an edit job's due day) move only from Portfolio Management, and it is never deleted by hand.
//   Before, it could be ticked done or deleted from the task list while the edit stayed open, and the next edit change undid the tick.
// • A member's own task given by someone else keeps what the giver planned — title, brief, due date, priority, brand, project — and the
//   member moves its status, progress, category and attachments (and comments). A task they made for themselves is all theirs.
// • Deleting: the Marketing Manager / Creative Director, or the member who made the task while it is still theirs (a task the manager
//   has since given to someone else is not deleted by whoever first wrote it).

const norm = (x) => (x === undefined || x === null ? '' : String(x));

/** The fields a task's giver plans; the member it is given to cannot change them. */
export const PLAN_FIELDS = ['title', 'description', 'dueDate', 'priority', 'brand', 'projectLabel', 'projectId', 'initiativeId', 'devProjectId', 'isDeliverable'];

/** What the work behind a job task decides. */
export const jobLockedFields = (job) => (job ? ['title', 'status', 'progress', 'assigneeId', ...(job.lockDue ? ['dueDate'] : [])] : []);

/** The [fields] whose cleaned new [value] differs from the [task] as stored. */
export const changedFields = (task, value, fields) => fields.filter((f) => f in (value ?? {}) && norm(value[f]) !== norm(task?.[f]));

/** May change the planned fields: a task runner, or whoever made the task. */
export const mayPlanTask = ({ manager, userId, task }) => !!manager || (!!userId && norm(task?.createdBy) === norm(userId));

/** May delete: never a job task or a Coordinations request; a task runner; or its maker while it is still their own. */
export const mayDeleteTask = ({ manager, userId, ownId, task, job }) =>
  !job && (task?.source ?? 'task') !== 'request' && (!!manager || (!!userId && norm(task?.createdBy) === norm(userId) && !!ownId && norm(task?.assigneeId) === norm(ownId)));
