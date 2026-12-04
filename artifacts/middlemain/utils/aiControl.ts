/** Pure helpers for the AI Control via MCP section (kept free of React Native imports so tests can load them). */

export const AI_CONTROL_PERMISSIONS = [
  'read_status',
  'open_tabs',
  'trigger_builds',
  'inject_urls',
  'post_council',
] as const;
export type AiControlPermission = (typeof AI_CONTROL_PERMISSIONS)[number];

export const PERMISSION_COPY: Record<AiControlPermission, { title: string; helper: string }> = {
  read_status: {
    title: 'Read connection status and logs',
    helper: 'Lets the AI see whether your connections are working and what it did recently. It never sees your keys or chats.',
  },
  open_tabs: {
    title: 'Open tabs (Connect, Grok Chat, Builds, Logs)',
    helper: 'The AI can ask to open one of these screens. You get a little card and tap Open if you want to go.',
  },
  trigger_builds: {
    title: 'Trigger builds (TestFlight / IPA)',
    helper: 'The AI can ask for a new build. Nothing builds until you tap Approve here.',
  },
  inject_urls: {
    title: 'Inject URLs or repo links you paste',
    helper: 'The AI can hand you a web or repo link. You choose to open it, copy it, or wave it away.',
  },
  post_council: {
    title: 'Post in Council rooms',
    helper: 'The AI can add messages to the one Council room you link to its token.',
  },
};

export const AI_CONTROL_WARNING =
  'The AI will only see what you explicitly allow. It cannot access your phone files, camera, or anything outside Middlemain.';

export interface AiControlLocalSettings {
  enabled: boolean;
  permissions: Record<AiControlPermission, boolean>;
  keepAlive: boolean;
  linkCouncil: boolean;
  label: string;
}

/** Production: everything off. Personal god mode build: all permissions pre-checked and enabled. */
export function defaultAiControlSettings(godMode: boolean): AiControlLocalSettings {
  const permissions = Object.fromEntries(AI_CONTROL_PERMISSIONS.map((p) => [p, godMode])) as Record<AiControlPermission, boolean>;
  return { enabled: godMode, permissions, keepAlive: false, linkCouncil: false, label: 'My AI' };
}

/** Merge saved settings over defaults, ignoring anything malformed. */
export function parseAiControlSettings(raw: string | null, godMode: boolean): AiControlLocalSettings {
  const base = defaultAiControlSettings(godMode);
  if (!raw) return base;
  try {
    const saved = JSON.parse(raw) as Partial<AiControlLocalSettings>;
    const permissions = { ...base.permissions };
    for (const p of AI_CONTROL_PERMISSIONS) {
      if (typeof saved.permissions?.[p] === 'boolean') permissions[p] = saved.permissions[p];
    }
    return {
      enabled: typeof saved.enabled === 'boolean' ? saved.enabled : base.enabled,
      permissions,
      keepAlive: saved.keepAlive === true,
      linkCouncil: saved.linkCouncil === true,
      label: typeof saved.label === 'string' && saved.label.trim() ? saved.label.slice(0, 40) : base.label,
    };
  } catch {
    return base;
  }
}

export function checkedPermissions(settings: AiControlLocalSettings): AiControlPermission[] {
  return AI_CONTROL_PERMISSIONS.filter((p) => settings.permissions[p]);
}

export const TAB_ROUTES: Record<string, { label: string; route: string | null }> = {
  connect: { label: 'Connect', route: '/(tabs)/connections' },
  grok_chat: { label: 'Grok Chat', route: '/(tabs)/terminal' },
  builds: { label: 'Builds', route: '/debug' },
  logs: { label: 'Logs', route: null },
};

export function friendlyTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
