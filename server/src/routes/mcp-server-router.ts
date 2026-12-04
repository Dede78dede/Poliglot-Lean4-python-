/**
 * MCP Streamable-HTTP Endpoint Router (`/mcp`)
 *
 * Bridges incoming Express HTTP requests to the stateless MCP 2026-07-28
 * streamable HTTP transport handler with tool registration preloaded.
 */

import { Router, type Request, type Response } from 'express';
import { streamableHttpServerHandler } from '../../../src/services/mcp/transports/streamable-http';
import '../../../src/services/mcp/mcp-server'; // ensure tools are registered

export function createMcpServerRouter(): Router {
  const router = Router();

  const handleAll = async (req: Request, res: Response) => {
    try {
      const response = await streamableHttpServerHandler.handleRequest({
        method: req.method,
        path: req.path,
        headers: req.headers,
        body: req.body,
      });

      for (const [headerName, headerValue] of Object.entries(response.headers)) {
        res.setHeader(headerName, headerValue);
      }

      res.status(response.status).json(response.body);
    } catch (err: unknown) {
      res.status(500).json({
        error: 'Internal server error processing MCP request',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  // Mount handlers for POST, GET, DELETE, /discover, and all other methods on /mcp or /api/v1/mcp
  router.post('/discover', handleAll);
  router.post('/', handleAll);
  router.get('/', handleAll);
  router.delete('/', handleAll);
  router.all('*', handleAll);

  return router;
}
