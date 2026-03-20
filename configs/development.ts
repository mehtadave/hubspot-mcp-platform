import { defaultConfig, type AppConfig } from './default.js';

export const developmentConfig: AppConfig = {
  ...defaultConfig,
  server: { ...defaultConfig.server, logLevel: 'debug' },
  rateLimit: { ...defaultConfig.rateLimit, perSecond: 100 },
  hitl: { ...defaultConfig.hitl, timeoutSeconds: 600 },
};
