import type { Principal } from '@intra/permissions';
import type {
  Artifact,
  CreateTaskInput,
  Evidence,
  RerunTaskInput,
  Run,
  RunStatus,
  RuntimeEvent,
  Step,
  TaskService,
} from '@intra/runtime';

export interface IntraClientOptions {
  service: TaskService;
  principal: Principal;
}

/**
 * Experimental @intra/sdk client.
 * In v0.1, binds directly to the local TaskService / restricted IPC transport
 * so external agents share the exact same runtime, grants, and event stream as the browser UI.
 */
export class IntraClient {
  private readonly service: TaskService;
  private readonly principal: Principal;

  constructor(options: IntraClientOptions) {
    this.service = options.service;
    this.principal = options.principal;
  }

  readonly tasks = {
    create: (input: CreateTaskInput): Promise<{ taskId: string; runId: string }> =>
      this.service.createTask(input, this.principal),
    rerun: (taskId: string, input: RerunTaskInput): Promise<{ runId: string }> =>
      this.service.rerunTask(taskId, input, this.principal),
  };

  readonly runs = {
    get: (runId: string): { run: Run; steps: Step[] } =>
      this.service.getRun(runId, this.principal),
    waitForCompletion: (runId: string): Promise<Run> =>
      this.service.waitForRun(runId),
    events: (runId: string, afterSeq = 0): RuntimeEvent[] =>
      this.service.getRunEvents(runId, afterSeq, this.principal),
    cancel: (runId: string): { status: RunStatus } =>
      this.service.cancelRun(runId, this.principal),
  };

  readonly artifacts = {
    get: (artifactId: string): Artifact =>
      this.service.getArtifact(artifactId, this.principal),
  };

  readonly evidence = {
    get: (evidenceId: string): Evidence =>
      this.service.getEvidence(evidenceId, this.principal),
  };
}

export * from './ipc-client.ts';
