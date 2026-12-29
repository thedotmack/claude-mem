// Which work-state statuses close an item or a list. This is the one definition: the SessionStart section, the
// work_state_write and work_state_read replies, My Work and the owner-goals readers all ask here, so an item that one
// of them shows as open is open in all of them. The statuses an agent is told to write are in
// shared/memory-instructions.ts.
const CLOSED_STATUSES = new Set(['done', 'dropped']);

/** True when `status` closes its item or list, whatever its letter case. Any other value, or none, leaves it open. */
export const isClosedWorkStateStatus = (status) => status != null && CLOSED_STATUSES.has(String(status).toLowerCase());

/** What a close by `close_task_id` stores, from the rest of its fields and the named item's task string. The close
 * route saves this and My Work rebuilds it from the captured call. Closing is the point of the id, so no status means
 * done, as does a null one (it only clears the key); an explicit status still wins (it may update instead). */
export const closeByIdFields = (fields, task) => ({ ...fields, task, status: fields.status ?? 'done' });
