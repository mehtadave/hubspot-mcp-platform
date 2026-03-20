import { defaultConfig, type AppConfig } from './default.js';

export const stagingConfig: AppConfig = {
  ...defaultConfig,
  server: { ...defaultConfig.server, logLevel: 'info' },
  rateLimit: { ...defaultConfig.rateLimit, perSecond: 10 },
};
