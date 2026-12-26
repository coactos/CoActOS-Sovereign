/** The addresses an AI tool uses to sign in as an agent. What they do is in agent-connections.ts. */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { IdentityError } from '../identity/member-identity.js';
import { OAuthError, type AgentConnections, type ToolRequest } from './agent-connections.js';
import { renderConnectPage, renderConnectProblem } from './connect-page.js';

const ASKED = ['client_id', 'redirect_uri', 'response_type', 'code_challenge', 'code_challenge_method', 'resource', 'state', 'scope'];

/** For the page's own rules: the one place outside this server its form may lead to. */
function formTarget(redirectUri: string): string {
  const u = new URL(redirectUri);
  return /^https?:$/.test(u.protocol) && !u.hostname.startsWith('[') ? u.origin : u.protocol;
}

export async function registerConnectRoutes(app: FastifyInstance, deps: {
  connections: AgentConnections; orgName: () => Promise<string>;
  limit: (req: { ip: string }) => Promise<void>; typing: (req: { ip: string }) => Promise<void>;
}): Promise<void> {
  const { connections, limit } = deps;

  const resource = async () => connections.resourceMetadata(`${await deps.orgName()} (CoActOS)`);
  app.get('/.well-known/oauth-protected-resource/mcp', resource);
  app.get('/.well-known/oauth-protected-resource', resource);
  app.get('/.well-known/oauth-authorization-server', async () => connections.serverMetadata());

  const html = (reply: FastifyReply, status: number, page: string) => reply.status(status).type('text/html; charset=utf-8').header('cache-control', 'no-store').send(page);
  /** Show the page, or say what is wrong with what the tool asked for. */
  const show = async (reply: FastifyReply, query: Record<string, string>, error?: string) => {
    let request: ToolRequest;
    try { request = connections.request(query); } catch (err) {
      if (!(err instanceof IdentityError)) throw err;
      return html(reply, 400, renderConnectProblem(err.message));
    }
    reply.sendsOnTo = formTarget(request.redirectUri);
    return html(reply, error ? 400 : 200, renderConnectPage({ orgName: await deps.orgName(), request, query, cancel: connections.answer(request, { error: 'access_denied' }), error }));
  };
  const asked = (from: unknown): Record<string, string> => {
    const f = (typeof from === 'object' && from !== null ? from : {}) as Record<string, unknown>;
    return Object.fromEntries(ASKED.filter((k) => typeof f[k] === 'string').map((k) => [k, f[k] as string]));
  };

  app.get('/oauth/authorize', { preHandler: limit }, async (req, reply) => show(reply, asked(req.query)));

  await app.register(async (forms) => {
    forms.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => done(null, Object.fromEntries(new URLSearchParams(String(body)))));
    forms.setErrorHandler((err: Error & { statusCode?: number }, req: FastifyRequest, reply) => {
      reply.header('cache-control', 'no-store');
      if (err instanceof OAuthError) return reply.status(err.status).send({ error: err.code, error_description: err.message });
      const status = err instanceof IdentityError ? err.status : err.statusCode ?? 500;
      if (status >= 500) req.log.error(err);
      return reply.status(status).send({ error: status === 429 ? 'temporarily_unavailable' : status >= 500 ? 'server_error' : 'invalid_request', error_description: status >= 500 ? 'Internal error' : err.message });
    });

    forms.post('/oauth/authorize', { preHandler: async (req, reply) => {
      try { await deps.typing(req); } catch (err) { return html(reply, 429, renderConnectProblem((err as Error).message)); }
    } }, async (req, reply) => {
      const query = asked(req.body);
      try {
        const request = connections.request(query);
        const { to, agentId } = await connections.grant(request, (req.body as { code?: unknown } | null)?.code);
        req.auditNote = { params: { id: agentId, tool: request.client.name }, status: 200 };
        reply.sendsOnTo = formTarget(request.redirectUri);
        return reply.header('cache-control', 'no-store').redirect(to, 303);
      } catch (err) {
        if (!(err instanceof IdentityError)) throw err;
        return show(reply, query, err.message);
      }
    });
    forms.post('/oauth/register', { preHandler: limit }, async (req, reply) => reply.status(201).header('cache-control', 'no-store').send(connections.register(req.body)));
    forms.post('/oauth/token', { preHandler: limit }, async (req, reply) => {
      const answer = await connections.token(asForm(req.body));
      return reply.header('cache-control', 'no-store').send(answer);
    });
  });
}

function asForm(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null) throw new OAuthError('invalid_request', 'Send a form (application/x-www-form-urlencoded).');
  return body as Record<string, unknown>;
}
