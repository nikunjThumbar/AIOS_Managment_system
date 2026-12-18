import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

/** Why a run was stopped; shown to people and stored as the error. */
export class RunStopped extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RunStopped';
  }
}

export interface LiveRunInfo {
  id: string;
  organizationId: string;
  agentId: string;
  agentName: string;
  userId?: string;
  source: string;
  /** First words of what the agent was asked. */
  label: string;
  startedAt: number;
  /** What it is doing right now, e.g. "Calling Gemini 3.5 Flash" or "Tool: web_search". */
  activity: string;
  steps: number;
}

interface LiveRun extends LiveRunInfo {
  controller: AbortController;
}

export interface RunHandle {
  id: string;
  signal: AbortSignal;
  setActivity(text: string, step?: boolean): void;
  end(): void;
}

/**
 * Every agent run in progress, in this API process. The Control Center lists them and can stop
 * one run, every run of one agent, or every run in the organization (the kill switch).
 */
@Injectable()
export class RunRegistry {
  private readonly runs = new Map<string, LiveRun>();

  start(
    info: Omit<LiveRunInfo, 'id' | 'startedAt' | 'activity' | 'steps'>,
  ): RunHandle {
    const run: LiveRun = {
      ...info,
      id: randomUUID(),
      startedAt: Date.now(),
      activity: 'Starting',
      steps: 0,
      controller: new AbortController(),
    };
    this.runs.set(run.id, run);
    return {
      id: run.id,
      signal: run.controller.signal,
      setActivity: (text, step) => {
        run.activity = text;
        if (step) run.steps++;
      },
      end: () => this.runs.delete(run.id),
    };
  }

  list(organizationId: string): LiveRunInfo[] {
    return [...this.runs.values()]
      .filter((r) => r.organizationId === organizationId)
      .map(({ controller: _c, ...info }) => info)
      .sort((a, b) => a.startedAt - b.startedAt);
  }

  private abort(runs: LiveRun[], reason: string) {
    for (const r of runs) r.controller.abort(new RunStopped(reason));
    return runs.length;
  }

  stop(organizationId: string, id: string, reason = 'Stopped by a person') {
    const r = this.runs.get(id);
    return r && r.organizationId === organizationId
      ? this.abort([r], reason)
      : 0;
  }

  stopAgent(
    organizationId: string,
    agentId: string,
    reason = 'Agent stopped by a person',
  ) {
    return this.abort(
      [...this.runs.values()].filter(
        (r) => r.organizationId === organizationId && r.agentId === agentId,
      ),
      reason,
    );
  }

  stopUser(organizationId: string, userId: string, reason: string) {
    return this.abort([...this.runs.values()].filter((r) => r.organizationId === organizationId && r.userId === userId), reason);
  }

  stopAll(organizationId: string, reason = 'All agents stopped (kill switch)') {
    return this.abort(
      [...this.runs.values()].filter(
        (r) => r.organizationId === organizationId,
      ),
      reason,
    );
  }
}
