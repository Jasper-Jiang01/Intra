import { RESULT_FIELD_KEYS, type ReadRequestSummary, type ResultField, type TaskResult } from './broker-types.ts';

function resultField(key: string): ResultField {
  return RESULT_FIELD_KEYS.find((allowed) => allowed === key) ?? 'other';
}

export function taskProgress() {
  return { completed: 0, failed: 0, unfinished: 0, drafts: 0 };
}

export type TaskProgress = ReturnType<typeof taskProgress>;
export type TaskActionOutcome = 'done' | 'draft' | 'failed' | 'unfinished';

// Include calls queued behind another action. At release, any call still in flight
// has no confirmed result and must not update the ended task or a later grant.
export function beginOutcome(progress: TaskProgress) {
  progress.unfinished++;
  return (outcome: TaskActionOutcome) => {
    if (outcome === 'unfinished') return;
    progress.unfinished--;
    if (outcome === 'failed') progress.failed++;
    else {
      progress.completed++;
      if (outcome === 'draft') progress.drafts++;
    }
  };
}

/** Host-only, memory-only projections. Never copy a request, payload or browser step. */
export class TaskResults {
  private readonly rows = new Map<string, TaskResult>();
  private readonly approved = new WeakMap<ReadRequestSummary, { approvedFields: number; fieldCategories: ResultField[] }>();

  list(): TaskResult[] {
    return structuredClone([...this.rows.values()].reverse());
  }

  private push(key: string, row: TaskResult) {
    this.rows.delete(key);
    this.rows.set(key, row);
    if (this.rows.size > 30) this.rows.delete(this.rows.keys().next().value!);
  }

  end(clientId: string, grant: {
    clientLabel: string; taskId: string; tabId: string; progress: TaskProgress;
  }, status: Extract<TaskResult, { kind: 'task' }>['status']) {
    const { taskId, tabId, clientLabel, progress } = grant;
    this.push(taskId, {
      kind: 'task', clientId, clientLabel, taskId, tabId, status,
      updatedAt: new Date().toISOString(), ...progress,
    });
  }

  delivery(req: ReadRequestSummary, fieldKeys?: string[]) {
    if (req.status === 'waiting_user') return;
    // Profiles can provide arbitrary keys and labels. Store only exact built-in
    // categories, even for requests waiting for pickup after their card ages out.
    const fields = fieldKeys ? {
      approvedFields: fieldKeys.length,
      fieldCategories: [...new Set(fieldKeys.map(resultField))],
    } : this.approved.get(req) ?? { approvedFields: 0, fieldCategories: [] };
    if (req.status === 'approved_ready') this.approved.set(req, fields);
    const { requestId, principalId, clientLabel, selectedTabId, updatedAt, status } = req;
    this.push(requestId, {
      kind: 'delivery', clientId: principalId, clientLabel, requestId, tabId: selectedTabId, updatedAt,
      status, ...fields,
      ...(status === 'consumed' && req.evidenceId ? { evidenceId: req.evidenceId } : {}),
    });
    if (status !== 'approved_ready') this.approved.delete(req);
  }

  markEvidence(evidenceId: string, stale: boolean) {
    for (const row of this.rows.values()) {
      if (row.kind === 'delivery' && row.evidenceId === evidenceId && !!row.stale !== stale) {
        row.stale = stale;
        return true;
      }
    }
    return false;
  }

  closeTab(tabId: string) {
    let changed = false;
    for (const row of this.rows.values()) {
      if (row.kind === 'delivery' && row.status === 'consumed' && row.tabId === tabId && !row.stale) {
        row.stale = true;
        changed = true;
      }
    }
    return changed;
  }

  clear() {
    this.rows.clear();
  }
}
