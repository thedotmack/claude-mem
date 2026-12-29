/** True when `status` closes its item or list, whatever its letter case. Any other value, or none, leaves it open. */
export function isClosedWorkStateStatus(status: unknown): boolean;

/** What a close by `close_task_id` stores; `fields` is the write without that directive. */
export function closeByIdFields<V>(fields: Record<string, V>, task: string): Record<string, V | string>;
