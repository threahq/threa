import type { Request, Response } from "express"
import type { AgentSessionViewService } from "./session-view-service"

interface Dependencies {
  agentSessionViewService: AgentSessionViewService
}

export function createAgentSessionHandlers({ agentSessionViewService }: Dependencies) {
  return {
    /**
     * GET /api/workspaces/:workspaceId/agent-sessions/:sessionId
     *
     * Returns the agent session with its steps and persona info.
     * User must have access to the session's stream.
     */
    async getSession(req: Request, res: Response) {
      const result = await agentSessionViewService.getSession({
        workspaceId: req.workspaceId!,
        userId: req.user!.id,
        sessionId: req.params.sessionId,
      })

      if (result.error) {
        return res.status(result.status).json({ error: result.error })
      }

      res.json(result.data)
    },
  }
}
