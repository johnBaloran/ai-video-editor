import { z } from 'zod';

export const PROXY_HEIGHTS = [540, 720, 1080] as const;

/** Proxy height in pixels; width follows the source aspect ratio. */
export const ProxyHeightSchema = z.union([z.literal(540), z.literal(720), z.literal(1080)]);

const settingsShape = { proxyHeight: ProxyHeightSchema };

export const AppSettingsSchema = z.object(settingsShape).readonly();
export type AppSettings = z.infer<typeof AppSettingsSchema>;

export const AppSettingsUpdateSchema = z.object(settingsShape).partial().strict().readonly();
export type AppSettingsUpdate = z.infer<typeof AppSettingsUpdateSchema>;

export const DEFAULT_APP_SETTINGS: AppSettings = { proxyHeight: 720 };
