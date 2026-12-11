/**
 * MCP Streamable-HTTP Endpoint Router (`/mcp`)
 *
 * Bridges incoming Express HTTP requests to the stateless MCP 2026-07-28
 * streamable HTTP transport handler with tool registration preloaded.
 */

import { Router, type Request, type Response } from 'express';
import { streamableHttpServerHandler } from '../../../src/services/mcp/transports/streamable-http';
import { registerFullMcpServerTools } from '../../../src/services/mcp/mcp-server';
import type { AuthenticatedRequest } from '../middleware/auth';

export function createMcpServerRouter(): Router {
  registerFullMcpServerTools();
  const router = Router();

  const handleAll = async (req: Request, res: Response) => {
    const response = await streamableHttpServerHandler.handleRequest(
      {
        method: req.method,
        path: req.path,
        headers: req.headers,
        body: req.body,
      },
      {
        preAuthenticated: Boolean((req as AuthenticatedRequest).mcpAuthenticated),
      }
    );

    for (const [headerName, headerValue] of Object.entries(response.headers)) {
      res.setHeader(headerName, headerValue);
    }

    res.status(response.status).json(response.body);
  };

  // Mount handlers for POST, GET, DELETE, /discover, and all other methods on /mcp or /api/v1/mcp
  router.post('/discover', handleAll);
  router.post('/', handleAll);
  router.get('/', handleAll);
  router.delete('/', handleAll);
  router.all('/{*splat}', handleAll);

  return router;
}
