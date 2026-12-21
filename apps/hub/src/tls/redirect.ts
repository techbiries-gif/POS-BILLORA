import fastify, { type FastifyInstance } from 'fastify';

/** Port-80 server: 301-redirect every request to https://<hostname><url>. */
export const buildRedirectServer = (hostname: string): FastifyInstance => {
  const app = fastify({ logger: false });
  app.setNotFoundHandler((req, reply) =>
    reply
      .code(301)
      .header('location', `https://${hostname}${req.raw.url ?? '/'}`)
      .send(),
  );
  return app;
};
