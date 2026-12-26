// Trusted desktop integrations supply a scoped workspace and a fixed test command.
// Agents never receive command, filesystem, browser or credential capabilities.
export type IssueRole = 'diagnose' | 'implement' | 'verify';
export interface IssueContext {
  signal: AbortSignal;
  /** Runs at a stage boundary, after resume and a fresh identity check. */
  step<T>(actor: string, title: string, work: () => Promise<T>): Promise<T>;
  ask(role: IssueRole, prompt: string): Promise<string>;
  // Steering is local input. The project must interpret it before any external use.
  steering(): string[];
}

export interface IssueProject {
  url: string;
  recipient: string;
  accepts(goal: string): boolean;
  matches(title: string, text: string): boolean;
  invoke(role: IssueRole, prompt: string, signal: AbortSignal): Promise<string>;
  run(context: IssueContext): Promise<{ publish(): string }>;
}
