import { defaultConfig, type AppConfig } from './default.js';

export const productionConfig: AppConfig = {
  ...defaultConfig,
  server: { ...defaultConfig.server, logLevel: 'warn' },
  security: { ...defaultConfig.security, rbacEnabled: true },
  audit: { ...defaultConfig.audit, hashChain: true },
  hitl: { ...defaultConfig.hitl, enabled: true, timeoutSeconds: 300 },
};
