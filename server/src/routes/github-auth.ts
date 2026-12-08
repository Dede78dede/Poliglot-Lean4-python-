import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { validateRequest, getValidated } from '../middleware/validate-request';
import { sendProblemCode } from '../middleware/error-handler';
import { getErrorMessage } from '../../../shared/errors/error-utils';

const DeviceCodeSchema = z.object({
  clientId: z.string().trim().regex(/^[a-zA-Z0-9._-]{4,128}$/).optional(),
});

const DeviceTokenSchema = z.object({
  clientId: z.string().trim().regex(/^[a-zA-Z0-9._-]{4,128}$/).optional(),
  deviceCode: z.string().trim().min(1).max(256),
});

export function createGitHubAuthRouter(): Router {
  const router = Router();

  // POST /api/v1/auth/github/device/code
  router.post(
    '/device/code',
    validateRequest({ body: DeviceCodeSchema }),
    async (req: Request, res: Response) => {
      try {
        const { body } = getValidated<
          Record<string, string>,
          Record<string, unknown>,
          z.infer<typeof DeviceCodeSchema>
        >(res);

        const resolvedClientId = body.clientId || process.env.GITHUB_CLIENT_ID;
        if (!resolvedClientId) {
          sendProblemCode(req, res, 'INVALID_JSON_INPUT', {
            error: 'MISSING_CLIENT_ID',
            detail:
              'GitHub OAuth Client ID is required to initiate Device Flow. Please provide a Client ID or use a Personal Access Token (PAT).',
          });
          return;
        }

        const response = await fetch('https://github.com/login/device/code', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            client_id: resolvedClientId,
            scope: 'repo,contents:write',
          }),
        });

        const data = (await response.json()) as { error?: string; error_description?: string };
        if (!response.ok || data.error) {
          sendProblemCode(
            req,
            res,
            response.status >= 500 ? 'BAD_GATEWAY' : 'INVALID_JSON_INPUT',
            {
              error: data.error || 'DEVICE_FLOW_FAILED',
              status: response.status >= 400 ? response.status : 400,
              detail: data.error_description || 'Failed to start GitHub device flow',
            }
          );
          return;
        }

        res.json(data);
      } catch (err: unknown) {
        sendProblemCode(req, res, 'INTERNAL_SERVER_ERROR', { detail: getErrorMessage(err) });
      }
    }
  );

  // POST /api/v1/auth/github/device/token
  router.post(
    '/device/token',
    validateRequest({ body: DeviceTokenSchema }),
    async (req: Request, res: Response) => {
      try {
        const { body } = getValidated<
          Record<string, string>,
          Record<string, unknown>,
          z.infer<typeof DeviceTokenSchema>
        >(res);

        const resolvedClientId = body.clientId || process.env.GITHUB_CLIENT_ID;
        if (!resolvedClientId) {
          sendProblemCode(req, res, 'INVALID_JSON_INPUT', {
            error: 'MISSING_CLIENT_ID',
            detail: 'GitHub OAuth Client ID is required.',
          });
          return;
        }

        const response = await fetch('https://github.com/login/oauth/access_token', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            client_id: resolvedClientId,
            device_code: body.deviceCode,
            grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          }),
        });

        const data: unknown = await response.json();
        res.json(data);
      } catch (err: unknown) {
        sendProblemCode(req, res, 'INTERNAL_SERVER_ERROR', { detail: getErrorMessage(err) });
      }
    }
  );

  return router;
}
