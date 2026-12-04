import AsyncStorage from '@react-native-async-storage/async-storage';
import { Feather } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, Linking, Platform, Switch, Text, TextInput, TouchableOpacity, View } from 'react-native';
import Constants from 'expo-constants';
import { GOD_MODE } from '@/constants/buildFlavor';
import { useAI } from '@/context/AIContext';
import { useTheme } from '@/context/ThemeContext';
import { serverAuthHeaders } from '@/utils/serverAuth';
import {
  AI_CONTROL_PERMISSIONS,
  AI_CONTROL_WARNING,
  AiControlLocalSettings,
  AiControlPermission,
  PERMISSION_COPY,
  TAB_ROUTES,
  checkedPermissions,
  friendlyTime,
  parseAiControlSettings,
} from '@/utils/aiControl';

const SETTINGS_KEY = '@middlemain/aiControl';
const POLL_MS = 5_000;
const STATUS_PUSH_MS = 30_000;

interface TokenView { id: string; label: string; permissions: string[]; createdAt: string; expiresAt: string | null; revokedAt: string | null; lastUsedAt: string | null; active: boolean; councilRoomId: string | null }
interface CommandView { id: string; type: 'open_tab' | 'inject_url' | 'inject_repo'; tab?: string; url?: string; createdAt: string }
interface BuildView { id: string; target: 'ios' | 'android'; note: string; createdAt: string; status: 'pending' | 'approved' | 'declined' }
interface AuditView { at: string; tool: string; request: string; outcome: 'allowed' | 'denied'; reason?: string }
interface ServerState { serverEnabled: boolean; enabled: boolean; tokens: TokenView[]; pendingCommands: CommandView[]; buildRequests: BuildView[]; audit: AuditView[] }

async function apiBase(): Promise<string> {
  const stored = await AsyncStorage.getItem('@middlemain/apiUrl');
  if (stored) return stored.replace(/\/+$/, '');
  const domain = process.env.EXPO_PUBLIC_DOMAIN;
  return domain ? `https://${domain}/api` : '/api';
}

async function ownerFetch(path: string, init: { method?: string; body?: unknown } = {}) {
  const base = await apiBase();
  const headers = await serverAuthHeaders(base);
  const response = await fetch(`${base}${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((payload as { error?: string }).error ?? `Server returned ${response.status}`);
  return payload;
}

export function AIControlCard() {
  const { theme } = useTheme();
  const { connections } = useAI();
  const [settings, setSettings] = useState<AiControlLocalSettings>(() => parseAiControlSettings(null, GOD_MODE));
  const [loaded, setLoaded] = useState(false);
  const [server, setServer] = useState<ServerState | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [freshToken, setFreshToken] = useState<string | null>(null);
  const [showLog, setShowLog] = useState(false);
  const lastStatusPush = useRef(0);
  const mcpUrl = `${(process.env.EXPO_PUBLIC_DOMAIN ? `https://${process.env.EXPO_PUBLIC_DOMAIN}/api` : '/api')}/mcp`;

  useEffect(() => {
    AsyncStorage.getItem(SETTINGS_KEY)
      .then((raw) => setSettings(parseAiControlSettings(raw, GOD_MODE)))
      .catch(() => {})
      .finally(() => setLoaded(true));
  }, []);

  const save = useCallback((next: AiControlLocalSettings) => {
    setSettings(next);
    AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(next)).catch(() => {});
  }, []);

  const refresh = useCallback(async () => {
    try {
      const state = (await ownerFetch('/ai-control/state')) as ServerState;
      setServer(state);
      setProblem(null);
      if (Date.now() - lastStatusPush.current > STATUS_PUSH_MS) {
        lastStatusPush.current = Date.now();
        ownerFetch('/ai-control/app-status', { method: 'POST', body: {
          appVersion: Constants.expoConfig?.version,
          platform: Platform.OS,
          connections: connections.map((c) => ({ name: c.name, provider: c.provider, status: c.testStatus ?? 'untested', active: c.isActive })),
        } }).catch(() => {});
      }
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Could not reach the Middlemain server.');
    }
  }, [connections]);

  // Tell the server what the switches say whenever they change (not on every keystroke of the name).
  const allowedKey = `${settings.enabled}|${checkedPermissions(settings).join(',')}`;
  useEffect(() => {
    if (!loaded) return;
    const [enabledText, list] = allowedKey.split('|');
    const enabled = enabledText === 'true';
    ownerFetch('/ai-control/settings', { method: 'PUT', body: { enabled, allowedPermissions: list ? list.split(',') : [] } })
      .then((state) => { setServer(state as ServerState); setProblem(null); })
      .catch((error) => { if (enabled) setProblem(error instanceof Error ? error.message : 'Could not reach the Middlemain server.'); });
  }, [loaded, allowedKey]);

  // Poll for AI requests only while AI Control is on and the app is in the foreground.
  useEffect(() => {
    if (!loaded || !settings.enabled) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => { if (!timer) { refresh(); timer = setInterval(refresh, POLL_MS); } };
    const stop = () => { if (timer) { clearInterval(timer); timer = null; } };
    if (AppState.currentState === 'active') start();
    const sub = AppState.addEventListener('change', (next) => (next === 'active' ? start() : stop()));
    return () => { stop(); sub.remove(); };
  }, [loaded, settings.enabled, refresh]);

  const togglePermission = (permission: AiControlPermission) => {
    Haptics.selectionAsync().catch(() => {});
    save({ ...settings, permissions: { ...settings.permissions, [permission]: !settings.permissions[permission] } });
  };

  const generate = async () => {
    const permissions = checkedPermissions(settings);
    if (permissions.length === 0) {
      Alert.alert('Pick something first', 'Check at least one thing the AI may do, then generate a token.');
      return;
    }
    setBusy(true);
    try {
      let councilRoomId: string | undefined;
      if (settings.linkCouncil && settings.permissions.post_council) {
        const live = await AsyncStorage.getItem('@middlemain/liveRoom');
        councilRoomId = live ? (JSON.parse(live) as { roomId?: string }).roomId : undefined;
        if (!councilRoomId) throw new Error('Start a live Council room first, then come back to link it.');
      }
      const result = (await ownerFetch('/ai-control/tokens', { method: 'POST', body: {
        permissions, keepAlive: settings.keepAlive, label: settings.label, councilRoomId,
      } })) as { token: string };
      setFreshToken(result.token);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      refresh();
    } catch (error) {
      Alert.alert('Token not created', error instanceof Error ? error.message : 'Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: string | 'all') => {
    try {
      await ownerFetch(id === 'all' ? '/ai-control/tokens/revoke-all' : `/ai-control/tokens/${id}/revoke`, { method: 'POST', body: {} });
      if (id === 'all') setFreshToken(null);
      refresh();
    } catch (error) {
      Alert.alert('Could not revoke', error instanceof Error ? error.message : 'Please try again.');
    }
  };

  const handleCommand = async (command: CommandView, action: 'open' | 'copy' | 'dismiss') => {
    if (action === 'open') {
      if (command.type === 'open_tab') {
        const target = TAB_ROUTES[command.tab ?? ''];
        if (target?.route) router.push(target.route as never);
        else setShowLog(true);
      } else if (command.url) {
        Linking.openURL(command.url).catch(() => Alert.alert('Could not open link'));
      }
    } else if (action === 'copy' && command.url) {
      await Clipboard.setStringAsync(command.url);
    }
    ownerFetch(`/ai-control/commands/${command.id}`, { method: 'POST', body: { status: action === 'dismiss' ? 'dismissed' : 'shown' } })
      .then(refresh).catch(() => {});
  };

  const decideBuild = (request: BuildView, decision: 'approved' | 'declined') => {
    ownerFetch(`/ai-control/builds/${request.id}/decision`, { method: 'POST', body: { decision } })
      .then(() => {
        if (decision === 'approved') {
          Alert.alert('Approved', 'Your OK is recorded. The AI cannot start the build itself; your builder runs it next.');
        }
        refresh();
      })
      .catch((error) => Alert.alert('Could not save', error instanceof Error ? error.message : 'Please try again.'));
  };

  const text = { color: theme.text, fontFamily: 'Inter_400Regular', fontSize: 13 } as const;
  const muted = { color: theme.textMuted, fontFamily: 'Inter_400Regular', fontSize: 12, lineHeight: 17 } as const;
  const smallButton = (color: string) => ({ borderWidth: 1, borderColor: color, borderRadius: theme.radius, paddingHorizontal: 10, paddingVertical: 6 });
  const activeTokens = server?.tokens.filter((t) => t.active) ?? [];
  const pendingBuilds = server?.buildRequests.filter((b) => b.status === 'pending') ?? [];

  return (
    <View style={{ marginHorizontal: 16, marginBottom: 16, backgroundColor: theme.card + 'E6', borderWidth: 1, borderColor: settings.enabled ? theme.secondary : theme.border, borderRadius: theme.radius, padding: 14 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Feather name="shield" size={18} color={theme.secondary} />
        <Text style={{ color: theme.text, fontFamily: 'Inter_600SemiBold', fontSize: 15, flex: 1 }}>Allow an AI to control parts of this app</Text>
      </View>
      {GOD_MODE ? (
        <Text style={{ ...muted, color: theme.accent, marginTop: 6 }}>Personal god mode build: everything is pre-checked. A token is still required, and you can revoke it anytime.</Text>
      ) : null}
      <Text style={{ ...muted, marginTop: 6 }}>
        You decide exactly what an AI like Grok may do here. Nothing is on until you check it, and you can turn any of it off anytime.
      </Text>

      {AI_CONTROL_PERMISSIONS.map((permission) => {
        const checked = settings.permissions[permission];
        return (
          <TouchableOpacity key={permission} onPress={() => togglePermission(permission)} accessibilityRole="checkbox" accessibilityState={{ checked }}
            style={{ flexDirection: 'row', gap: 10, marginTop: 12, alignItems: 'flex-start' }}>
            <Feather name={checked ? 'check-square' : 'square'} size={20} color={checked ? theme.secondary : theme.textMuted} />
            <View style={{ flex: 1 }}>
              <Text style={{ ...text, fontFamily: 'Inter_600SemiBold' }}>{PERMISSION_COPY[permission].title}</Text>
              <Text style={muted}>{PERMISSION_COPY[permission].helper}</Text>
            </View>
          </TouchableOpacity>
        );
      })}

      <View style={{ marginTop: 14, flexDirection: 'row', gap: 8, borderWidth: 1, borderColor: theme.primary, borderRadius: theme.radius, padding: 10, backgroundColor: theme.primary + '14' }}>
        <Feather name="info" size={16} color={theme.secondary} />
        <Text style={{ ...muted, color: theme.text, flex: 1 }}>{AI_CONTROL_WARNING}</Text>
      </View>

      <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 14 }}>
        <View style={{ flex: 1 }}>
          <Text style={{ ...text, fontFamily: 'Inter_600SemiBold' }}>Enable AI Control</Text>
          <Text style={muted}>Master switch. Off means every AI request is politely refused.</Text>
        </View>
        <Switch value={settings.enabled} onValueChange={(enabled) => save({ ...settings, enabled })} trackColor={{ true: theme.secondary, false: theme.border }} />
      </View>

      <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 12 }}>
        <View style={{ flex: 1 }}>
          <Text style={{ ...text, fontFamily: 'Inter_600SemiBold' }}>Keep token alive</Text>
          <Text style={muted}>Tokens stop working after 24 hours unless you turn this on.</Text>
        </View>
        <Switch value={settings.keepAlive} onValueChange={(keepAlive) => save({ ...settings, keepAlive })} trackColor={{ true: theme.secondary, false: theme.border }} />
      </View>

      {settings.permissions.post_council ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 12 }}>
          <View style={{ flex: 1 }}>
            <Text style={{ ...text, fontFamily: 'Inter_600SemiBold' }}>Link my live Council room</Text>
            <Text style={muted}>The AI can only post in the room that is live when you make the token.</Text>
          </View>
          <Switch value={settings.linkCouncil} onValueChange={(linkCouncil) => save({ ...settings, linkCouncil })} trackColor={{ true: theme.secondary, false: theme.border }} />
        </View>
      ) : null}

      <Text style={{ ...muted, marginTop: 12 }}>Name shown for this AI</Text>
      <TextInput value={settings.label} onChangeText={(label) => save({ ...settings, label })} maxLength={40} placeholder="Leo" placeholderTextColor={theme.textMuted}
        style={{ ...text, borderWidth: 1, borderColor: theme.border, borderRadius: theme.radius, paddingHorizontal: 12, paddingVertical: 8, marginTop: 4, backgroundColor: theme.surface + 'E6' }} />

      <TouchableOpacity onPress={generate} disabled={busy || !settings.enabled}
        style={{ marginTop: 14, backgroundColor: theme.secondary + '22', borderWidth: 1.5, borderColor: theme.secondary, borderRadius: theme.radius, paddingVertical: 12, alignItems: 'center', opacity: settings.enabled ? 1 : 0.45 }}>
        {busy ? <ActivityIndicator color={theme.secondary} /> : <Text style={{ color: theme.secondary, fontFamily: 'Inter_600SemiBold', fontSize: 14 }}>Generate Room Token</Text>}
      </TouchableOpacity>
      {!settings.enabled ? <Text style={{ ...muted, marginTop: 6, textAlign: 'center' }}>Turn on Enable AI Control to make a token.</Text> : null}

      {freshToken ? (
        <View style={{ marginTop: 12, borderWidth: 1, borderColor: theme.secondary, borderRadius: theme.radius, padding: 10 }}>
          <Text style={{ ...text, fontFamily: 'Inter_600SemiBold' }}>Copy this now — it is shown only once</Text>
          <Text style={muted}>Paste it into your AI's connector settings as a Bearer token, with this MCP address:</Text>
          <Text selectable style={{ ...text, marginTop: 6 }}>{mcpUrl}</Text>
          <Text selectable style={{ ...text, marginTop: 6, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', fontSize: 11 }}>{freshToken}</Text>
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
            <TouchableOpacity style={smallButton(theme.secondary)} onPress={() => Clipboard.setStringAsync(freshToken).then(() => Alert.alert('Copied', 'Token copied.'))}>
              <Text style={{ color: theme.secondary, fontSize: 12 }}>Copy token</Text>
            </TouchableOpacity>
            <TouchableOpacity style={smallButton(theme.textMuted)} onPress={() => setFreshToken(null)}>
              <Text style={{ color: theme.textMuted, fontSize: 12 }}>I saved it</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : null}

      {problem && settings.enabled ? <Text style={{ ...muted, color: theme.accent, marginTop: 10 }}>{problem}</Text> : null}
      {server && !server.serverEnabled && settings.enabled ? (
        <Text style={{ ...muted, color: theme.accent, marginTop: 10 }}>The server's AI Control switch is off (AI_CONTROL_ENABLED), so all requests are refused for now.</Text>
      ) : null}

      {server?.pendingCommands.map((command) => (
        <View key={command.id} style={{ marginTop: 10, borderWidth: 1, borderColor: theme.primary, borderRadius: theme.radius, padding: 10 }}>
          <Text style={text}>
            {command.type === 'open_tab' ? `Your AI would like to open ${TAB_ROUTES[command.tab ?? '']?.label ?? command.tab}.` : `Your AI shared a ${command.type === 'inject_repo' ? 'repo' : ''} link:`}
          </Text>
          {command.url ? <Text selectable style={{ ...muted, marginTop: 4 }}>{command.url}</Text> : null}
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
            <TouchableOpacity style={smallButton(theme.secondary)} onPress={() => handleCommand(command, 'open')}><Text style={{ color: theme.secondary, fontSize: 12 }}>Open</Text></TouchableOpacity>
            {command.url ? <TouchableOpacity style={smallButton(theme.secondary)} onPress={() => handleCommand(command, 'copy')}><Text style={{ color: theme.secondary, fontSize: 12 }}>Copy</Text></TouchableOpacity> : null}
            <TouchableOpacity style={smallButton(theme.textMuted)} onPress={() => handleCommand(command, 'dismiss')}><Text style={{ color: theme.textMuted, fontSize: 12 }}>Not now</Text></TouchableOpacity>
          </View>
        </View>
      ))}

      {pendingBuilds.map((request) => (
        <View key={request.id} style={{ marginTop: 10, borderWidth: 1, borderColor: theme.primary, borderRadius: theme.radius, padding: 10 }}>
          <Text style={text}>Your AI is asking for a {request.target === 'ios' ? 'TestFlight / IPA' : 'APK'} build.</Text>
          {request.note ? <Text style={muted}>“{request.note}”</Text> : null}
          <Text style={muted}>Nothing builds unless you approve.</Text>
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
            <TouchableOpacity style={smallButton(theme.secondary)} onPress={() => decideBuild(request, 'approved')}><Text style={{ color: theme.secondary, fontSize: 12 }}>Approve</Text></TouchableOpacity>
            <TouchableOpacity style={smallButton(theme.textMuted)} onPress={() => decideBuild(request, 'declined')}><Text style={{ color: theme.textMuted, fontSize: 12 }}>Decline</Text></TouchableOpacity>
          </View>
        </View>
      ))}

      <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 16 }}>
        <Text style={{ ...text, fontFamily: 'Inter_600SemiBold', flex: 1 }}>Active tokens ({activeTokens.length})</Text>
        {activeTokens.length > 0 ? (
          <TouchableOpacity style={smallButton(theme.primary)} onPress={() => Alert.alert('Revoke all tokens?', 'Every connected AI loses access right away.', [
            { text: 'Cancel', style: 'cancel' }, { text: 'Revoke All', style: 'destructive', onPress: () => revoke('all') },
          ])}>
            <Text style={{ color: theme.primary, fontSize: 12 }}>Revoke All</Text>
          </TouchableOpacity>
        ) : null}
      </View>
      {activeTokens.length === 0 ? <Text style={{ ...muted, marginTop: 4 }}>No AI has a token right now.</Text> : null}
      {activeTokens.map((token) => (
        <View key={token.id} style={{ flexDirection: 'row', alignItems: 'center', marginTop: 8, gap: 8 }}>
          <View style={{ flex: 1 }}>
            <Text style={text}>{token.label}</Text>
            <Text style={muted}>
              {token.permissions.length} permission{token.permissions.length === 1 ? '' : 's'} · {token.expiresAt ? `ends ${friendlyTime(token.expiresAt)}` : 'kept alive'}
              {token.lastUsedAt ? ` · last used ${friendlyTime(token.lastUsedAt)}` : ''}
            </Text>
          </View>
          <TouchableOpacity style={smallButton(theme.primary)} onPress={() => revoke(token.id)}><Text style={{ color: theme.primary, fontSize: 12 }}>Revoke</Text></TouchableOpacity>
        </View>
      ))}

      <TouchableOpacity onPress={() => { setShowLog(!showLog); if (!showLog) refresh(); }} style={{ flexDirection: 'row', alignItems: 'center', marginTop: 16, gap: 6 }}>
        <Feather name={showLog ? 'chevron-down' : 'chevron-right'} size={16} color={theme.textMuted} />
        <Text style={{ ...text, fontFamily: 'Inter_600SemiBold' }}>Activity log</Text>
      </TouchableOpacity>
      {showLog ? (
        <View style={{ marginTop: 6 }}>
          {(server?.audit ?? []).slice(0, 30).map((entry, index) => (
            <Text key={`${entry.at}-${index}`} style={{ ...muted, marginTop: 3 }}>
              {friendlyTime(entry.at)} · {entry.request || entry.tool} · {entry.outcome === 'allowed' ? 'allowed' : `refused${entry.reason ? ` (${entry.reason})` : ''}`}
            </Text>
          ))}
          {(server?.audit ?? []).length === 0 ? <Text style={muted}>Nothing yet. Every AI request will show up here.</Text> : null}
          <Text style={{ ...muted, marginTop: 6, fontSize: 11 }}>On the free server, tokens and this log reset when the server restarts.</Text>
        </View>
      ) : null}
    </View>
  );
}
