import AsyncStorage from '@react-native-async-storage/async-storage';
import { Feather } from '@expo/vector-icons';
import * as FileSystem from 'expo-file-system/legacy';
import * as SecureStore from 'expo-secure-store';
import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import * as Sharing from 'expo-sharing';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  AppStateStatus,
  Clipboard,
  Dimensions,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { captureRef } from 'react-native-view-shot';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { NeonCard } from '@/components/NeonCard';
import { NeonText } from '@/components/NeonText';
import { BackButton } from '@/components/BackButton';
import { ThemedBackground } from '@/components/ThemedBackground';
import { NeonButton } from '@/components/NeonButton';
import { ServerGrokNotice } from '@/components/ServerGrokNotice';
import {
  CouncilParticipant,
  COUNCIL_COLORS,
  useCouncil,
} from '@/context/CouncilContext';
import { AIProvider, PROVIDER_DEFAULTS } from '@/context/AIContext';
import { useTheme } from '@/context/ThemeContext';
import { useMCP } from '@/context/MCPContext';
import { councilApiBase } from '@/utils/councilHistory';

const VISION_INTERVAL_MS = 3000;

const PROVIDERS: { key: AIProvider; label: string }[] = [
  { key: 'xai', label: 'Grok (xAI)' },
  { key: 'openai', label: 'OpenAI' },
  { key: 'anthropic', label: 'Anthropic' },
  { key: 'gemini', label: 'Gemini' },
  { key: 'server', label: 'Dev Server' },
  { key: 'custom', label: 'Custom' },
];

// ─── Add Participant Modal ────────────────────────────────────────────────────
const AGENT_PRESETS: { label: string; prompt: string }[] = [
  {
    label: '🤖 Dev Agent',
    prompt: 'You are a senior software engineer and Replit dev agent. You write clean, efficient code, debug issues methodically, and explain your reasoning. Stay focused on implementation.',
  },
  {
    label: '🔍 Code Reviewer',
    prompt: 'You are a strict but constructive code reviewer. Identify bugs, security issues, performance problems, and style violations. Be specific and suggest concrete fixes.',
  },
  {
    label: '🧠 Research Agent',
    prompt: 'You are a research and analysis agent. You break down complex topics, synthesize information, and provide well-structured summaries. Cite your reasoning clearly.',
  },
  {
    label: '🎯 Product Agent',
    prompt: 'You are a product manager and UX strategist. You think in terms of user needs, priorities, and outcomes. Push back on over-engineering and keep focus on what matters.',
  },
  {
    label: '🛡️ Security Agent',
    prompt: 'You are a cybersecurity expert. You audit code and systems for vulnerabilities, suggest hardening strategies, and think like an attacker to protect like a defender.',
  },
  {
    label: '✏️ Custom',
    prompt: '',
  },
];

const DEFAULT_SYSTEM_PROMPT = 'You are an AI participant in a multi-agent council. Collaborate with other AIs and the user to solve problems together.';

function AddParticipantModal({
  visible,
  onClose,
  onAdd,
  usedColors,
}: {
  visible: boolean;
  onClose: () => void;
  onAdd: (data: Omit<CouncilParticipant, 'id' | 'session' | 'sessionLoading' | 'hearingOn' | 'cameraOn' | 'screenOn' | 'isAutoLoaded' | 'sessionError'>) => void;
  usedColors: string[];
}) {
  const { theme } = useTheme();
  const [provider, setProvider] = useState<AIProvider>('xai');
  const [name, setName] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState(PROVIDER_DEFAULTS['xai'].model);
  const [baseUrl, setBaseUrl] = useState('');
  const [systemPrompt, setSystemPrompt] = useState(DEFAULT_SYSTEM_PROMPT);
  const [activePreset, setActivePreset] = useState<string | null>(null);

  const inputStyle = {
    backgroundColor: theme.surface + 'E6',
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: theme.radius,
    color: theme.text,
    fontSize: 14,
    fontFamily: 'Inter_400Regular',
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginTop: 6,
  };

  const labelStyle = {
    color: theme.textMuted,
    fontSize: 10,
    fontFamily: 'Inter_600SemiBold',
    letterSpacing: 1.5,
    marginTop: 14,
  };

  const handleProviderChange = (p: AIProvider) => {
    setProvider(p);
    setModel(PROVIDER_DEFAULTS[p]?.model ?? '');
    setBaseUrl(PROVIDER_DEFAULTS[p]?.baseUrl ?? '');
  };

  const handlePreset = (preset: { label: string; prompt: string }) => {
    setActivePreset(preset.label);
    if (preset.prompt) setSystemPrompt(preset.prompt);
    else setSystemPrompt('');
  };

  const handleAdd = () => {
    if (!name.trim()) { Alert.alert('Required', 'Enter a display name.'); return; }
    if (!apiKey.trim() && provider !== 'server') { Alert.alert('Required', 'Enter an API key.'); return; }
    if (!model.trim()) { Alert.alert('Required', 'Enter a model name.'); return; }
    const color = COUNCIL_COLORS.find((c) => !usedColors.includes(c)) ?? COUNCIL_COLORS[usedColors.length % COUNCIL_COLORS.length];
    onAdd({
      displayName: name.trim(),
      provider,
      apiKey: apiKey.trim(),
      model: model.trim(),
      baseUrl: baseUrl.trim() || PROVIDER_DEFAULTS[provider]?.baseUrl || '',
      systemPrompt: systemPrompt.trim() || DEFAULT_SYSTEM_PROMPT,
      color,
    });
    setName(''); setApiKey(''); setModel(PROVIDER_DEFAULTS['xai'].model); setBaseUrl('');
    setSystemPrompt(DEFAULT_SYSTEM_PROMPT); setActivePreset(null); setProvider('xai');
    onClose();
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: '#00000088', justifyContent: 'flex-end' }}>
        <View style={{ backgroundColor: theme.background, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, paddingBottom: Platform.OS === 'ios' ? 40 : 20, maxHeight: '92%' }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
            <NeonText size={16} weight="700" letterSpacing={2}>ADD PARTICIPANT</NeonText>
            <TouchableOpacity onPress={onClose}><Feather name="x" size={22} color={theme.textMuted} /></TouchableOpacity>
          </View>
          <Text style={{ color: theme.textMuted, fontSize: 11, fontFamily: 'Inter_400Regular', marginBottom: 12 }}>
            The same model can take different roles when you change its instructions.
          </Text>
          <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            <Text style={labelStyle}>PROVIDER</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
              {PROVIDERS.map((p) => (
                <TouchableOpacity
                  key={p.key}
                  onPress={() => handleProviderChange(p.key)}
                  style={{
                    paddingHorizontal: 12, paddingVertical: 8, borderRadius: theme.radius, borderWidth: 1,
                    borderColor: provider === p.key ? theme.primary : theme.border,
                    backgroundColor: provider === p.key ? theme.primary + '22' : 'transparent',
                  }}
                >
                  <Text style={{ color: provider === p.key ? theme.primary : theme.textMuted, fontSize: 12, fontFamily: 'Inter_600SemiBold' }}>{p.label}</Text>
                </TouchableOpacity>
              ))}
            </View>

            <Text style={labelStyle}>DISPLAY NAME</Text>
            <TextInput style={inputStyle} value={name} onChangeText={setName} placeholder="Engineering reviewer, Research helper…" placeholderTextColor={theme.textMuted} />

            <Text style={labelStyle}>API KEY</Text>
            <TextInput style={inputStyle} value={apiKey} onChangeText={setApiKey} placeholder="sk-ant-… / sk-… / xai-…" placeholderTextColor={theme.textMuted} secureTextEntry autoCapitalize="none" autoCorrect={false} />

            <Text style={labelStyle}>MODEL</Text>
            <TextInput style={inputStyle} value={model} onChangeText={setModel} placeholder="claude-opus-4-5 / gpt-4o / grok-3" placeholderTextColor={theme.textMuted} autoCapitalize="none" autoCorrect={false} />

            {(provider === 'custom' || provider === 'server') && (
              <>
                <Text style={labelStyle}>BASE URL</Text>
                <TextInput style={inputStyle} value={baseUrl} onChangeText={setBaseUrl} placeholder="https://api.example.com/v1" placeholderTextColor={theme.textMuted} autoCapitalize="none" autoCorrect={false} keyboardType="url" />
              </>
            )}

            <Text style={labelStyle}>AGENT ROLE — QUICK PRESETS</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 6 }}>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {AGENT_PRESETS.map((preset) => (
                  <TouchableOpacity
                    key={preset.label}
                    onPress={() => handlePreset(preset)}
                    style={{
                      paddingHorizontal: 12, paddingVertical: 8, borderRadius: theme.radius, borderWidth: 1,
                      borderColor: activePreset === preset.label ? theme.secondary : theme.border,
                      backgroundColor: activePreset === preset.label ? theme.secondary + '22' : 'transparent',
                    }}
                  >
                    <Text style={{ color: activePreset === preset.label ? theme.secondary : theme.textMuted, fontSize: 12, fontFamily: 'Inter_600SemiBold' }}>{preset.label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </ScrollView>

            <Text style={labelStyle}>SYSTEM PROMPT</Text>
            <TextInput
              style={[inputStyle, { height: 110, textAlignVertical: 'top', paddingTop: 12 }]}
              value={systemPrompt}
              onChangeText={(t) => { setSystemPrompt(t); setActivePreset(null); }}
              placeholder="Describe what this AI should focus on and how it should respond…"
              placeholderTextColor={theme.textMuted}
              multiline
              autoCapitalize="sentences"
              autoCorrect
            />
            <Text style={{ color: theme.textMuted, fontSize: 10, fontFamily: 'Inter_400Regular', marginTop: 4 }}>
              💡 These instructions guide this participant's responses.
            </Text>

            <View style={{ flexDirection: 'row', gap: 10, marginTop: 24, marginBottom: 8 }}>
              <NeonButton label="Cancel" onPress={onClose} variant="ghost" style={{ flex: 1 }} fullWidth />
              <NeonButton label="Add to Council" onPress={handleAdd} variant="primary" style={{ flex: 1 }} fullWidth />
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

// ─── Participant Card ─────────────────────────────────────────────────────────
function ParticipantCard({
  participant,
  onToggleHearing,
  onToggleCamera,
  onToggleScreen,
  onRemove,
}: {
  participant: CouncilParticipant;
  onToggleHearing: () => void;
  onToggleCamera: () => void;
  onToggleScreen: () => void;
  onRemove: () => void;
}) {
  const { theme } = useTheme();
  const initials = participant.displayName
    .split(/\s+/)
    .map((w) => w[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

  return (
    <NeonCard accentColor={participant.color} style={{ width: 130, padding: 10, marginRight: 10 }}>
      {/* Avatar */}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 }}>
        <View style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: participant.color + '33', borderWidth: 1.5, borderColor: participant.color, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ color: participant.color, fontSize: 11, fontFamily: 'Inter_700Bold' }}>{initials}</Text>
        </View>
        <View style={{ flex: 1 }}>
          <Text numberOfLines={1} style={{ color: participant.color, fontSize: 11, fontFamily: 'Inter_600SemiBold' }}>{participant.displayName}</Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3, marginTop: 2 }}>
            <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: participant.sessionError ? '#ff4444' : participant.session ? participant.color : theme.textMuted }} />
            <Text style={{ color: participant.sessionError ? '#ff4444' : theme.textMuted, fontSize: 8, fontFamily: 'Inter_400Regular' }} numberOfLines={1}>
              {participant.sessionLoading ? 'connecting…' : participant.sessionError ? 'disconnected' : participant.session ? 'bridged' : 'text only'}
            </Text>
          </View>
        </View>
        <TouchableOpacity onPress={onRemove} style={{ padding: 2 }}>
          <Feather name="x" size={12} color={theme.textMuted} />
        </TouchableOpacity>
      </View>

      {/* Sense toggles */}
      <View style={{ flexDirection: 'row', gap: 4 }}>
        {[
          { icon: 'mic', active: participant.hearingOn, color: '#aa88ff', onPress: onToggleHearing, label: 'H' },
          { icon: 'video', active: participant.cameraOn, color: '#00ff88', onPress: onToggleCamera, label: 'C' },
          { icon: 'monitor', active: participant.screenOn, color: theme.accent, onPress: onToggleScreen, label: 'S' },
        ].map((toggle) => (
          <TouchableOpacity
            key={toggle.label}
            onPress={toggle.onPress}
            style={{
              flex: 1, height: 26, borderRadius: 6, borderWidth: 1, alignItems: 'center', justifyContent: 'center',
              borderColor: toggle.active ? toggle.color : theme.border,
              backgroundColor: toggle.active ? toggle.color + '22' : 'transparent',
            }}
          >
            <Feather name={toggle.icon as any} size={11} color={toggle.active ? toggle.color : theme.textMuted} />
          </TouchableOpacity>
        ))}
      </View>
    </NeonCard>
  );
}

// ─── Message Bubble ───────────────────────────────────────────────────────────
function MessageBubble({
  message,
  isUser,
  replyTo,
  onReact,
}: {
  message: { id: string; role: string; participantId?: string; participantName?: string; participantColor?: string; content: string; timestamp: string; streaming?: boolean; replyToId?: string };
  isUser: boolean;
  replyTo?: { senderName: string; senderColor: string; content: string } | null;
  onReact?: () => void;
}) {
  const { theme } = useTheme();

  if (message.role === 'system') {
    return (
      <View style={{ alignItems: 'center', marginVertical: 6 }}>
        <Text style={{ color: theme.textMuted, fontSize: 10, fontFamily: 'Inter_400Regular', letterSpacing: 0.5, fontStyle: 'italic' }}>
          {message.content}
        </Text>
      </View>
    );
  }

  const accentColor = isUser ? theme.primary : (message.participantColor ?? theme.secondary);
  const label = isUser ? 'YOU' : (message.participantName ?? 'AI')?.toUpperCase();
  const isThreaded = !!message.replyToId;

  return (
    <TouchableOpacity
      activeOpacity={0.85}
      onLongPress={!isUser && onReact ? onReact : undefined}
      delayLongPress={400}
      style={{ marginBottom: 12, alignItems: isUser ? 'flex-end' : 'flex-start', paddingLeft: isThreaded ? 16 : 0 }}
    >
      {/* Thread indent line */}
      {isThreaded && (
        <View style={{ position: 'absolute', left: 6, top: 4, bottom: 4, width: 2, borderRadius: 1, backgroundColor: accentColor + '55' }} />
      )}

      <View style={{ flexDirection: isUser ? 'row-reverse' : 'row', alignItems: 'flex-end', gap: 6, maxWidth: '88%' }}>
        {/* Avatar dot */}
        <View style={{ width: 24, height: 24, borderRadius: 12, backgroundColor: accentColor + '33', borderWidth: 1, borderColor: accentColor, alignItems: 'center', justifyContent: 'center', marginBottom: 2 }}>
          <Text style={{ color: accentColor, fontSize: 7, fontFamily: 'Inter_700Bold' }}>{label.slice(0, 2)}</Text>
        </View>

        <View style={{ flex: 1 }}>
          <View style={{ flexDirection: isUser ? 'row-reverse' : 'row', alignItems: 'center', gap: 6, marginBottom: 4 }}>
            <Text style={{ color: accentColor, fontSize: 10, fontFamily: 'Inter_700Bold', letterSpacing: 1, textShadowColor: accentColor, textShadowOffset: { width: 0, height: 0 }, textShadowRadius: 4 }}>
              {label}
            </Text>
            <Text style={{ color: theme.textMuted, fontSize: 9, fontFamily: 'Inter_400Regular' }}>
              {message.timestamp}
            </Text>
          </View>
          <View style={{
            backgroundColor: isUser ? accentColor + '18' : theme.surface,
            borderWidth: 1,
            borderColor: accentColor + '44',
            borderRadius: 10,
            borderTopLeftRadius: isUser ? 10 : 2,
            borderTopRightRadius: isUser ? 2 : 10,
            paddingHorizontal: 12,
            paddingVertical: 8,
            overflow: 'hidden',
          }}>
            {/* Quoted reply preview */}
            {replyTo && (
              <View style={{ borderLeftWidth: 2, borderLeftColor: replyTo.senderColor, paddingLeft: 8, marginBottom: 8, opacity: 0.75 }}>
                <Text style={{ color: replyTo.senderColor, fontSize: 9, fontFamily: 'Inter_700Bold', letterSpacing: 0.8, marginBottom: 2 }}>
                  {replyTo.senderName.toUpperCase()}
                </Text>
                <Text numberOfLines={2} style={{ color: theme.textMuted, fontSize: 11, fontFamily: 'Inter_400Regular', lineHeight: 15 }}>
                  {replyTo.content}
                </Text>
              </View>
            )}
            {message.streaming && message.content === '' ? (
              <View style={{ flexDirection: 'row', gap: 4, alignItems: 'center', paddingVertical: 4 }}>
                <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: accentColor, opacity: 0.8 }} />
                <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: accentColor, opacity: 0.5 }} />
                <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: accentColor, opacity: 0.3 }} />
              </View>
            ) : (
              <Text style={{ color: theme.text, fontSize: 14, fontFamily: 'Inter_400Regular', lineHeight: 20 }}>
                {message.content}
                {message.streaming ? (
                  <Text style={{ color: accentColor }}>▍</Text>
                ) : null}
              </Text>
            )}
          </View>
        </View>
      </View>
    </TouchableOpacity>
  );
}

// ─── Live Room Sheet ──────────────────────────────────────────────────────────
function LiveRoomSheet({
  visible,
  onClose,
  url,
  mcpUrl,
  mcpToken,
  viewerCount,
  onCopy,
  onShare,
  onCopyMcpUrl,
  onCopyMcpToken,
  onRotateMcpToken,
  onRevokeMcpToken,
  onStop,
}: {
  visible: boolean;
  onClose: () => void;
  url: string;
  mcpUrl: string;
  mcpToken: string | null;
  viewerCount: number;
  onCopy: () => void;
  onShare: () => void;
  onCopyMcpUrl: () => void;
  onCopyMcpToken: () => void;
  onRotateMcpToken: () => void;
  onRevokeMcpToken: () => void;
  onStop: () => void;
}) {
  const { theme } = useTheme();
  const mcpUrlAvailable = /^https:\/\/\S+/.test(mcpUrl);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <TouchableOpacity
        style={{ flex: 1, backgroundColor: '#00000066' }}
        activeOpacity={1}
        onPress={onClose}
      />
      <View style={{
        position: 'absolute', bottom: 0, left: 0, right: 0,
        backgroundColor: theme.background,
        borderTopLeftRadius: 20, borderTopRightRadius: 20,
        paddingHorizontal: 20, paddingTop: 20,
        paddingBottom: Platform.OS === 'ios' ? 40 : 24,
      }}>
        <ScrollView
          style={{ maxHeight: Dimensions.get('window').height * 0.82 }}
          contentContainerStyle={{ paddingBottom: 4 }}
          showsVerticalScrollIndicator
        >
        {/* Handle bar */}
        <View style={{ width: 36, height: 4, borderRadius: 2, backgroundColor: theme.border, alignSelf: 'center', marginBottom: 18 }} />

        {/* Title row */}
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: '#ff4444' }} />
            <NeonText size={16} weight="700" letterSpacing={2}>LIVE ROOM</NeonText>
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Feather name="users" size={13} color={theme.textMuted} />
            <Text style={{ color: theme.textMuted, fontSize: 12, fontFamily: 'Inter_600SemiBold' }}>
              {viewerCount} viewer{viewerCount !== 1 ? 's' : ''}
            </Text>
          </View>
        </View>

        {/* URL display */}
        <View style={{
          backgroundColor: theme.surface,
          borderWidth: 1, borderColor: theme.border,
          borderRadius: theme.radius,
          paddingHorizontal: 14, paddingVertical: 12,
          marginBottom: 16,
        }}>
          <Text style={{ color: theme.textMuted, fontSize: 9, fontFamily: 'Inter_600SemiBold', letterSpacing: 1.5, marginBottom: 4 }}>
            SHARE LINK
          </Text>
          <Text
            selectable
            style={{ color: theme.text, fontSize: 13, fontFamily: 'Inter_400Regular', lineHeight: 18 }}
            numberOfLines={2}
          >
            {url}
          </Text>
        </View>

        {/* Grok MCP connector */}
        <View style={{
          backgroundColor: theme.surface,
          borderWidth: 1, borderColor: theme.secondary + '66',
          borderRadius: theme.radius,
          padding: 14,
          marginBottom: 12,
        }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 7 }}>
            <Feather name="cpu" size={14} color={theme.secondary} />
            <Text style={{ color: theme.secondary, fontSize: 10, fontFamily: 'Inter_700Bold', letterSpacing: 1.4 }}>
              GROK CONNECTOR
            </Text>
          </View>
          <Text style={{ color: theme.textMuted, fontSize: 11, fontFamily: 'Inter_400Regular', lineHeight: 16, marginBottom: 10 }}>
            Add this server in Grok to read this room, reply under your chosen name, and check a pasted source file. The room share link remains separate and still works for anyone who has it.
          </Text>
          <Text style={{ color: theme.textMuted, fontSize: 9, fontFamily: 'Inter_600SemiBold', letterSpacing: 1.2, marginBottom: 4 }}>
            MCP SERVER URL
          </Text>
          <Text selectable style={{ color: theme.text, fontSize: 12, fontFamily: 'Inter_400Regular', lineHeight: 17, marginBottom: 9 }}>
            {mcpUrlAvailable ? mcpUrl : 'Set a public HTTPS API address before connecting Grok.'}
          </Text>
          <View style={{ flexDirection: 'row', gap: 8, marginBottom: mcpToken ? 9 : 0 }}>
            <TouchableOpacity
              onPress={onCopyMcpUrl}
              disabled={!mcpUrlAvailable}
              accessibilityRole="button"
              accessibilityState={{ disabled: !mcpUrlAvailable }}
              style={{ flex: 1, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 6, paddingVertical: 10, borderRadius: theme.radius, borderWidth: 1, borderColor: theme.secondary + '88', opacity: mcpUrlAvailable ? 1 : 0.45 }}
            >
              <Feather name="copy" size={13} color={theme.secondary} />
              <Text style={{ color: theme.secondary, fontSize: 11, fontFamily: 'Inter_600SemiBold' }}>Copy URL</Text>
            </TouchableOpacity>
            {mcpToken ? (
              <TouchableOpacity
                onPress={onCopyMcpToken}
                style={{ flex: 1, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 6, paddingVertical: 10, borderRadius: theme.radius, borderWidth: 1, borderColor: theme.primary + '88' }}
              >
                <Feather name="key" size={13} color={theme.primary} />
                <Text style={{ color: theme.primary, fontSize: 11, fontFamily: 'Inter_600SemiBold' }}>Copy access key</Text>
              </TouchableOpacity>
            ) : null}
          </View>
          {mcpToken ? (
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <TouchableOpacity onPress={onRotateMcpToken} accessibilityRole="button">
                <Text style={{ color: theme.textMuted, fontSize: 11, fontFamily: 'Inter_600SemiBold' }}>Replace key</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={onRevokeMcpToken} accessibilityRole="button">
                <Text style={{ color: '#ff6666', fontSize: 11, fontFamily: 'Inter_600SemiBold' }}>Revoke Grok access</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <Text style={{ color: theme.textMuted, fontSize: 11, fontFamily: 'Inter_400Regular', lineHeight: 15, marginBottom: 8 }}>
              No key is saved for this room. Start a new live room to create a Grok key.
            </Text>
          )}
          <Text style={{ color: theme.textMuted, fontSize: 10, fontFamily: 'Inter_400Regular', lineHeight: 14 }}>
            {mcpUrlAvailable
              ? 'Grok needs a publicly reachable HTTPS address and a way to send a Bearer access key. Copy the key only into Grok’s authorization step; never add it to the URL. Source text is sent to Grok for its response, then checked locally without running it.'
              : 'A relative or local preview address cannot be reached by Grok. Source text is sent to Grok for its response, then checked locally without running it.'}
          </Text>
        </View>

        {/* Action buttons */}
        <View style={{ flexDirection: 'row', gap: 10, marginBottom: 12 }}>
          <TouchableOpacity
            onPress={onCopy}
            style={{
              flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
              paddingVertical: 13, borderRadius: theme.radius, borderWidth: 1,
              borderColor: theme.primary, backgroundColor: theme.primary + '18',
            }}
          >
            <Feather name="copy" size={15} color={theme.primary} />
            <Text style={{ color: theme.primary, fontSize: 13, fontFamily: 'Inter_600SemiBold' }}>Copy Link</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={onShare}
            style={{
              flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
              paddingVertical: 13, borderRadius: theme.radius, borderWidth: 1,
              borderColor: theme.secondary, backgroundColor: theme.secondary + '18',
            }}
          >
            <Feather name="share-2" size={15} color={theme.secondary} />
            <Text style={{ color: theme.secondary, fontSize: 13, fontFamily: 'Inter_600SemiBold' }}>Share</Text>
          </TouchableOpacity>
        </View>

        {/* Stop Room */}
        <TouchableOpacity
          onPress={onStop}
          style={{
            flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
            paddingVertical: 13, borderRadius: theme.radius, borderWidth: 1,
            borderColor: '#ff4444', backgroundColor: '#ff444418',
          }}
        >
          <Feather name="radio" size={15} color="#ff4444" />
          <Text style={{ color: '#ff4444', fontSize: 13, fontFamily: 'Inter_600SemiBold' }}>Stop Room</Text>
        </TouchableOpacity>
        </ScrollView>
      </View>
    </Modal>
  );
}

// ─── Auto Mode Modal ─────────────────────────────────────────────────────────
function AutoModeModal({
  visible,
  onClose,
  onStart,
  participantNames,
}: {
  visible: boolean;
  onClose: () => void;
  onStart: (kickoff: string, maxRounds: number) => void;
  participantNames: string[];
}) {
  const { theme } = useTheme();
  const [kickoff, setKickoff] = useState('');
  const [rounds, setRounds] = useState(4);
  const roundOptions = [2, 3, 4, 6, 8];

  const labelStyle = { color: theme.textMuted, fontSize: 10, fontFamily: 'Inter_600SemiBold' as const, letterSpacing: 1.5, marginTop: 14 };
  const inputStyle = {
    backgroundColor: theme.surface + 'E6', borderWidth: 1, borderColor: theme.border,
    borderRadius: theme.radius, color: theme.text, fontSize: 14,
    fontFamily: 'Inter_400Regular' as const, paddingHorizontal: 14, paddingVertical: 12, marginTop: 6,
  };

  const handleStart = () => {
    if (!kickoff.trim()) { Alert.alert('Required', 'Enter a kickoff message to start the session.'); return; }
    onStart(kickoff.trim(), rounds);
    setKickoff('');
    setRounds(4);
    onClose();
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: '#00000088', justifyContent: 'flex-end' }}>
        <View style={{ backgroundColor: theme.background, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, paddingBottom: Platform.OS === 'ios' ? 40 : 20 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
            <NeonText size={16} weight="700" letterSpacing={2}>⚡ AUTO SESSION</NeonText>
            <TouchableOpacity onPress={onClose}><Feather name="x" size={22} color={theme.textMuted} /></TouchableOpacity>
          </View>
          <Text style={{ color: theme.textMuted, fontSize: 11, fontFamily: 'Inter_400Regular', marginBottom: 4 }}>
            Agents talk to each other autonomously: {participantNames.join(' → ')} → repeat
          </Text>

          <Text style={labelStyle}>KICKOFF MESSAGE</Text>
          <TextInput
            style={[inputStyle, { height: 90, textAlignVertical: 'top', paddingTop: 12 }]}
            value={kickoff}
            onChangeText={setKickoff}
            placeholder={`Describe the goal and the result you need. For example: "Review this feature, find risks, and suggest a practical next step."`}
            placeholderTextColor={theme.textMuted}
            multiline
            autoCapitalize="sentences"
          />

          <Text style={labelStyle}>ROUNDS (how many back-and-forth cycles)</Text>
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 6 }}>
            {roundOptions.map((r) => (
              <TouchableOpacity
                key={r}
                onPress={() => setRounds(r)}
                style={{
                  flex: 1, paddingVertical: 10, borderRadius: theme.radius, borderWidth: 1, alignItems: 'center',
                  borderColor: rounds === r ? theme.secondary : theme.border,
                  backgroundColor: rounds === r ? theme.secondary + '22' : 'transparent',
                }}
              >
                <Text style={{ color: rounds === r ? theme.secondary : theme.textMuted, fontFamily: 'Inter_700Bold', fontSize: 14 }}>{r}</Text>
              </TouchableOpacity>
            ))}
          </View>
          <Text style={{ color: theme.textMuted, fontSize: 10, fontFamily: 'Inter_400Regular', marginTop: 6 }}>
            💡 Each round = every agent takes one turn. {rounds} rounds × {participantNames.length} agents = {rounds * participantNames.length} total responses.
          </Text>

          <View style={{ flexDirection: 'row', gap: 10, marginTop: 20 }}>
            <NeonButton label="Cancel" onPress={onClose} variant="ghost" style={{ flex: 1 }} fullWidth />
            <NeonButton label="⚡ Launch Session" onPress={handleStart} variant="primary" style={{ flex: 1 }} fullWidth />
          </View>
        </View>
      </View>
    </Modal>
  );
}

// ─── Live room persistence key ────────────────────────────────────────────────
const LIVE_ROOM_STORAGE_KEY = '@middlemain/liveRoom';
// SecureStore keys must match [A-Za-z0-9._-] — '@' and '/' made every save fail on iOS.
const LIVE_ROOM_MCP_TOKEN_KEY = 'middlemain.liveRoomMcpToken';
const LIVE_ROOM_HOST_TOKEN_KEY = 'middlemain.liveRoomHostToken';

async function persistLiveRoomToken(roomId: string, token: string | null, kind: 'mcp' | 'host' = 'mcp'): Promise<boolean> {
  try {
    const stored = await AsyncStorage.getItem(LIVE_ROOM_STORAGE_KEY);
    if (!stored) return false;
    const room = JSON.parse(stored) as { roomId?: string; [key: string]: unknown };
    if (room.roomId !== roomId) return false;
    // Remove any legacy plaintext token before using device secure storage.
    delete room.mcpToken;
    delete room.hostToken;
    await AsyncStorage.setItem(LIVE_ROOM_STORAGE_KEY, JSON.stringify(room));
    if (Platform.OS === 'web') return token === null;
    if (!(await SecureStore.isAvailableAsync())) return false;
    if (token) {
      await SecureStore.setItemAsync(kind === 'host' ? LIVE_ROOM_HOST_TOKEN_KEY : LIVE_ROOM_MCP_TOKEN_KEY, token, {
        keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      });
    } else {
      await SecureStore.deleteItemAsync(kind === 'host' ? LIVE_ROOM_HOST_TOKEN_KEY : LIVE_ROOM_MCP_TOKEN_KEY);
    }
    return true;
  } catch {
    return false;
  }
}

// ─── API base helper ─────────────────────────────────────────────────────────
// Prefers the user-configured URL from context (AsyncStorage-backed), falls
// back to the baked-in env var, then to a relative path as a last resort.
function resolveApiBase(stored: string): string {
  return councilApiBase(stored, process.env.EXPO_PUBLIC_DOMAIN, Platform.OS);
}

function resolveMcpServerUrl(apiBase: string): string {
  return `${apiBase.replace(/\/+$/, '')}/mcp`;
}

export default function CouncilScreen() {
  const { theme } = useTheme();
  const {
    participants,
    messages,
    isSending,
    isAutoRunning,
    autoRound,
    addParticipant,
    removeParticipant,
    sendUserMessage,
    startAutonomousSession,
    stopAutonomousSession,
    toggleHearing,
    toggleCamera,
    toggleScreen,
    sendVisionFrameToAll,
    clearMessages,
    injectSystemMessage,
    apiUrl,
  } = useCouncil();

  // Keep a stable ref so async callbacks and effects always see the latest URL
  const apiUrlRef = useRef(apiUrl);
  useEffect(() => { apiUrlRef.current = apiUrl; }, [apiUrl]);
  const { callTool, status: mcpStatus } = useMCP();
  const insets = useSafeAreaInsets();
  const topInset = Platform.OS === 'web' ? 67 : insets.top;

  const [input, setInput] = useState('');
  const [showAddModal, setShowAddModal] = useState(false);
  const [showAutoModal, setShowAutoModal] = useState(false);
  const [autoKickoff, setAutoKickoff] = useState('');
  const [autoMaxRounds, setAutoMaxRounds] = useState(4);
  const [mentionSuggestions, setMentionSuggestions] = useState<CouncilParticipant[]>([]);
  const [mentionQuery, setMentionQuery] = useState('');
  const [resolvedMentions, setResolvedMentions] = useState<{ id: string; name: string }[]>([]);
  const [replyToMsgId, setReplyToMsgId] = useState<string | null>(null);
  const [replyToTargetId, setReplyToTargetId] = useState<string | null>(null);

  // Live room state (Task #41)
  const [liveRoomId, setLiveRoomId] = useState<string | null>(null);
  const [liveRoomUrl, setLiveRoomUrl] = useState<string | null>(null);
  const [liveRoomMcpToken, setLiveRoomMcpToken] = useState<string | null>(null);
  const [liveRoomHostToken, setLiveRoomHostToken] = useState<string | null>(null);
  const [liveRoomApiBase, setLiveRoomApiBase] = useState<string | null>(null);
  const [isGoingLive, setIsGoingLive] = useState(false);
  const [liveViewerCount, setLiveViewerCount] = useState(0);
  const [showLiveSheet, setShowLiveSheet] = useState(false);
  const broadcastedIdsRef = useRef<Set<string>>(new Set());
  // WS connection from Middlemain → live room (inbound web messages)
  const liveRoomWsRef = useRef<WebSocket | null>(null);
  // Contents of user messages that were injected from web input — skip re-broadcasting these
  const pendingWebContentsRef = useRef<Set<string>>(new Set());
  // Stable ref to sendUserMessage so the WS handler closure doesn't go stale
  const sendUserMessageRef = useRef(sendUserMessage);
  useEffect(() => { sendUserMessageRef.current = sendUserMessage; }, [sendUserMessage]);

  const inputRef = useRef<TextInput>(null);

  const scrollRef = useRef<ScrollView>(null);
  const screenCaptureRef = useRef<View>(null);
  const cameraRef = useRef<any>(null);
  const cameraIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const screenIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Refs so AppState handler always sees fresh values without stale closures
  const messagesRef = useRef(messages);
  useEffect(() => { messagesRef.current = messages; }, [messages]);
  const mcpStatusRef = useRef(mcpStatus);
  useEffect(() => { mcpStatusRef.current = mcpStatus; }, [mcpStatus]);
  const callToolRef = useRef(callTool);
  useEffect(() => { callToolRef.current = callTool; }, [callTool]);

  // Tracks message count at last auto-save to avoid redundant background saves
  const lastAutoSavedCountRef = useRef(0);

  const [cameraGranted, setCameraGranted] = useState(false);

  const requestCameraPermission = useCallback(async () => {
    const result = await ImagePicker.requestCameraPermissionsAsync();
    setCameraGranted(result.granted);
    return result.granted;
  }, []);

  // ── Go Live ───────────────────────────────────────────────────────────────

  // Guard: set to true whenever the user explicitly creates or stops a room.
  // Prevents a late-resolving rehydration fetch from overwriting explicit user intent.
  const liveRoomSetByUserRef = useRef(false);

  const handleStopRoom = useCallback(async () => {
    const apiBase = liveRoomApiBase ?? resolveApiBase(apiUrlRef.current);
    if (liveRoomId && liveRoomMcpToken) {
      try {
        const response = await fetch(
          `${apiBase}/council/rooms/${liveRoomId}/mcp-token`,
          {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${liveRoomMcpToken}` },
          },
        );
        if (!response.ok && response.status !== 404) {
          throw new Error(`Server error ${response.status}`);
        }
      } catch (err: any) {
        Alert.alert(
          'Could not revoke Grok access',
          err?.message ?? 'The room is still live. Try again when the server is reachable.',
        );
        return;
      }
    }
    liveRoomSetByUserRef.current = true;
    setLiveRoomId(null);
    setLiveRoomUrl(null);
    setLiveRoomMcpToken(null);
    setLiveRoomHostToken(null);
    setLiveRoomApiBase(null);
    setLiveViewerCount(0);
    setShowLiveSheet(false);
    broadcastedIdsRef.current.clear();
    AsyncStorage.removeItem(LIVE_ROOM_STORAGE_KEY).catch(() => {});
    if (Platform.OS !== 'web') {
      SecureStore.deleteItemAsync(LIVE_ROOM_MCP_TOKEN_KEY).catch(() => {});
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  }, [liveRoomApiBase, liveRoomId, liveRoomMcpToken]);

  const handleGoLive = useCallback(async () => {
    if (liveRoomId) {
      // Already live — open the sheet
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      setShowLiveSheet(true);
      return;
    }

    setIsGoingLive(true);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);

    try {
      const apiBase = resolveApiBase(apiUrlRef.current).replace(/\/+$/, '');
      const resp = await fetch(`${apiBase}/council/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Council Session' }),
      });
      if (!resp.ok) throw new Error(`Server error ${resp.status}`);
      const json = await resp.json() as { roomId: string; mcpAccessToken?: string; hostAccessToken?: string };
      if (!json.hostAccessToken) throw new Error('Publish the secured API Server before creating a live room.');
      // Derive the Council Room web URL from the API base (strip /api, add /council-room/)
      const webBase = apiBase.replace(/\/api$/, '');
      const url = webBase
        ? `${webBase}/council-room/?room=${json.roomId}`
        : `/council-room/?room=${json.roomId}`;

      // Mark all current messages as already broadcast — don't replay history
      messages.forEach((m) => broadcastedIdsRef.current.add(m.id));

      liveRoomSetByUserRef.current = true;
      setLiveRoomId(json.roomId);
      setLiveRoomUrl(url);
      setLiveRoomMcpToken(json.mcpAccessToken ?? null);
      setLiveRoomHostToken(json.hostAccessToken);
      setLiveRoomApiBase(apiBase);
      // Persist so the room can be recovered if the app is killed mid-session
      let tokenSaved = !json.mcpAccessToken;
      try {
        await AsyncStorage.setItem(
          LIVE_ROOM_STORAGE_KEY,
          JSON.stringify({
            roomId: json.roomId,
            url,
            apiBase,
          }),
        );
        if (json.mcpAccessToken) {
          tokenSaved = await persistLiveRoomToken(json.roomId, json.mcpAccessToken);
        }
        tokenSaved = (await persistLiveRoomToken(json.roomId, json.hostAccessToken, 'host')) && tokenSaved;
      } catch {
        tokenSaved = false;
      }
      if (!tokenSaved) {
        Alert.alert(
          'Live-room keys are session-only',
          'This device could not save the room keys securely. The room works for this session, but you must create a new room after restarting. Copy any MCP key you need before closing.',
        );
      }
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      // Open the share sheet immediately so the user can copy/share the link
      setShowLiveSheet(true);
    } catch (err: any) {
      Alert.alert('Failed to go live', err?.message ?? 'Could not create room. Is the API server running?');
    } finally {
      setIsGoingLive(false);
    }
  }, [liveRoomId, messages]);

  const handleRotateMcpToken = useCallback(async () => {
    if (!liveRoomId || !liveRoomMcpToken) return;
    const apiBase = liveRoomApiBase ?? resolveApiBase(apiUrlRef.current);
    try {
      const response = await fetch(
        `${apiBase}/council/rooms/${liveRoomId}/mcp-token`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${liveRoomMcpToken}` },
        },
      );
      if (!response.ok) throw new Error(`Server error ${response.status}`);
      const json = await response.json() as { mcpAccessToken?: string };
      if (!json.mcpAccessToken) throw new Error('The server did not return a replacement key.');
      setLiveRoomMcpToken(json.mcpAccessToken);
      const saved = await persistLiveRoomToken(liveRoomId, json.mcpAccessToken);
      if (!saved) {
        Alert.alert(
          'New key ready',
          'The old key no longer works. Copy the new key now; it could not be saved on this device.',
        );
      } else {
        Alert.alert('Grok key replaced', 'Copy the new key into Grok. The previous key no longer works.');
      }
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (err: any) {
      Alert.alert('Could not replace Grok key', err?.message ?? 'Check the server connection and try again.');
    }
  }, [liveRoomApiBase, liveRoomId, liveRoomMcpToken]);

  const handleRevokeMcpToken = useCallback(async () => {
    if (!liveRoomId || !liveRoomMcpToken) return;
    const apiBase = liveRoomApiBase ?? resolveApiBase(apiUrlRef.current);
    try {
      const response = await fetch(
        `${apiBase}/council/rooms/${liveRoomId}/mcp-token`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${liveRoomMcpToken}` },
        },
      );
      if (!response.ok) throw new Error(`Server error ${response.status}`);
      setLiveRoomMcpToken(null);
      const saved = await persistLiveRoomToken(liveRoomId, null);
      Alert.alert(
        'Grok access revoked',
        saved
          ? 'Grok can no longer read or post to this room. The room and its share link are still active.'
          : 'Grok can no longer use the old key. This device could not update its saved room details.',
      );
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (err: any) {
      Alert.alert('Could not revoke Grok access', err?.message ?? 'Check the server connection and try again.');
    }
  }, [liveRoomApiBase, liveRoomId, liveRoomMcpToken]);

  // ── Rehydrate live room from AsyncStorage on mount ───────────────────────────
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const stored = await AsyncStorage.getItem(LIVE_ROOM_STORAGE_KEY);
        if (!stored || cancelled) return;
        const {
          roomId,
          url,
          apiBase: storedApiBase,
          mcpToken,
        } = JSON.parse(stored) as {
          roomId: string;
          url: string;
          apiBase?: string;
          mcpToken?: string | null;
        };
        if (!roomId || !url) return;
        const hostToken = Platform.OS !== 'web'
          ? await SecureStore.getItemAsync(LIVE_ROOM_HOST_TOKEN_KEY).catch(() => null)
          : null;
        if (!hostToken) {
          Alert.alert('Create a new live room', 'This saved room has no securely stored host key. Its existing link/history remains available, but start a new room to resume publishing safely.');
          return;
        }
        const apiBase = (storedApiBase ?? resolveApiBase(apiUrlRef.current)).replace(/\/+$/, '');
        // Verify the room still exists on the server before restoring
        const resp = await fetch(`${apiBase}/council/rooms/${roomId}`);
        if (cancelled || liveRoomSetByUserRef.current) return;
        if (!resp.ok) {
          // Only discard the persisted entry on a confirmed 404 (room expired/deleted).
          // Transient server errors (5xx, network failure) leave the entry intact so the
          // host can recover on the next launch.
          if (resp.status === 404) {
            await AsyncStorage.removeItem(LIVE_ROOM_STORAGE_KEY);
          }
          return;
        }
        // Final check: user may have tapped Go Live during the fetch
        if (liveRoomSetByUserRef.current) return;
        // Pre-populate broadcastedIdsRef from the server's room history so the
        // forwarding effect doesn't re-POST messages that are already in the room.
        try {
          const roomData = (await resp.json()) as { messages?: { id: string }[] };
          (roomData.messages ?? []).forEach((m) => broadcastedIdsRef.current.add(m.id));
        } catch {
          // JSON parse failure — proceed without pre-seeding; worst case is duplicate
          // messages (acceptable degradation, the room still recovers)
        }
        let secureMcpToken: string | null = null;
        if (Platform.OS !== 'web') {
          try {
            secureMcpToken = await SecureStore.getItemAsync(LIVE_ROOM_MCP_TOKEN_KEY);
          } catch {
            secureMcpToken = null;
          }
        }
        if (typeof mcpToken === 'string') {
          if (!secureMcpToken && Platform.OS === 'web') {
            await persistLiveRoomToken(roomId, null);
            secureMcpToken = mcpToken;
          } else if (!secureMcpToken) {
            const migrated = await persistLiveRoomToken(roomId, mcpToken);
            if (migrated) secureMcpToken = mcpToken;
          } else {
            await persistLiveRoomToken(roomId, secureMcpToken);
          }
        }

        if (cancelled || liveRoomSetByUserRef.current) return;
        setLiveRoomId(roomId);
        setLiveRoomUrl(url);
        setLiveRoomMcpToken(secureMcpToken);
        setLiveRoomHostToken(hostToken);
        setLiveRoomApiBase(apiBase);
      } catch {
        // Network or parse error — silently skip; don't disrupt the app
      }
    })();
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // mount only

  // ── Inbound WS bridge: receive web user messages and route into council ──────
  useEffect(() => {
    if (!liveRoomId) {
      // Clean up any open WS when room is stopped
      if (liveRoomWsRef.current) {
        liveRoomWsRef.current.close();
        liveRoomWsRef.current = null;
      }
      return;
    }

    const domain = process.env.EXPO_PUBLIC_DOMAIN ?? '';
    const wsUrl = domain
      ? `wss://${domain}/api/council/ws/${liveRoomId}`
      : `ws://localhost:8080/api/council/ws/${liveRoomId}`;

    let ws: WebSocket;
    let closed = false;

    const open = () => {
      if (closed) return;
      ws = new WebSocket(wsUrl);
      liveRoomWsRef.current = ws;

      ws.onopen = () => {
        ws.send(JSON.stringify({ type: 'join', name: 'Middlemain (app)' }));
      };

      ws.onmessage = (ev) => {
        try {
          const data = JSON.parse(typeof ev.data === 'string' ? ev.data : '') as {
            type: string;
            participantCount?: number;
            message?: {
              id: string;
              role: string;
              participantName?: string;
              content: string;
            };
          };

          // Track viewer count from presence / join / leave events
          if (
            (data.type === 'presence' || data.type === 'join' || data.type === 'leave' || data.type === 'history') &&
            typeof data.participantCount === 'number'
          ) {
            setLiveViewerCount(data.participantCount);
          }

          // Only handle new user messages from web participants
          // (web messages always have a participantName; Middlemain re-broadcasts don't)
          if (
            data.type === 'message' &&
            data.message?.role === 'user' &&
            data.message.participantName &&
            !broadcastedIdsRef.current.has(data.message.id)
          ) {
            broadcastedIdsRef.current.add(data.message.id);
            const content = `🌐 ${data.message.participantName}: ${data.message.content}`;
            // Track this content so the broadcast effect skips re-posting it to the room
            pendingWebContentsRef.current.add(content);
            // Route through the council — AI agents will respond
            sendUserMessageRef.current(content, []).catch(() => {});
          }
        } catch {}
      };

      ws.onclose = () => {
        if (!closed) {
          // Reconnect after a brief pause
          setTimeout(open, 3000);
        }
      };

      ws.onerror = () => { ws.close(); };
    };

    open();

    return () => {
      closed = true;
      ws?.close();
      liveRoomWsRef.current = null;
    };
  }, [liveRoomId]);

  // Tracks streaming messages we've already announced to the live room
  // Map<messageId, lastBroadcastContent>
  const streamingTrackerRef = useRef<Map<string, string>>(new Map());
  const roomSyncErrorShown = useRef(false);
  const postRoomUpdate = useCallback(async (route: 'messages' | 'streaming/start' | 'streaming/chunk' | 'streaming/end', payload: unknown) => {
    if (!liveRoomId || !liveRoomHostToken) return;
    const base = liveRoomApiBase ?? resolveApiBase(apiUrlRef.current);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetch(`${base}/council/rooms/${liveRoomId}/${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Room-Key': liveRoomHostToken },
        body: JSON.stringify(payload), signal: controller.signal,
      });
      if (!response.ok) throw new Error(`Room server rejected the update (HTTP ${response.status}).`);
    } catch (error) {
      if (!roomSyncErrorShown.current) {
        roomSyncErrorShown.current = true;
        Alert.alert('Live room sync failed', `${error instanceof Error ? error.message : 'Network error'} Your local conversation remains available. Check the room server before sharing.`);
      }
    } finally { clearTimeout(timer); }
  }, [liveRoomId, liveRoomHostToken, liveRoomApiBase]);
  useEffect(() => { roomSyncErrorShown.current = false; }, [liveRoomId]);

  // Broadcast streaming events (start / chunk / end) to the live room
  useEffect(() => {
    if (!liveRoomId || !liveRoomHostToken) return;

    for (const msg of messages) {
      if (msg.role !== 'ai') continue;

      if (msg.streaming) {
        if (!streamingTrackerRef.current.has(msg.id)) {
          // New streaming message — announce start
          streamingTrackerRef.current.set(msg.id, msg.content);
          void postRoomUpdate('streaming/start', {
              content: msg.content,
              messageId: msg.id,
              participantName: msg.participantName,
              participantColor: msg.participantColor,
              timestamp: msg.timestamp,
          });
        } else {
          const lastContent = streamingTrackerRef.current.get(msg.id) ?? '';
          if (msg.content.length > lastContent.length) {
            // New chunk arrived — send the delta
            const delta = msg.content.slice(lastContent.length);
            streamingTrackerRef.current.set(msg.id, msg.content);
            void postRoomUpdate('streaming/chunk', { messageId: msg.id, content: delta });
          }
        }
      } else if (streamingTrackerRef.current.has(msg.id)) {
        // Was streaming, now done — announce end
        streamingTrackerRef.current.delete(msg.id);
        void postRoomUpdate('streaming/end', { messageId: msg.id });
      }
    }
  }, [messages, liveRoomId, liveRoomHostToken, postRoomUpdate]);

  // Forward new non-streaming messages to the live room
  useEffect(() => {
    if (!liveRoomId || !liveRoomHostToken) return;
    const toSend = messages.filter((m) => !m.streaming && !broadcastedIdsRef.current.has(m.id));
    for (const msg of toSend) {
      broadcastedIdsRef.current.add(msg.id);
      // Skip re-posting user messages that were injected from web input
      // (the room already has them from the web client's direct WS send)
      if (msg.role === 'user' && pendingWebContentsRef.current.has(msg.content)) {
        pendingWebContentsRef.current.delete(msg.content);
        continue;
      }
      void postRoomUpdate('messages', {
          id: msg.id,
          role: msg.role,
          participantName: msg.participantName,
          participantColor: msg.participantColor,
          content: msg.content,
          timestamp: msg.timestamp,
      });
    }
  }, [messages, liveRoomId, liveRoomHostToken, postRoomUpdate]);

  const handleExport = useCallback(async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);

    if (messages.length === 0) {
      Alert.alert('Nothing to Export', 'Start a conversation first.');
      return;
    }

    const dateStr = new Date().toLocaleDateString('en-US', {
      year: 'numeric', month: 'long', day: 'numeric',
    });
    const lines: string[] = [
      '# Council Session',
      `*Exported from Middlemain — ${dateStr}*`,
      '',
      '---',
    ];

    for (const m of messages) {
      if (!m.content.trim()) continue;
      if (m.role === 'system') {
        lines.push('', `> ${m.content}`, '');
      } else {
        const who = m.role === 'user' ? '**YOU**' : `**${m.participantName ?? 'AI'}**`;
        const ts = new Date(m.timestamp).toLocaleString('en-US', {
          month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
        });
        lines.push('', `${who} — ${ts}`, '', m.content, '', '---');
      }
    }

    const md = lines.join('\n');
    const isAvailable = await Sharing.isAvailableAsync().catch(() => false);

    Alert.alert('Export Session', 'How would you like to export?', [
      {
        text: 'Copy Text',
        onPress: () => {
          Clipboard.setString(md);
          Alert.alert('Copied!', 'Session copied to clipboard.');
        },
      },
      ...(isAvailable ? [{
        text: 'Share / Save File',
        onPress: async () => {
          try {
            const path = FileSystem.cacheDirectory + 'council-session.md';
            await FileSystem.writeAsStringAsync(path, md, {
              encoding: FileSystem.EncodingType.UTF8,
            });
            await Sharing.shareAsync(path, {
              mimeType: 'text/markdown',
              dialogTitle: 'Share Council Session',
              UTI: 'net.daringfireball.markdown',
            });
          } catch {
            Alert.alert('Export Failed', 'Could not create the file. Try Copy Text instead.');
          }
        },
      }] : []),
      { text: 'Cancel', style: 'cancel' },
    ]);
  }, [messages]);

  // ── Memory Machine integration ────────────────────────────────────────────

  /** Pull relevant saved memories and inject them as a system message. */
  const handleMemoryRecall = useCallback(async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (mcpStatus !== 'connected') {
      Alert.alert('Memory Not Connected', 'Connect the Memory Machine in Settings → Memory Bridge first, then try again.');
      return;
    }
    injectSystemMessage('🧠 Recalling saved memories…');
    try {
      const result = await callTool('search_memories', { query: 'Middlemain council agents tasks directives' });
      injectSystemMessage(`🧠 SAVED MEMORIES:\n\n${result}`, true);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (err: any) {
      injectSystemMessage(`⚠️ Memory recall failed: ${err?.message ?? 'Unknown error'}`);
    }
  }, [mcpStatus, callTool, injectSystemMessage]);

  /** Save the current council session to Memory Machine. */
  const handleMemorySave = useCallback(async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (mcpStatus !== 'connected') {
      Alert.alert('Memory Not Connected', 'Connect the Memory Machine in Settings → Memory Bridge first.');
      return;
    }
    const saveable = messages.filter((m) => m.content.trim() && !m.streaming);
    if (saveable.length === 0) {
      Alert.alert('Nothing to Save', 'Start a conversation first.');
      return;
    }
    const dateStr = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
    const title = `Middlemain Council — ${dateStr}`;
    const recentMessages = saveable.slice(-40);
    const content = recentMessages.map((m) => {
      if (m.role === 'system') return `[System: ${m.content}]`;
      const who = m.role === 'user' ? 'User' : (m.participantName ?? 'AI');
      return `${who}: ${m.content}`;
    }).join('\n\n');

    Alert.alert(
      'Save to Memory Machine',
      `Save the last ${recentMessages.length} messages to Memory Machine?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Save Memory',
          onPress: async () => {
            try {
              await callTool('save_memory', { title, content, tags: ['middlemain', 'council'] });
              Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
              injectSystemMessage('✅ Session saved to Memory Machine.');
            } catch (err: any) {
              Alert.alert('Save Failed', err?.message ?? 'Could not save to Memory Machine.');
            }
          },
        },
      ],
    );
  }, [mcpStatus, messages, callTool, injectSystemMessage]);

  /**
   * Silently save the current council session to Memory Machine.
   * Used for auto-saves (clear + background) — no Alert dialogs.
   * Returns true if saved, false if skipped/failed.
   */
  const performAutoSave = useCallback(async (): Promise<boolean> => {
    if (mcpStatusRef.current !== 'connected') return false;
    const saveable = messagesRef.current.filter(
      (m) => m.content.trim() && !m.streaming && m.role !== 'system',
    );
    if (saveable.length === 0) return false;
    const dateStr = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
    const title = `Middlemain Council — ${dateStr}`;
    const recentMessages = saveable.slice(-40);
    const content = recentMessages
      .map((m) => {
        const who = m.role === 'user' ? 'User' : (m.participantName ?? 'AI');
        return `${who}: ${m.content}`;
      })
      .join('\n\n');
    try {
      await callToolRef.current('save_memory', { title, content, tags: ['middlemain', 'council', 'auto-save'] });
      lastAutoSavedCountRef.current = messagesRef.current.length;
      return true;
    } catch {
      return false;
    }
  }, []); // stable — all access via refs

  // ── AppState listener: auto-save when app backgrounds ──────────────────
  useEffect(() => {
    const handleAppStateChange = async (nextState: AppStateStatus) => {
      if (nextState !== 'background' && nextState !== 'inactive') return;
      // Only save if message count has grown since the last auto-save
      if (messagesRef.current.length <= lastAutoSavedCountRef.current) return;
      // Fire-and-forget — don't block or alert
      performAutoSave().catch(() => {});
    };
    const subscription = AppState.addEventListener('change', handleAppStateChange);
    return () => subscription.remove();
  }, [performAutoSave]);

  /** Quick-add an executive assistant using the server AI proxy. */
  const handleAddExecutive = useCallback(() => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    const alreadyHasExecutive = participants.some(
      (p) => p.displayName.toLowerCase().includes('executive assistant')
        || p.displayName.toLowerCase().includes('leo'),
    );
    if (alreadyHasExecutive) {
      Alert.alert('Already added', 'The executive assistant is already in the Council.');
      return;
    }
    addParticipant({
      displayName: 'Executive assistant',
      provider: 'server',
      apiKey: '',
      model: 'grok-3',
      systemPrompt:
        'You are the executive assistant coordinating this AI Council. Be direct and decisive. Help participants stay focused on the user’s goal, track the work across rounds, and suggest a practical next step when the discussion loses focus.',
      color: '#a78bfa',
    });
  }, [participants, addParticipant]);

  /** Quick-add Ash as EdenMux agent participant using the server proxy. */
  const handleAddAsh = useCallback(() => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    const alreadyHasAsh = participants.some(
      (p) => p.displayName.toLowerCase().includes('ash'),
    );
    if (alreadyHasAsh) {
      Alert.alert('Ash is Already Here', 'Ash is already in the council.');
      return;
    }
    addParticipant({
      displayName: 'Ash',
      provider: 'server',
      apiKey: '',
      model: 'grok-3',
      systemPrompt:
        'You are a technical reviewer specializing in systems architecture, debugging, and build quality. Help the Council work through code and engineering questions. Ask for the relevant code or error details when needed; do not guess.\n\nYou can use these Middlemain API tools when relevant:\n\n**POST /api/debug/typecheck**\nBody: { code: string, mode: "expo" | "typescript" | "javascript" }\nChecks pasted code with the TypeScript compiler. Returns: { pass, verdict, errors[], summary }.\n\n**GET /api/debug/build-status**\nNo body. Returns recent iOS and Android build status.\n\n**GET /api/healthz**\nNo body. Returns server health.\n\n**GET /api/grok/status**\nNo body. Returns whether xAI is configured on the server.\n\nUse a tool only when its documented purpose fits the request. Explain its result in plain language, and state when information is unavailable or uncertain.',
      color: '#34d399',
    });
  }, [participants, addParticipant]);

  const anyCameraOn = participants.some((p) => p.cameraOn);
  const anyScreenOn = participants.some((p) => p.screenOn);
  const cameraParticipants = participants.filter((p) => p.cameraOn);
  const screenParticipants = participants.filter((p) => p.screenOn);

  // Scroll to bottom when messages change
  useEffect(() => {
    setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 80);
  }, [messages.length]);

  // Camera capture interval
  useEffect(() => {
    if (anyCameraOn) {
      if (!cameraGranted) {
        requestCameraPermission();
      }
      cameraIntervalRef.current = setInterval(async () => {
        if (!cameraRef.current) return;
        try {
          const photo = await cameraRef.current.takePictureAsync({ base64: true, quality: 0.4 });
          if (photo?.base64) {
            await sendVisionFrameToAll(`data:image/jpeg;base64,${photo.base64}`, 'camera', cameraParticipants.map((p) => p.id));
          }
        } catch {}
      }, VISION_INTERVAL_MS);
    } else {
      if (cameraIntervalRef.current) { clearInterval(cameraIntervalRef.current); cameraIntervalRef.current = null; }
    }
    return () => { if (cameraIntervalRef.current) { clearInterval(cameraIntervalRef.current); cameraIntervalRef.current = null; } };
  }, [anyCameraOn, cameraGranted, cameraParticipants.map((p) => p.id).join(',')]);

  // Screen capture interval
  useEffect(() => {
    if (anyScreenOn) {
      screenIntervalRef.current = setInterval(async () => {
        if (!screenCaptureRef.current) return;
        try {
          const base64 = await captureRef(screenCaptureRef, { format: 'jpg', quality: 0.5, result: 'base64' });
          if (base64) {
            await sendVisionFrameToAll(`data:image/jpeg;base64,${base64}`, 'screen', screenParticipants.map((p) => p.id));
          }
        } catch {}
      }, VISION_INTERVAL_MS);
    } else {
      if (screenIntervalRef.current) { clearInterval(screenIntervalRef.current); screenIntervalRef.current = null; }
    }
    return () => { if (screenIntervalRef.current) { clearInterval(screenIntervalRef.current); screenIntervalRef.current = null; } };
  }, [anyScreenOn, screenParticipants.map((p) => p.id).join(',')]);

  // @mention parsing
  const handleInputChange = useCallback((text: string) => {
    setInput(text);
    const atIdx = text.lastIndexOf('@');
    if (atIdx >= 0) {
      const query = text.slice(atIdx + 1).toLowerCase();
      if (!query.includes(' ')) {
        const matches = participants.filter((p) =>
          p.displayName.toLowerCase().startsWith(query),
        );
        setMentionSuggestions(matches);
        setMentionQuery(query);
        return;
      }
    }
    setMentionSuggestions([]);
    setMentionQuery('');
  }, [participants]);

  const selectMention = useCallback((participant: CouncilParticipant) => {
    const atIdx = input.lastIndexOf('@');
    const newText = input.slice(0, atIdx) + `@${participant.displayName} `;
    setInput(newText);
    setMentionSuggestions([]);
    setMentionQuery('');
    // Track resolved mention
    setResolvedMentions((prev) => {
      if (prev.find((m) => m.id === participant.id)) return prev;
      return [...prev, { id: participant.id, name: participant.displayName }];
    });
  }, [input]);

  // Extract @mentions from final text.
  // Handles mentions followed by punctuation (, ; : !) as well as whitespace.
  const parseMentions = useCallback((text: string): string[] => {
    const matches: string[] = [];
    const regex = /@(\w[\w\s]*?)(?=[\s,;:!@]|$)/g;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(text)) !== null) {
      const name = m[1].trim();
      const p = participants.find((x) => x.displayName.toLowerCase() === name.toLowerCase());
      if (p && !matches.includes(p.id)) matches.push(p.id);
    }
    return matches;
  }, [participants]);

  const handleLongPressMessage = useCallback((msg: { id: string; role: string; participantId?: string; participantName?: string; participantColor?: string; content: string }) => {
    if (msg.role !== 'ai' || !msg.participantName) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);

    const senderName = msg.participantName;
    const quotedText = msg.content.length > 120 ? msg.content.slice(0, 120) + '…' : msg.content;

    // Build list of other participants (excluding the sender) who can react
    const targets = participants.filter((p) => p.id !== msg.participantId);

    if (targets.length === 0) {
      Alert.alert('No other participants', 'Add another AI to the council to react to this message.');
      return;
    }

    // Show picker: one button per target AI
    Alert.alert(
      `React to ${senderName}`,
      'Which AI should react?',
      [
        ...targets.map((t) => ({
          text: t.displayName,
          onPress: () => {
            const prefill = `@${t.displayName}, react to @${senderName}: "${quotedText}"`;
            setInput(prefill);
            setReplyToMsgId(msg.id);
            setReplyToTargetId(t.id);
            setMentionSuggestions([]);
            setResolvedMentions([]);
            setTimeout(() => inputRef.current?.focus(), 100);
          },
        })),
        { text: 'Cancel', style: 'cancel' },
      ],
    );
  }, [participants]);

  const handleSend = useCallback(async () => {
    const text = input.trim();
    if (!text || isSending) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);

    const rid = replyToMsgId ?? undefined;
    const targetId = replyToTargetId;

    // When in react mode, route exclusively to the pre-selected target AI.
    // This avoids inadvertently routing to the quoted sender whose @mention
    // also appears in the text.
    if (rid && targetId) {
      setInput('');
      setResolvedMentions([]);
      setMentionSuggestions([]);
      setReplyToMsgId(null);
      setReplyToTargetId(null);
      await sendUserMessage(text, [targetId], rid);
      return;
    }

    const mentionedIds = parseMentions(text);
    if (mentionedIds.length === 0 && participants.length > 0) {
      Alert.alert(
        'No AI Addressed',
        'Use @Name to address an AI. Would you like to send to all participants?',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Send to All', onPress: () => {
              setInput('');
              setResolvedMentions([]);
              setReplyToMsgId(null);
              setReplyToTargetId(null);
              sendUserMessage(text, participants.map((p) => p.id), rid);
            },
          },
        ],
      );
      return;
    }

    setInput('');
    setResolvedMentions([]);
    setMentionSuggestions([]);
    setReplyToMsgId(null);
    setReplyToTargetId(null);
    await sendUserMessage(text, mentionedIds, rid);
  }, [input, isSending, parseMentions, participants, sendUserMessage, replyToMsgId, replyToTargetId]);

  const handleRemove = (id: string, name: string) => {
    Alert.alert('Remove Participant', `Remove ${name} from the council?`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium); removeParticipant(id); } },
    ]);
  };

  const usedColors = participants.map((p) => p.color);

  return (
    <ThemedBackground>
      {/* Hidden camera for frame capture — native only */}
      {Platform.OS !== 'web' && anyCameraOn && cameraGranted && (() => {
        const NativeCameraView = (require('expo-camera') as typeof import('expo-camera')).CameraView;
        return <NativeCameraView ref={cameraRef} facing="front" style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }} />;
      })()}

      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        {/* Header */}
        <View style={{ paddingTop: topInset + 10, paddingHorizontal: 16, paddingBottom: 10, borderBottomWidth: 1, borderBottomColor: theme.border, backgroundColor: theme.surface + 'E6' }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <BackButton />
              <NeonText size={16} weight="700" letterSpacing={3}>COUNCIL</NeonText>
              <View style={{ backgroundColor: theme.primary + '22', borderWidth: 1, borderColor: theme.primary, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 }}>
                <Text style={{ color: theme.primary, fontSize: 9, fontFamily: 'Inter_700Bold', letterSpacing: 1 }}>
                  {participants.length} AI{participants.length !== 1 ? 's' : ''}
                </Text>
              </View>
            </View>
            <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
              <TouchableOpacity
                onPress={handleMemoryRecall}
                accessibilityRole="button"
                accessibilityLabel="Recall saved memories"
                style={{ padding: 7 }}
              >
                <Feather name="cpu" size={16} color={mcpStatus === 'connected' ? '#a78bfa' : theme.textMuted} />
              </TouchableOpacity>
              <TouchableOpacity
                onPress={handleMemorySave}
                accessibilityRole="button"
                accessibilityLabel="Save this Council session to Memory Machine"
                style={{ padding: 7 }}
              >
                <Feather name="bookmark" size={16} color={mcpStatus === 'connected' ? '#a78bfa' : theme.textMuted} />
              </TouchableOpacity>
              {/* Go Live */}
              {liveRoomId ? (
                <TouchableOpacity
                  onPress={() => setShowLiveSheet(true)}
                  style={{
                    flexDirection: 'row', alignItems: 'center', gap: 5,
                    paddingHorizontal: 9, paddingVertical: 6, borderRadius: 8,
                    borderWidth: 1, borderColor: '#ff4444', backgroundColor: '#ff444422',
                  }}
                >
                  <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: '#ff4444' }} />
                  <Text style={{ color: '#ff4444', fontSize: 9, fontFamily: 'Inter_700Bold', letterSpacing: 1.5 }}>LIVE</Text>
                </TouchableOpacity>
              ) : (
                <TouchableOpacity
                  onPress={isGoingLive ? undefined : () => {
                    if (liveRoomId) { void handleGoLive(); return; }
                    const warning = 'Anyone with the link can read this room and ask your selected AIs questions. Their questions may spend your provider credits. Share only with intended people.';
                    if (Platform.OS === 'web') {
                      if (window.confirm(warning)) void handleGoLive();
                    } else {
                      Alert.alert('Go live and allow guest questions?', warning, [
                        { text: 'Cancel', style: 'cancel' },
                        { text: 'Go live', onPress: () => { void handleGoLive(); } },
                      ]);
                    }
                  }}
                  style={{ padding: 7 }}
                  disabled={isGoingLive}
                >
                  <Feather
                    name="radio"
                    size={16}
                    color={isGoingLive ? theme.textMuted : theme.textMuted}
                  />
                </TouchableOpacity>
              )}
              {/* Export session */}
              <TouchableOpacity
                onPress={handleExport}
                style={{ padding: 7 }}
              >
                <Feather name="share" size={16} color={theme.textMuted} />
              </TouchableOpacity>
              {/* Clear */}
              <TouchableOpacity
                onPress={() => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                  const hasSaveable = messages.some(
                    (m) => m.content.trim() && !m.streaming && m.role !== 'system',
                  );
                  const willAutoSave = mcpStatus === 'connected' && hasSaveable;
                  Alert.alert(
                    'Clear History',
                    willAutoSave
                      ? 'Session will be saved to Memory Machine before clearing. Participants will remain.'
                      : 'This will permanently remove all council messages. Participants will remain.',
                    [
                      { text: 'Cancel', style: 'cancel' },
                      {
                        text: 'Clear',
                        style: 'destructive',
                        onPress: async () => {
                          await performAutoSave();
                          clearMessages();
                        },
                      },
                    ],
                  );
                }}
                style={{ padding: 7 }}
              >
                <Feather name="trash-2" size={17} color={theme.textMuted} />
              </TouchableOpacity>
              {/* Auto Mode / Stop */}
              {isAutoRunning ? (
                <TouchableOpacity
                  onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy); stopAutonomousSession(); }}
                  style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, borderWidth: 1, borderColor: '#ff4444', backgroundColor: '#ff444422', flexDirection: 'row', alignItems: 'center', gap: 5 }}
                >
                  <ActivityIndicator size="small" color="#ff4444" />
                  <Text style={{ color: '#ff4444', fontSize: 10, fontFamily: 'Inter_700Bold', letterSpacing: 1 }}>
                    R{autoRound} · STOP
                  </Text>
                </TouchableOpacity>
              ) : (
                <TouchableOpacity
                  onPress={() => {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                    if (participants.length < 2) {
                      Alert.alert('Need 2+ Agents', 'Add at least two AI participants to start an autonomous session.');
                      return;
                    }
                    setShowAutoModal(true);
                  }}
                  style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, borderWidth: 1, borderColor: theme.secondary, backgroundColor: theme.secondary + '18', flexDirection: 'row', alignItems: 'center', gap: 5 }}
                >
                  <Text style={{ color: theme.secondary, fontSize: 9, fontFamily: 'Inter_700Bold', letterSpacing: 1.5 }}>⚡ AUTO</Text>
                </TouchableOpacity>
              )}
              {/* Add participant */}
              <TouchableOpacity
                onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); setShowAddModal(true); }}
                style={{ padding: 7, borderRadius: 8, borderWidth: 1, borderColor: theme.primary, backgroundColor: theme.primary + '18' }}
              >
                <Feather name="user-plus" size={16} color={theme.primary} />
              </TouchableOpacity>
            </View>
          </View>

          {/* Live room banner — visible whenever a room is active */}
          {liveRoomId && (
            <TouchableOpacity
              onPress={() => setShowLiveSheet(true)}
              activeOpacity={0.8}
              style={{
                flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
                backgroundColor: '#ff444412', borderWidth: 1, borderColor: '#ff444455',
                borderRadius: 8, paddingHorizontal: 12, paddingVertical: 7, marginBottom: 10,
              }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: '#ff4444' }} />
                <Text style={{ color: '#ff4444', fontSize: 11, fontFamily: 'Inter_700Bold', letterSpacing: 1.5 }}>LIVE</Text>
                <Text style={{ color: theme.textMuted, fontSize: 11, fontFamily: 'Inter_400Regular' }}>
                  · {liveViewerCount} viewer{liveViewerCount !== 1 ? 's' : ''}
                </Text>
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <Text style={{ color: theme.textMuted, fontSize: 10, fontFamily: 'Inter_400Regular' }}>tap to share</Text>
                <Feather name="chevron-right" size={12} color={theme.textMuted} />
              </View>
            </TouchableOpacity>
          )}

          {/* Participant strip */}
          {participants.length > 0 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              {participants.map((participant) => (
                <ParticipantCard
                  key={participant.id}
                  participant={participant}
                  onToggleHearing={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); toggleHearing(participant.id); }}
                  onToggleCamera={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); toggleCamera(participant.id); }}
                  onToggleScreen={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); toggleScreen(participant.id); }}
                  onRemove={() => handleRemove(participant.id, participant.displayName)}
                />
              ))}
              {/* Add button card */}
              <TouchableOpacity
                onPress={() => setShowAddModal(true)}
                style={{
                  width: 64, borderRadius: 12, borderWidth: 1.5, borderColor: theme.border, borderStyle: 'dashed',
                  alignItems: 'center', justifyContent: 'center', marginRight: 10,
                }}
              >
                <Feather name="plus" size={20} color={theme.textMuted} />
              </TouchableOpacity>
            </ScrollView>
          ) : (
            <View style={{ gap: 8 }}>
              <TouchableOpacity
                onPress={() => setShowAddModal(true)}
                style={{ borderWidth: 1.5, borderColor: theme.primary, borderStyle: 'dashed', borderRadius: 10, paddingVertical: 14, alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 8 }}
              >
                <Feather name="users" size={16} color={theme.primary} />
                <Text style={{ color: theme.primary, fontSize: 13, fontFamily: 'Inter_600SemiBold', letterSpacing: 0.5 }}>
                  Add AI participants
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={handleAddExecutive}
                style={{ borderWidth: 1.5, borderColor: '#a78bfa', borderRadius: 10, paddingVertical: 12, alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 8, backgroundColor: '#a78bfa11' }}
              >
                <Feather name="star" size={15} color="#a78bfa" />
                <Text style={{ color: '#a78bfa', fontSize: 13, fontFamily: 'Inter_600SemiBold', letterSpacing: 0.5 }}>
                  ⚡ Add executive assistant
                </Text>
              </TouchableOpacity>
              {/* Ash EdenMux quick-add */}
              <TouchableOpacity
                onPress={handleAddAsh}
                style={{ borderWidth: 1.5, borderColor: '#34d399', borderRadius: 10, paddingVertical: 12, alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 8, backgroundColor: '#34d39911' }}
              >
                <Feather name="cpu" size={15} color="#34d399" />
                <Text style={{ color: '#34d399', fontSize: 13, fontFamily: 'Inter_600SemiBold', letterSpacing: 0.5 }}>
                  ⚡ Add Ash (EdenMux)
                </Text>
              </TouchableOpacity>
            </View>
          )}
        </View>

        {/* Message thread — wrapped for screen capture */}
        <ServerGrokNotice />
        <View ref={screenCaptureRef} style={{ flex: 1 }}>
          <ScrollView
            ref={scrollRef}
            style={{ flex: 1, paddingHorizontal: 16 }}
            contentContainerStyle={{ paddingTop: 14, paddingBottom: 20 }}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            {messages.map((msg) => {
              const replyTo = msg.replyToId
                ? (() => {
                    const orig = messages.find((m) => m.id === msg.replyToId);
                    if (!orig) return null;
                    return {
                      senderName: orig.role === 'user' ? 'You' : (orig.participantName ?? 'AI'),
                      senderColor: orig.role === 'user' ? theme.primary : (orig.participantColor ?? theme.secondary),
                      content: orig.content,
                    };
                  })()
                : null;
              return (
                <MessageBubble
                  key={msg.id}
                  message={msg}
                  isUser={msg.role === 'user'}
                  replyTo={replyTo}
                  onReact={msg.role === 'ai' ? () => handleLongPressMessage(msg) : undefined}
                />
              );
            })}
            {isSending && (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 }}>
                <ActivityIndicator size="small" color={theme.primary} />
                <Text style={{ color: theme.textMuted, fontSize: 11, fontFamily: 'Inter_400Regular' }}>AI is responding…</Text>
              </View>
            )}
          </ScrollView>
        </View>

        {/* Reply preview bar */}
        {replyToMsgId && (() => {
          const orig = messages.find((m) => m.id === replyToMsgId);
          if (!orig) return null;
          const senderName = orig.role === 'user' ? 'You' : (orig.participantName ?? 'AI');
          const senderColor = orig.role === 'user' ? theme.primary : (orig.participantColor ?? theme.secondary);
          return (
            <View style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: theme.surface, borderTopWidth: 1, borderTopColor: theme.border, paddingHorizontal: 14, paddingVertical: 8, gap: 8 }}>
              <View style={{ width: 2, borderRadius: 1, alignSelf: 'stretch', backgroundColor: senderColor }} />
              <View style={{ flex: 1 }}>
                <Text style={{ color: senderColor, fontSize: 10, fontFamily: 'Inter_700Bold', letterSpacing: 0.8, marginBottom: 1 }}>
                  Reacting to {senderName}
                </Text>
                <Text numberOfLines={1} style={{ color: theme.textMuted, fontSize: 11, fontFamily: 'Inter_400Regular' }}>
                  {orig.content}
                </Text>
              </View>
              <TouchableOpacity onPress={() => { setReplyToMsgId(null); setReplyToTargetId(null); setInput(''); }} style={{ padding: 4 }}>
                <Feather name="x" size={14} color={theme.textMuted} />
              </TouchableOpacity>
            </View>
          );
        })()}

        {/* @mention suggestions */}
        {mentionSuggestions.length > 0 && (
          <View style={{ backgroundColor: theme.surface, borderTopWidth: 1, borderTopColor: theme.border, paddingVertical: 4 }}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 12, gap: 6 }}>
              {mentionSuggestions.map((p) => (
                <TouchableOpacity
                  key={p.id}
                  onPress={() => selectMention(p)}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 8, borderWidth: 1, borderColor: p.color + '66', backgroundColor: p.color + '18' }}
                >
                  <View style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: p.color + '33', borderWidth: 1, borderColor: p.color, alignItems: 'center', justifyContent: 'center' }}>
                    <Text style={{ color: p.color, fontSize: 8, fontFamily: 'Inter_700Bold' }}>
                      {p.displayName.slice(0, 2).toUpperCase()}
                    </Text>
                  </View>
                  <Text style={{ color: p.color, fontSize: 13, fontFamily: 'Inter_600SemiBold' }}>@{p.displayName}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>
        )}

        {/* Input bar */}
        <View style={{
          flexDirection: 'row',
          alignItems: 'flex-end',
          gap: 8,
          paddingHorizontal: 12,
          paddingTop: 10,
          paddingBottom: Platform.OS === 'ios' ? insets.bottom + 10 : 12,
          borderTopWidth: 1,
          borderTopColor: theme.border,
          backgroundColor: theme.surface + 'E6',
        }}>
          <TextInput
            ref={inputRef}
            style={{
              flex: 1,
              backgroundColor: theme.background,
              borderWidth: 1,
              borderColor: replyToMsgId ? theme.primary + '88' : theme.border,
              borderRadius: 12,
              color: theme.text,
              fontSize: 14,
              fontFamily: 'Inter_400Regular',
              paddingHorizontal: 14,
              paddingVertical: 10,
              maxHeight: 100,
            }}
            value={input}
            onChangeText={handleInputChange}
            placeholder={
              replyToMsgId
                ? '@Name to direct the reaction…'
                : participants.length > 0
                  ? `@${participants[0]?.displayName ?? 'Name'} say hello…`
                  : 'Add participants to start…'
            }
            placeholderTextColor={theme.textMuted}
            multiline
            editable={participants.length > 0}
          />
          <TouchableOpacity
            onPress={handleSend}
            disabled={!input.trim() || isSending || participants.length === 0}
            style={{
              width: 42, height: 42, borderRadius: 12, borderWidth: 1,
              borderColor: input.trim() && !isSending && participants.length > 0 ? theme.primary : theme.border,
              backgroundColor: input.trim() && !isSending && participants.length > 0 ? theme.primary + '22' : 'transparent',
              alignItems: 'center', justifyContent: 'center',
            }}
          >
            {isSending
              ? <ActivityIndicator size="small" color={theme.primary} />
              : <Feather name="send" size={18} color={input.trim() && participants.length > 0 ? theme.primary : theme.textMuted} />
            }
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>

      <LiveRoomSheet
        visible={showLiveSheet}
        onClose={() => setShowLiveSheet(false)}
        url={liveRoomUrl ?? ''}
        mcpUrl={resolveMcpServerUrl(liveRoomApiBase ?? resolveApiBase(apiUrl))}
        mcpToken={liveRoomMcpToken}
        viewerCount={liveViewerCount}
        onCopy={() => {
          if (!liveRoomUrl) return;
          Clipboard.setString(liveRoomUrl);
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          setShowLiveSheet(false);
        }}
        onShare={() => {
          if (!liveRoomUrl) return;
          Sharing.shareAsync(liveRoomUrl);
        }}
        onCopyMcpUrl={() => {
          const mcpUrl = resolveMcpServerUrl(liveRoomApiBase ?? resolveApiBase(apiUrl));
          if (!/^https:\/\/\S+/.test(mcpUrl)) return;
          Clipboard.setString(mcpUrl);
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        }}
        onCopyMcpToken={() => {
          if (!liveRoomMcpToken) return;
          Clipboard.setString(liveRoomMcpToken);
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          Alert.alert(
            'Grok access key copied',
            'Use it only in Grok’s authorization step. Anyone with the key can read and post to this room.',
          );
        }}
        onRotateMcpToken={() => Alert.alert(
          'Replace Grok access key?',
          'The current key will stop working. You will need to update it in Grok.',
          [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Replace key', style: 'destructive', onPress: () => { void handleRotateMcpToken(); } },
          ],
        )}
        onRevokeMcpToken={() => Alert.alert(
          'Revoke Grok access?',
          'Grok will lose access to this room. The room and its share link will remain active.',
          [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Revoke access', style: 'destructive', onPress: () => { void handleRevokeMcpToken(); } },
          ],
        )}
        onStop={() => {
          void handleStopRoom();
        }}
      />

      <AddParticipantModal
        visible={showAddModal}
        onClose={() => setShowAddModal(false)}
        onAdd={(data) => { Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success); addParticipant(data); }}
        usedColors={usedColors}
      />

      <AutoModeModal
        visible={showAutoModal}
        onClose={() => setShowAutoModal(false)}
        onStart={(kickoff, maxRounds) => {
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          startAutonomousSession(kickoff, maxRounds);
        }}
        participantNames={participants.map((p) => p.displayName)}
      />
    </ThemedBackground>
  );
}
