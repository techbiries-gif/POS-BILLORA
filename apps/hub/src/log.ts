import pino from 'pino';

export type Logger = ReturnType<typeof pino>;

export const createLogger = (opts?: Parameters<typeof pino>[0]): Logger => {
  return pino(opts);
};
