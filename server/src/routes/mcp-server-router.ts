/**
 * MCP Streamable-HTTP Endpoint Router (`/mcp`)
 */

import { Router, type Request, type Response } from 'express';
import { streamableHttpServerHandler } from '../services/mcp/streamable-http';
import { registerFullMcpServerTools } from '../services/mcp/mcp-server';
import type { AuthenticatedRequest } from '../middleware/auth';

export function createMcpServerRouter(): Router {
  registerFullMcpServerTools();
  const router = Router();

  const handleAll = async (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const tenantId = authReq.principal?.tenantId ?? authReq.tenantId ?? 'default';
    const principalId = authReq.principal?.userId ?? authReq.userId ?? 'anonymous';
    const workspaceIdHeader = req.header('x-workspace-id');

    const response = await streamableHttpServerHandler.handleRequest(
      {
        method: req.method,
        path: req.path,
        headers: req.headers,
        body: req.body,
      },
      {
        preAuthenticated: Boolean(authReq.mcpAuthenticated),
        executionContext: {
          tenantId,
          principalId,
          ...(workspaceIdHeader ? { workspaceId: workspaceIdHeader } : {}),
        },
      }
    );

    for (const [headerName, headerValue] of Object.entries(response.headers)) {
      res.setHeader(headerName, headerValue);
    }

    res.status(response.status).json(response.body);
  };

  router.post('/discover', handleAll);
  router.post('/', handleAll);
  router.get('/', handleAll);
  router.delete('/', handleAll);
  router.all('/{*splat}', handleAll);

  return router;
}
