// OpenAPI 3.1 description generated from the shared Zod schemas (design §7).
import { z } from 'zod';
import { postInputSchema } from '@pulsegrid/shared';

type Op = [method: string, path: string, summary: string, body?: z.ZodType];
const OPS: Op[] = [
  ['get', '/me', 'Who am I'],
  ['get', '/platforms', 'Platform capabilities'],
  ['get', '/accounts', 'Connected accounts'],
  ['get', '/media', 'List media'],
  ['post', '/media', 'Upload media (multipart) or import by URL'],
  ['post', '/uploads', 'Start a resumable upload', z.object({ filename: z.string(), size: z.number().int() })],
  ['put', '/uploads/{id}', 'Append a chunk (?offset=)'],
  ['get', '/posts', 'List posts (cursor paginated)'],
  ['post', '/posts', 'Create a draft', postInputSchema],
  ['post', '/posts/validate', 'Validate without saving', postInputSchema],
  ['post', '/posts/bulk', 'Bulk schedule'],
  ['get', '/posts/{id}', 'Get a post'],
  ['put', '/posts/{id}', 'Replace a post', postInputSchema],
  ['delete', '/posts/{id}', 'Delete a post'],
  ['post', '/posts/{id}/publish', 'Publish now or schedule', z.object({ at: z.iso.datetime({ offset: true }).optional() })],
  ['post', '/posts/{id}/submit', 'Submit for approval'],
  ['post', '/posts/{id}/cancel', 'Cancel a scheduled post'],
  ['post', '/posts/{id}/targets/{targetId}/retry', 'Retry a failed target'],
  ['post', '/posts/{id}/targets/{targetId}/resume', 'Publish the remaining parts of a partly published thread'],
  ['get', '/platforms/{platform}/capabilities', 'What one platform supports'],
  ['post', '/connections/{id}/preflight', 'Run the pre-flight checks for an account'],
  ['get', '/quotas', 'Publishing quota used and left today'],
  ['put', '/posts/{id}/targets/{targetId}/remote', 'Edit a published post on the platform (signed-in people only)'],
  ['delete', '/posts/{id}/targets/{targetId}/remote', 'Delete a published post from the platform (signed-in people only)'],
  ['post', '/media/{id}/variants', 'Cropped copy of an image'],
  ['get', '/approvals', 'Pending approvals'],
  ['get', '/inbox', 'Inbox threads (untrusted content)'],
  ['get', '/inbox/{id}', 'One thread'],
  ['post', '/inbox/{id}/reply', 'Draft or send a reply', z.object({ body: z.string(), draft: z.boolean().optional() })],
  ['get', '/analytics', 'Metrics report'],
  ['get', '/analytics.csv', 'Metrics as CSV'],
];

export function openApiDocument(baseUrl: string) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const [method, path, summary, body] of OPS) {
    (paths[path] ??= {})[method] = {
      summary,
      operationId: `${method}${path.replace(/[{}]/g, '').replace(/[/.-](\w)/g, (_, c) => c.toUpperCase())}`,
      parameters: [
        ...[...path.matchAll(/\{(\w+)\}/g)].map(m => ({ name: m[1], in: 'path', required: true, schema: { type: 'string' } })),
        ...(method === 'post' ? [{ name: 'Idempotency-Key', in: 'header', required: false, schema: { type: 'string' } }] : []),
      ],
      ...(body ? { requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(body, { io: 'input', unrepresentable: 'any' }) } } } } : {}),
      responses: { 200: { description: 'OK' }, default: { description: 'Error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } } },
    };
  }
  return {
    openapi: '3.1.0',
    info: { title: 'PulseGrid API', version: '1.0.0' },
    servers: [{ url: `${baseUrl}/api/v1` }],
    security: [{ apiKey: [] }, { oauth: [] }],
    paths,
    components: {
      securitySchemes: {
        apiKey: { type: 'http', scheme: 'bearer' },
        oauth: { type: 'oauth2', flows: { authorizationCode: { authorizationUrl: `${baseUrl}/oauth/authorize`, tokenUrl: `${baseUrl}/oauth/token`, scopes: {} } } },
      },
      schemas: { Error: { type: 'object', properties: { error: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' }, requestId: { type: 'string' } } } } } },
    },
  };
}
