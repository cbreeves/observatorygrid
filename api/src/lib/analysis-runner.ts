// SPDX-License-Identifier: Apache-2.0
// Frame-analysis executions (docs/design/frame-analysis.md §6, §8): the responses API starts one per submitted
// response, named after the response's id, and an admin's re-run starts another (`<id>.r<n>`). Moderation stops the
// running one. The state machine's ARN comes from the environment (config.analysisStateMachineArn); without it
// (the analysis stack not deployed yet, local-infra) nothing is started and responses stay `submitted`.
import { StartExecutionCommand, StopExecutionCommand } from '@aws-sdk/client-sfn';
import type { Sender } from './response-files.ts';

export interface AnalysisInput {
  requestId: string;
  /** The response's own id (its RESP#<key>), as the state machine and the task expect. */
  responseId: string;
  /** The request needs a light curve: the state machine runs the photometry task (photometry.md; T-104). */
  photometry?: true;
}

export type StartOutcome = 'started' | 'exists' | 'unconfigured';

export interface AnalysisRunner {
  /** False when no state machine is configured. */
  readonly configured: boolean;
  /**
   * Starts execution `name`. A second start with the same name is a no-op: Step Functions answers a running
   * execution's name and input with that execution, and a finished one with ExecutionAlreadyExists ('exists').
   */
  start(name: string, input: AnalysisInput): Promise<StartOutcome>;
  /** Stops execution `name` if it exists (stopping a finished one changes nothing). */
  stop(name: string): Promise<void>;
}

/** Step Functions allows 80 characters: `<requestId>.<key>` is 73, so re-runs fit up to `.r99999`. */
export const MAX_EXECUTION_NAME = 80;

/** The execution of a response's `run`th analysis: the first is named after the response id. */
export function executionName(requestId: string, key: string, run: number): string {
  const name = run <= 1 ? `${requestId}.${key}` : `${requestId}.${key}.r${run}`;
  if (name.length > MAX_EXECUTION_NAME) throw new Error('executionName: too long');
  return name;
}

/** `arn:…:stateMachine:<sm>` → `arn:…:execution:<sm>:<name>`. */
export function executionArn(stateMachineArn: string, name: string): string {
  const parts = stateMachineArn.split(':');
  if (parts.length !== 7 || parts[5] !== 'stateMachine') throw new Error('executionArn: not a state machine ARN');
  parts[5] = 'execution';
  return `${parts.join(':')}:${name}`;
}

const isNamed = (err: unknown, ...names: string[]) => err instanceof Error && names.includes(err.name);

export function stepFunctionsRunner(client: Sender, stateMachineArn: string): AnalysisRunner {
  return {
    configured: stateMachineArn !== '',
    async start(name, input) {
      if (!stateMachineArn) return 'unconfigured';
      try {
        await client.send(new StartExecutionCommand({ stateMachineArn, name, input: JSON.stringify(input) }));
        return 'started';
      } catch (err) {
        if (isNamed(err, 'ExecutionAlreadyExists')) return 'exists';
        throw err;
      }
    },
    async stop(name) {
      if (!stateMachineArn) return;
      try {
        await client.send(new StopExecutionCommand({ executionArn: executionArn(stateMachineArn, name), cause: 'The response was removed by moderation.' }));
      } catch (err) {
        if (!isNamed(err, 'ExecutionDoesNotExist')) throw err;
      }
    },
  };
}
