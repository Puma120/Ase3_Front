// Per-user agent parameters (SQLite agent_params).

import { agentStateRepo } from "../local/db";
import type { AgentParams } from "../local/db";

export type { AgentParams };

export function getAgentParams(): Promise<AgentParams> {
  return agentStateRepo.getAgentParams();
}

export function updateAgentParams(patch: Partial<AgentParams>): Promise<AgentParams> {
  return agentStateRepo.updateAgentParams(patch);
}
