export interface WorkStateRow {
  id: number;
  project: string;
  list_name: string;
  fields_json: string;
  created_at: string;
  created_at_epoch: number;
}

export function readWorkStateRows(
  database: { query: (sql: string) => { all: (...args: any[]) => any[] } },
  options?: { listName?: string },
): WorkStateRow[];

export function reduceWorkState(
  rows: WorkStateRow[],
  options?: { localDeviceId?: string },
): {
  events: Array<{ id: number; listName: string; project: string; fields: Record<string, any> }>;
  lists: Array<{
    name: string;
    project: string;
    tasks: Array<{
      name: string;
      fields: Record<string, any>;
      updatedAt: string;
      updatedAtEpoch: number;
      latestEntryId: number;
    }>;
  }>;
};
