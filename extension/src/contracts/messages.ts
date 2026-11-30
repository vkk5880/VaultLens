import { z } from 'zod';
import {
  ClipIdSchema,
  ClipIntentSchema,
  ClipKindSchema,
  ClipPayloadSchema,
} from './clip-payload';

export const EXTENSION_MESSAGE_SCHEMA_VERSION = 1 as const;
export const EXTENSION_BUS_CHANNEL_NAME = 'vaultlens-extension-bus' as const;

export const ExtensionThemePreferenceSchema = z.enum(['system', 'light', 'dark']);
export type ExtensionThemePreference = z.infer<typeof ExtensionThemePreferenceSchema>;

export const ExtensionSurfaceIdSchema = z.enum([
  'popup',
  'sidepanel',
  'workspace',
  'background',
]);
export type ExtensionSurfaceId = z.infer<typeof ExtensionSurfaceIdSchema>;

const SchemaVersionField = z.literal(EXTENSION_MESSAGE_SCHEMA_VERSION);
const NonNegativeIntSchema = z.number().int().nonnegative();
const BoundedReasonSchema = z.string().trim().min(1).max(64);
const BoundedRouteSchema = z.string().trim().min(1).max(256);

// 1. Active-tab extraction requests (Background / Surface -> Content Clipper)
export const ExtractActiveSelectionMessageSchema = z.object({
  schemaVersion: SchemaVersionField,
  type: z.literal('EXTRACT_ACTIVE_SELECTION'),
  intent: ClipIntentSchema.optional(),
});

export const ExtractActivePageMessageSchema = z.object({
  schemaVersion: SchemaVersionField,
  type: z.literal('EXTRACT_ACTIVE_PAGE'),
  intent: ClipIntentSchema.optional(),
});

export const ExtractActiveTablesMessageSchema = z.object({
  schemaVersion: SchemaVersionField,
  type: z.literal('EXTRACT_ACTIVE_TABLES'),
  intent: ClipIntentSchema.optional(),
  tableIndex: NonNegativeIntSchema.optional(),
});

export const ExtensionExtractionRequestSchema = z.discriminatedUnion('type', [
  ExtractActiveSelectionMessageSchema,
  ExtractActivePageMessageSchema,
  ExtractActiveTablesMessageSchema,
]);
export type ExtensionExtractionRequest = z.infer<typeof ExtensionExtractionRequestSchema>;

// 2. Background service worker actions (Popup / Side Panel / Studio / Clipper -> Background)
export const ClipActiveTabMessageSchema = z.object({
  schemaVersion: SchemaVersionField,
  type: z.literal('CLIP_ACTIVE_TAB'),
  kind: ClipKindSchema,
  intent: ClipIntentSchema.optional(),
  tabId: NonNegativeIntSchema.optional(),
  tableIndex: NonNegativeIntSchema.optional(),
  openSurface: z.enum(['sidepanel', 'workspace', 'none']).optional(),
});

export const ClipActiveSelectionMessageSchema = z.object({
  schemaVersion: SchemaVersionField,
  type: z.literal('CLIP_ACTIVE_SELECTION'),
  intent: ClipIntentSchema.optional(),
  tabId: NonNegativeIntSchema.optional(),
});

export const ClipActivePageMessageSchema = z.object({
  schemaVersion: SchemaVersionField,
  type: z.literal('CLIP_ACTIVE_PAGE'),
  intent: ClipIntentSchema.optional(),
  tabId: NonNegativeIntSchema.optional(),
});

export const ClipActiveTablesMessageSchema = z.object({
  schemaVersion: SchemaVersionField,
  type: z.literal('CLIP_ACTIVE_TABLES'),
  intent: ClipIntentSchema.optional(),
  tabId: NonNegativeIntSchema.optional(),
  tableIndex: NonNegativeIntSchema.optional(),
});

export const StageClipPayloadMessageSchema = z.object({
  schemaVersion: SchemaVersionField,
  type: z.literal('STAGE_CLIP_PAYLOAD'),
  payload: ClipPayloadSchema,
});

export const ConsumeStagedClipsMessageSchema = z.object({
  schemaVersion: SchemaVersionField,
  type: z.literal('CONSUME_STAGED_CLIPS'),
  clipId: ClipIdSchema.optional(),
});

export const OpenSidePanelMessageSchema = z.object({
  schemaVersion: SchemaVersionField,
  type: z.literal('OPEN_SIDE_PANEL'),
  tabId: NonNegativeIntSchema.optional(),
  windowId: NonNegativeIntSchema.optional(),
});

export const OpenStudioTabMessageSchema = z.object({
  schemaVersion: SchemaVersionField,
  type: z.literal('OPEN_STUDIO_TAB'),
  route: BoundedRouteSchema.optional(),
  clipId: ClipIdSchema.optional(),
});

export const VaultLockNowMessageSchema = z.object({
  schemaVersion: SchemaVersionField,
  type: z.literal('VAULT_LOCK_NOW'),
  reason: BoundedReasonSchema.optional(),
});

export const PingBackgroundMessageSchema = z.object({
  schemaVersion: SchemaVersionField,
  type: z.literal('PING_BACKGROUND'),
});

// 3. Cross-view bus broadcasts (BroadcastChannel + chrome.runtime)
const BusMetadataFields = {
  emittedAtMs: NonNegativeIntSchema.optional(),
  sourceSurface: ExtensionSurfaceIdSchema.optional(),
};

export const VaultStateChangedEventSchema = z.object({
  schemaVersion: SchemaVersionField,
  type: z.literal('VAULT_STATE_CHANGED'),
  locked: z.boolean(),
  lockEpoch: NonNegativeIntSchema,
  ...BusMetadataFields,
});

export const DeviceOnlyChangedEventSchema = z.object({
  schemaVersion: SchemaVersionField,
  type: z.literal('DEVICE_ONLY_CHANGED'),
  deviceOnly: z.boolean(),
  ...BusMetadataFields,
});

export const ThemePreferenceChangedEventSchema = z.object({
  schemaVersion: SchemaVersionField,
  type: z.literal('THEME_PREFERENCE_CHANGED'),
  theme: ExtensionThemePreferenceSchema,
  ...BusMetadataFields,
});

export const ClipStagedEventSchema = z.object({
  schemaVersion: SchemaVersionField,
  type: z.literal('CLIP_STAGED'),
  clipId: ClipIdSchema,
  kind: ClipKindSchema,
  intent: ClipIntentSchema,
  targetSurface: ExtensionSurfaceIdSchema.optional(),
  ...BusMetadataFields,
});

export const ExtensionBusEventSchema = z.discriminatedUnion('type', [
  VaultStateChangedEventSchema,
  DeviceOnlyChangedEventSchema,
  ThemePreferenceChangedEventSchema,
  ClipStagedEventSchema,
]);
export type ExtensionBusEvent = z.infer<typeof ExtensionBusEventSchema>;

export const ExtensionMessageSchema = z.discriminatedUnion('type', [
  ExtractActiveSelectionMessageSchema,
  ExtractActivePageMessageSchema,
  ExtractActiveTablesMessageSchema,
  ClipActiveTabMessageSchema,
  ClipActiveSelectionMessageSchema,
  ClipActivePageMessageSchema,
  ClipActiveTablesMessageSchema,
  StageClipPayloadMessageSchema,
  ConsumeStagedClipsMessageSchema,
  OpenSidePanelMessageSchema,
  OpenStudioTabMessageSchema,
  VaultLockNowMessageSchema,
  PingBackgroundMessageSchema,
  VaultStateChangedEventSchema,
  DeviceOnlyChangedEventSchema,
  ThemePreferenceChangedEventSchema,
  ClipStagedEventSchema,
]);
export type ExtensionMessage = z.infer<typeof ExtensionMessageSchema>;

export type ParseExtensionMessageResult =
  | { readonly ok: true; readonly message: ExtensionMessage }
  | { readonly ok: false; readonly errorCode: 'INVALID_MESSAGE' };

export type ParseExtensionBusEventResult =
  | { readonly ok: true; readonly event: ExtensionBusEvent }
  | { readonly ok: false; readonly errorCode: 'INVALID_MESSAGE' };

export function parseExtensionMessage(input: unknown): ParseExtensionMessageResult {
  const parsed = ExtensionMessageSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      errorCode: 'INVALID_MESSAGE',
    };
  }
  return {
    ok: true,
    message: parsed.data,
  };
}

export function parseExtensionBusEvent(input: unknown): ParseExtensionBusEventResult {
  const parsed = ExtensionBusEventSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      errorCode: 'INVALID_MESSAGE',
    };
  }
  return {
    ok: true,
    event: parsed.data,
  };
}
