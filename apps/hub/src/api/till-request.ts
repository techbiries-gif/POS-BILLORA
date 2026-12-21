declare module 'fastify' {
  interface FastifyRequest {
    till?: { tillId: string; storeId: string; businessId: string };
  }
}

export {};
