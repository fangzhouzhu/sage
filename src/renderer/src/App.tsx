import type { Plan } from '../../shared/automation'
import { scheduleTime } from './scheduleRequest'
import { getTaskMessageContent, hasBoundChat, mergeTaskRuns, routeTask, runChatId, scheduleChatId } from './taskChat'
import type { ConversationModel } from '../../shared/conversationModel'
import { answerView } from '../../shared/answerView'
import { UIHost, type UIRequest, type Surface, type Fields } from './components/OpenUISurface'
import { DraftAction } from './components/MessageBlocks'
import type { PreviewTarget } from '../../shared/preview'
import DiagnosticReport from './components/DiagnosticReport'
import TracePanel, { type TraceSummary } from './components/TracePanel'
import StorageSettings from './components/StorageSettings'
import { shouldStartBackgroundTask } from './backgroundTaskRouting'
import { FormInput, FormNumberInput, FormTextarea } from './components/FormField'
import { createModelSettingsAutoSave, type ModelSaveState } from './modelSettingsAutoSave'
import ApprovalSettings from './components/ApprovalSettings'
import AppearanceSettings from './components/AppearanceSettings'
import { enabledProfileModels, type ThinkingLevel } from '../../shared/modelAvailability'
﻿import {markAuthored} from '../../shared/memory'
import React, { useState, useEffect, useCallback, useRef } from 'react'
import Sidebar from './components/Sidebar'
import ConversationSearch from './components/ConversationSearch'
import AppIcon from './components/AppIcon'
import Workbench, { Action } from './components/Workbench'
import desk from './components/Workbench.module.css'
import ProjectWorkbench from './components/ProjectWorkbench'
import CreateProjectDialog from './components/CreateProjectDialog'
import type { Project } from '../../preload'
import { useMemo } from 'react'
import SideChat, { type SideSession } from './components/SideChat'
import ChatArea from './components/ChatArea'
import { ChatComposer, createComposerDraft } from './components/InputBar'
import KnowledgeBasePanel from './components/KnowledgeBase'
import OutputCenter from './components/OutputCenter'
import type { ActiveTask, MainView } from './components/Sidebar'
import ExtensionCenter from './components/ExtensionCenter'
import { TaskChat, TaskEditor } from './components/TaskControls'
import TaskPanel from './components/TaskPanel'
import WechatBotPanel from './components/WechatBotPanel'
import WechatBotSettings from './components/WechatBotSettings'
import type { WechatBotStatus } from '../../preload'
import RetrievalSettings from './components/RetrievalSettings'
import ModelSettings from './components/ModelSettings'
import { loadSettingsResources, type SettingsResource } from './settingsLoader'
import { finishReply, messageDelta, trackConversationSave } from './conversationPersistence'
import { reconcileModelSelection, defaultConversationModel, restoreConversationModel } from './modelSettings'
import type { ModelProvider, RouteModelConfig, SavedOnlineProfile, OnlineProviderConfig, ModelRouteConfig } from './modelSettings'
import { ApprovalAction, useApprovals } from './components/ApprovalInbox'
import { useAppDialog } from './components/AppDialogProvider'
import type { ImageAttachment, RagFileMeta, Task } from '../../preload/index'

import {
  type Conversation,
  type ConvMeta,
  type Message,
  createConversation,
  createMessage,
  failedReplyUpdate,
  generateTitle,
  conversationTooltip,
  canSummarizeTitle,
  interruptedReplyContext,
  previousVersions,
  shouldReleaseDocuments,
  hasRecordedActions,
  modelHistory,
  recordToolCall,
  toStoredMessage,
} from './types/conversation'
import { v4 as uuidv4 } from 'uuid'
import styles from './App.module.css'

type SettingsTab = 'appearance' | 'models' | 'wechat' | 'skills' | 'tools' | 'storage' | 'diagnostics'
const SETTINGS_GROUP_IDS: Record<SettingsTab, string[]> = { appearance: [], models: ['models', 'config'], wechat: ['wechat'], skills: ['skills'], tools: [], storage: [], diagnostics: ['traces', 'logs'] }
const DEFAULT_SETTINGS_TAB: SettingsTab = 'appearance'

const TitleBar: React.FC<{ collapsed: boolean; onToggle?: () => void }> = ({ collapsed, onToggle }) => (
  <>
    <div style={{
      position: 'fixed',
      top: 0,
      left: 0,
      right: 0,
      height: '40px',
      background: 'var(--title-bar-background)',
      display: 'flex',
      alignItems: 'center',
      zIndex: 9999,
      userSelect: 'none',
      WebkitAppRegion: 'drag',
    } as React.CSSProperties & { WebkitAppRegion: 'drag' }} />
    {onToggle && <button type="button" className={styles.windowSidebarToggle} onClick={onToggle} aria-label={collapsed ? '展开侧栏' : '收起侧栏'} title={collapsed ? '展开侧栏' : '收起侧栏'} aria-expanded={!collapsed} aria-controls="app-sidebar">
      <AppIcon name="sidebar" size={19} />
    </button>}
  </>
)

const TASK_MODEL_INFO = {
  model: 'Task Runner',
  scene: '后台任务',
} as const

function buildTaskTitle(prompt: string): string {
  return prompt.slice(0, 60) + (prompt.length > 60 ? '…' : '')
}

function createPendingTaskSnapshot(taskId: string, prompt: string): Task {
  const now = Date.now()
  return {
    id: taskId,
    title: buildTaskTitle(prompt),
    prompt,
    status: 'pending',
    steps: [],
    result: '',
    outputFiles: [],
    checkpoint: {
      node: 'created',
      round: 0,
      toolCallCount: 0,
      updatedAt: now,
      canResume: true,
    },
    createdAt: now,
    updatedAt: now,
  }
}

type KnowledgeBase = {
  id: string
  name: string
  description: string
  embeddingModel: string
  chunkSize: number
  chunkOverlap: number
  docCount: number
  chunkCount: number
  createdAt: number
  updatedAt: number
}

type WechatModelOption = {
  value: string
  label: string
  model: string
  provider: ModelProvider
}

type WechatBotConfig = {
  enabled: boolean
  qrcode: string
  qrContent: string
  token: string
  chatModel?: string
  chatProvider?: ModelProvider
  botId?: string
  userId?: string
  nickname?: string
  status?: WechatBotBindStatus
  lastError?: string
  boundAt?: number
  updatedAt?: number
}

type SkillPreferredScene = 'auto' | 'chat' | 'agent' | 'rag'

type SkillConfig = {
  id: string
  name: string
  description: string
  keywords: string[]
  systemPrompt: string
  attachments?: {
    id: string
    name: string
    path: string
    size: number
    uploadedAt: number
  }[]
  enabled: boolean
  preferredScene: SkillPreferredScene
  priority: number
  createdAt: number
  updatedAt: number
}

type AgentMode = 'general' | 'domain' | 'workflow'

type AgentProfile = {
  id: string
  name: string
  description: string
  systemPrompt: string
  avatar?: string
  mode: AgentMode
  knowledge: {
    defaultKbIds: string[]
    ragOnly: boolean
    minScore: number
    topK: number
    fallbackToChat: boolean
    citationRequired: boolean
  }
  tools: {
    enabledToolNames: string[]
    allowNetwork: boolean
    allowWrite: boolean
    allowDelete: boolean
    requireConfirmationForRisky: boolean
  }
  models: {
    forceAgent: boolean
  }
  memory: {
    enableConversationSummary: boolean
    enableUserPreferenceMemory: boolean
  }
  skills: string[]
  isDefault?: boolean
  createdAt: number
  updatedAt: number
}

type WechatBotBindStatus = WechatBotStatus['status']

type DiagnosticLogInfo = import('../../preload').DiagnosticLogInfo

const defaultModelConfig: ModelRouteConfig = {
  chat: { provider: 'ollama', model: 'qwen2.5:3b' },
  agent: { provider: 'ollama', model: 'qwen2.5:3b' },
  rag: { provider: 'ollama', model: 'qwen2.5:3b' },
  online: {
    name: '默认在线配置',
    provider: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
  },
  onlineProfiles: [],
  activeOnlineProfileId: null,
}

const defaultWechatBotConfig: WechatBotConfig = {
  enabled: false,
  qrcode: '',
  qrContent: '',
  token: '',
  chatModel: undefined,
  chatProvider: undefined,
  status: 'idle',
}

function sanitizeAssistantContent(text: string): string {
  return text
    .replace(/<tool_call>[\s\S]*?(?:<\/tool_call>|$)/gi, ' ')
    .replace(/<arg_key>[\s\S]*?(?:<\/arg_key>|$)/gi, ' ')
    .replace(/<arg_value>[\s\S]*?(?:<\/arg_value>|$)/gi, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trimStart()
}

function normalizeModelConfig(config?: {
  chatModel?: string
  agentModel?: string
  ragModel?: string
  chatProvider?: ModelProvider
  agentProvider?: ModelProvider
  ragProvider?: ModelProvider
  online?: Partial<OnlineProviderConfig>
  retrieval?: ModelRouteConfig['retrieval']
  onlineProfiles?: SavedOnlineProfile[]
  activeOnlineProfileId?: string | null
  localEnabled?: boolean
  localDisabledModels?: string[]
} | null): ModelRouteConfig {
  return {
    chat: {
      provider: config?.chatProvider ?? defaultModelConfig.chat.provider,
      model: config?.chatModel ?? defaultModelConfig.chat.model,
    },
    agent: {
      provider: config?.agentProvider ?? defaultModelConfig.agent.provider,
      model: config?.agentModel ?? defaultModelConfig.agent.model,
    },
    rag: {
      provider: config?.ragProvider ?? defaultModelConfig.rag.provider,
      model: config?.ragModel ?? defaultModelConfig.rag.model,
    },
    online: {
      name: config?.online?.name ?? defaultModelConfig.online.name,
      provider: config?.online?.provider ?? defaultModelConfig.online.provider,
      baseUrl: config?.online?.baseUrl ?? defaultModelConfig.online.baseUrl,
      apiKey: config?.online?.apiKey ?? defaultModelConfig.online.apiKey,
    },
    retrieval: config?.retrieval,
    onlineProfiles: config?.onlineProfiles ?? [],
    activeOnlineProfileId: config?.activeOnlineProfileId ?? null,
    localEnabled: config?.localEnabled ?? true,
    localDisabledModels: config?.localDisabledModels ?? [],
  }
}

function normalizeWechatBotConfig(config?: Partial<WechatBotConfig> | null): WechatBotConfig {
  return {
    enabled: Boolean(config?.enabled),
    qrcode: config?.qrcode ?? '',
    qrContent: config?.qrContent ?? '',
    token: config?.token ?? '',
    chatModel: config?.chatModel,
    chatProvider: config?.chatProvider,
    botId: config?.botId,
    userId: config?.userId,
    nickname: config?.nickname,
    status: config?.status ?? 'idle',
    lastError: config?.lastError,
    boundAt: config?.boundAt,
    updatedAt: config?.updatedAt,
  }
}

function toSettingsPayload(config: ModelRouteConfig) {
  return {
    chatModel: config.chat.model,
    agentModel: config.agent.model,
    ragModel: config.rag.model,
    chatProvider: config.chat.provider,
    agentProvider: config.agent.provider,
    ragProvider: config.rag.provider,
    online: { ...config.online },
    retrieval: config.retrieval,
    onlineProfiles: config.onlineProfiles,
    activeOnlineProfileId: config.activeOnlineProfileId,
    localEnabled: config.localEnabled,
    localDisabledModels: config.localDisabledModels,
  }
}


function createEmptySkill(): SkillConfig {
  const now = Date.now()
  return {
    id: uuidv4(),
    name: '新技能',
    description: '',
    keywords: [],
    systemPrompt: '',
    enabled: true,
    preferredScene: 'auto',
    priority: 50,
    createdAt: now,
    updatedAt: now,
  }
}

function parseSkillKeywords(value: string): string[] {
  return Array.from(
    new Set(
      value
        .split(/[\n,，]/)
        .map((item) => item.trim())
        .filter(Boolean)
    )
  )
}

function formatSkillKeywords(keywords: string[]): string {
  return keywords.join(', ')
}

function normalizeDraftSkills(skills: SkillConfig[]): SkillConfig[] {
  return skills
    .map((skill) => ({
      ...skill,
      name: skill.name.trim(),
      description: skill.description.trim(),
      systemPrompt: skill.systemPrompt.trim(),
      keywords: Array.from(new Set(skill.keywords.map((item) => item.trim()).filter(Boolean))),
      preferredScene: 'auto' as SkillPreferredScene,
      priority: Math.max(0, Math.min(100, Number(skill.priority) || 0)),
      updatedAt: Date.now(),
    }))
    .sort((a, b) => b.priority - a.priority || b.updatedAt - a.updatedAt)
}

async function readEarlierMessages(conversation: Conversation) {
  const messages = await window.electronAPI.storage.load(conversation.id)
  const boundary = messages.findIndex(m => m.id === conversation.historyBefore)
  return boundary < 0 ? [] : messages.slice(0, boundary)
}

const App: React.FC = () => {
  const { confirm } = useAppDialog()
  const [conversations, setConversations] = useState<Conversation[]>([])
  const currentConversations = useRef(conversations)
  currentConversations.current = conversations
  const [activeId, setActiveId] = useState<string | null>(null)
  const [loadingConversationIds, setLoadingConversationIds] = useState<string[]>([])
  const loadingConversationIdsRef = useRef<Set<string>>(new Set())
  const [unreadConversationIds, setUnreadConversationIds] = useState<string[]>([])
  const unreadConversationIdsRef = useRef<Set<string>>(new Set())
  const [keepDocuments, setKeepDocuments] = useState(false)
  const [ragFiles, setRagFiles] = useState<RagFileMeta[]>([])
  const [knowledgeBases, setKnowledgeBases] = useState<KnowledgeBase[]>([])
  const [pendingKnowledgeBaseId, setPendingKnowledgeBaseId] = useState<string | null>(null)
  const [isRagProcessing, setIsRagProcessing] = useState(false)
  const [ragStatusText, setRagStatusText] = useState('')
  const [models, setModels] = useState<string[]>([])
  const [pendingModel, setPendingModel] = useState<ConversationModel>()
  const [modelConfig, setModelConfig] = useState<ModelRouteConfig>(defaultModelConfig)
  const [draftModelConfig, setDraftModelConfig] = useState<ModelRouteConfig>(defaultModelConfig)
  const [agents, setAgents] = useState<AgentProfile[]>([])
  const [draftWechatBotConfig, setDraftWechatBotConfig] = useState<WechatBotConfig>(defaultWechatBotConfig)
  const [settingsTab, setSettingsTab] = useState<SettingsTab>(DEFAULT_SETTINGS_TAB)
  const [settingsSearch, setSettingsSearch] = useState('')
  const [draftSkills, setDraftSkills] = useState<SkillConfig[]>([])
  const [skillEditorDraft, setSkillEditorDraft] = useState<SkillConfig | null>(null)
  const [skillEditorMode, setSkillEditorMode] = useState<'new' | 'edit' | null>(null)
  const [skillEditorSessionId, setSkillEditorSessionId] = useState(() => uuidv4())
  const [traceSummaries, setTraceSummaries] = useState<TraceSummary[]>([])
  const [diagnosticLogInfo, setDiagnosticLogInfo] = useState<DiagnosticLogInfo>({
    directory: '',
    currentFile: '',
  })
  const [isBackupBusy, setIsBackupBusy] = useState(false)
  const pendingConversationSaves = useRef(new Map<string, Conversation>())
  const [conversationSaveErrors, setConversationSaveErrors] = useState<Record<string, string>>({})
  const [activeSkillId, setActiveSkillId] = useState<string | null>(null)
  const [modelSaveError, setModelSaveError] = useState('')
  const wechatSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const wechatSaveVersion = useRef(0)
  const [modelAutoState, setModelAutoState] = useState<ModelSaveState>({ status: 'idle' })
  const modelAutoSave = useMemo(() => createModelSettingsAutoSave({
    persist: async config => normalizeModelConfig(await window.electronAPI.saveModelConfig(toSettingsPayload(config))),
    onDraft: setDraftModelConfig, onSaved: setModelConfig, onState: setModelAutoState,
  }), [])
  const handleModelConfigChange = useCallback((config: ModelRouteConfig) => {
    void modelAutoSave.save(reconcileModelSelection(config, models))
  }, [modelAutoSave, models])

  const [settingsLoadErrors, setSettingsLoadErrors] = useState<Record<string, string>>({})
  const [settingsLoading, setSettingsLoading] = useState<Record<string, boolean>>({})
  const settingsLoadVersions = useRef<Record<string, number>>({})
  const settingsErrorsRef = useRef(settingsLoadErrors)
  settingsErrorsRef.current = settingsLoadErrors
  const currentSettingsErrors = Object.entries(settingsLoadErrors).filter(([id]) => SETTINGS_GROUP_IDS[settingsTab]?.includes(id))
  const currentSettingsLoading = SETTINGS_GROUP_IDS[settingsTab]?.some(id => settingsLoading[id]) ?? false
  const loadedSettingsTabs = useRef(new Set<string>())
  const [ragContextId, setRagContextId] = useState(() => uuidv4())
  const [currentView, setCurrentView] = useState<MainView>('chat')
  const viewBeforeSettings = useRef<MainView>('chat')
  const workspace = useRef<HTMLDivElement>(null)
  const focusedView = useRef<MainView>(currentView)
  const [showSearch, setShowSearch] = useState(false)
  const [searchJump, setSearchJump] = useState<{ messageId: string; requestId: number } | null>(null)
  useEffect(() => {
    if (focusedView.current === currentView) return
    focusedView.current = currentView
    workspace.current?.focus({ preventScroll: true })
  }, [currentView])

  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem('sage-sidebar-collapsed') === 'true' }
    catch { return false }
  })
  useEffect(() => {
    try { localStorage.setItem('sage-sidebar-collapsed', String(collapsed)) }
    catch { /* Keep the toggle usable when preference storage is unavailable. */ }
  }, [collapsed])

  const [projects, setProjects] = useState<Project[]>([])
  const [editingProject, setEditingProject] = useState<Project | null>(null)
  const [showCreateProject, setShowCreateProject] = useState(false)
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const [sideSessions, setSideSessions] = useState<Record<string, SideSession>>({})
  const visibleSideId = useRef<string>()
  const [composerDraft] = useState(createComposerDraft)
  const appendBlockDraft = useCallback((text: string, quote = false) => {
    composerDraft.update(draft => quote
      ? { ...draft, quotes: [...(draft.quotes ?? []), text] }
      : { ...draft, input: draft.input ? draft.input + '\n' + text : text })
    queueMicrotask(() => {
      const input = composerRef.current
      input?.focus()
      if (input) input.setSelectionRange(input.value.length, input.value.length)
    })
  }, [composerDraft])
  const reuseAttachments = useCallback((attachments: ImageAttachment[]) => {
    const copies = attachments.map(a => ({ ...a, id: uuidv4() }))
    composerDraft.update(draft => ({ ...draft, imageAttachments: [...draft.imageAttachments, ...copies] }))
  }, [composerDraft])
  const [pendingProjectId, setPendingProjectId] = useState<string | null>(null)
  // Unsaved chats have no conversation ID yet. Keep their workspace scoped to the selected context.
  const workspaceKey = activeId ?? JSON.stringify([pendingProjectId, pendingKnowledgeBaseId])
  const [openWorkspaces, setOpenWorkspaces] = useState<Record<string, boolean>>({})
  const workbenchOpen = Boolean(openWorkspaces[workspaceKey])
  const setWorkbenchOpen = useCallback((open: boolean) => {
    setOpenWorkspaces(prev => ({ ...prev, [workspaceKey]: open }))
  }, [workspaceKey])
  const [projectError, setProjectError] = useState('')
  useEffect(() => { window.electronAPI.projects.list().then(setProjects).catch(e => setProjectError(String(e))) }, [])
  const [activeKbId, setActiveKbId] = useState<string | null>(null)
  const [taskDraft, setTaskDraft] = useState<string | null>(null)
  const removedTasks = useRef(new Set<string>())
  const [activeTasks, setActiveTasks] = useState<ActiveTask[]>([])
  const ragFilesRef = useRef<RagFileMeta[]>([])
  const streamingMsgIdRef = useRef<Record<string, string | null>>({})
  const tokenFrames = useRef(new Map<string, { frame: number; text: string }>())
  const skillFormRef = useRef<HTMLFormElement | null>(null)

  const refreshModelConfig = useCallback(async (group = 'all', failedOnly = false) => {
    const resources: SettingsResource[] = [
      { id: 'models', group: 'models', label: '本地模型', load: () => window.electronAPI.listModels(), apply: setModels },
      { id: 'config', group: 'models', label: '模型配置', load: () => window.electronAPI.getModelConfig(), apply: (saved) => {
        const next = normalizeModelConfig(saved)
        setModelConfig(next); setDraftModelConfig(modelAutoSave.pending() ?? next)
      } },
      { id: 'skills', group: 'skills', label: '技能', load: () => window.electronAPI.listSkills(), apply: (saved: SkillConfig[]) => {
        const next = [...saved].sort((a, b) => b.priority - a.priority || b.updatedAt - a.updatedAt)
        setDraftSkills(next)
        setSkillEditorDraft(next[0] ? { ...next[0], keywords: [...next[0].keywords] } : null)
        setSkillEditorMode(next[0] ? 'edit' : null)
        setSkillEditorSessionId(uuidv4()); setActiveSkillId(next[0]?.id ?? null)
      } },
      { id: 'wechat', group: 'wechat', label: '微信配置', load: () => window.electronAPI.getWechatBotSettings(), apply: (saved) => {
        const next = normalizeWechatBotConfig(saved)
        setDraftWechatBotConfig(next)
      } },
      { id: 'traces', group: 'diagnostics', label: '运行记录', load: () => window.electronAPI.diagnostics.listTraces(), apply: (traces: TraceSummary[]) => {
        setTraceSummaries(traces)
      } },
      { id: 'logs', group: 'diagnostics', label: '日志信息', load: () => window.electronAPI.diagnostics.getLogInfo(), apply: setDiagnosticLogInfo },
      { id: 'agents', group: 'core', label: '智能体', load: () => window.electronAPI.agents.list(), apply: (saved: AgentProfile[]) => {
        setAgents(saved)
      } },
      { id: 'knowledge', group: 'knowledge', label: '知识库', load: () => window.electronAPI.kb.list(), apply: setKnowledgeBases },
    ]
    const selected = resources.filter(r => (group === 'all' || r.group === group) && (!failedOnly || settingsErrorsRef.current[r.id]))
    const versions: Record<string, number> = {}
    await loadSettingsResources(selected, {
      start: r => {
        versions[r.id] = settingsLoadVersions.current[r.id] = (settingsLoadVersions.current[r.id] ?? 0) + 1
        setSettingsLoading(prev => ({ ...prev, [r.id]: true }))
        setSettingsLoadErrors(prev => { const next = { ...prev }; delete next[r.id]; return next })
      },
      isCurrent: r => versions[r.id] === settingsLoadVersions.current[r.id],
      finish: (r, error) => {
        setSettingsLoading(prev => ({ ...prev, [r.id]: false }))
        setSettingsLoadErrors(prev => { const next = { ...prev }; if (error) next[r.id] = error; else delete next[r.id]; return next })
      },
    })
  }, [])

  const syncSavedSkills = useCallback((saved: SkillConfig[]) => {
    // A settings request started before this save cannot replace the newer list.
    settingsLoadVersions.current.skills = (settingsLoadVersions.current.skills ?? 0) + 1
    setSettingsLoading(prev => ({ ...prev, skills: false }))
    setDraftSkills(saved)
  }, [])

  const previousKnowledgeView = useRef(currentView)
  useEffect(() => {
    if (previousKnowledgeView.current === 'kb' && currentView !== 'kb') void refreshModelConfig('knowledge')
    previousKnowledgeView.current = currentView
  }, [currentView, refreshModelConfig])

  useEffect(() => {
    if (currentView !== 'settings' || loadedSettingsTabs.current.has(settingsTab)) return
    loadedSettingsTabs.current.add(settingsTab)
    void refreshModelConfig(settingsTab)
  }, [currentView, settingsTab, refreshModelConfig])

  const handleExportBackup = useCallback(async () => {
    if (isBackupBusy) return
    const exportBackup = (window.electronAPI.diagnostics as {
      exportBackup?: () => Promise<{
        ok: boolean
        message: string
        filePath?: string
        fileCount?: number
      }>
    }).exportBackup
    if (typeof exportBackup !== 'function') {
      window.alert('当前窗口尚未加载最新备份能力，请重启应用后再试。')
      return
    }

    setIsBackupBusy(true)
    try {
      const result = await exportBackup()
      if (!result.ok) {
        if (result.message !== '已取消导出') {
          window.alert(result.message || '导出备份失败')
        }
        return
      }

      window.alert(`备份导出成功\n文件数：${result.fileCount ?? 0}\n路径：${result.filePath ?? '未返回路径'}`)
    } catch (error) {
      window.alert(`导出备份失败：${error instanceof Error ? error.message : '未知错误'}`)
    } finally {
      setIsBackupBusy(false)
    }
  }, [isBackupBusy])

  const handleImportBackup = useCallback(async () => {
    if (isBackupBusy) return
    const importBackup = (window.electronAPI.diagnostics as {
      importBackup?: () => Promise<{
        ok: boolean
        message: string
        filePath?: string
        fileCount?: number
        requiresRestart?: boolean
      }>
      relaunchApp?: () => Promise<void>
    }).importBackup
    const relaunchApp = (window.electronAPI.diagnostics as {
      relaunchApp?: () => Promise<void>
    }).relaunchApp

    if (typeof importBackup !== 'function') {
      window.alert('当前窗口尚未加载最新备份能力，请重启应用后再试。')
      return
    }

    const confirmed = await confirm({
      title: '导入备份',
      message: '导入会覆盖当前本地数据，建议完成后立即重启应用。',
      description: '请确认当前数据已经备份，避免误覆盖。',
      confirmText: '继续导入',
      cancelText: '取消',
      tone: 'danger',
    })
    if (!confirmed) return

    setIsBackupBusy(true)
    try {
      const result = await importBackup()
      if (!result.ok) {
        if (result.message !== '已取消导入') {
          window.alert(result.message || '导入备份失败')
        }
        return
      }

      const restartNow = await confirm({
        title: '导入完成',
        message: `已恢复 ${result.fileCount ?? 0} 个文件。是否立即重启应用以加载备份数据？`,
        description: result.filePath,
        confirmText: '立即重启',
        cancelText: '稍后',
        tone: 'default',
      })

      if (restartNow && typeof relaunchApp === 'function') {
        await relaunchApp()
      }
    } catch (error) {
      window.alert(`导入备份失败：${error instanceof Error ? error.message : '未知错误'}`)
    } finally {
      setIsBackupBusy(false)
    }
  }, [confirm, isBackupBusy])

  // 索引只有元数据，重复初始化会丢弃正在生成的消息。
  const indexInitialized = useRef(false)
  const [indexReady, setIndexReady] = useState(false)
  useEffect(() => {
    if (indexInitialized.current) return
    let cancelled = false
    const init = async () => {
      if (!window.electronAPI?.storage) {
        console.error('electronAPI.storage 未就绪，请重启应用')
        return
      }
      void refreshModelConfig()
      const [metas, activeIdStored] = await Promise.all([
        window.electronAPI.storage.list(),
        window.electronAPI.storage.getActive(),
      ])

      if (cancelled) return
      indexInitialized.current = true
      setIndexReady(true)
      const convs: Conversation[] = metas.map((m) => ({
        ...m,
        messages: [],
        loaded: false,
      }))
      setConversations(current => {
        const existing = new Set(current.map(c => c.id))
        return [...current, ...convs.filter(c => !existing.has(c.id))]
      })
      if (currentConversations.current.length) return

      if (activeIdStored && metas.find((m) => m.id === activeIdStored)) {
        setActiveId(activeIdStored)
      } else if (metas.length > 0) {
        setActiveId(metas[0].id)
      }
    }
    void init().catch(error => console.error('加载会话历史失败', error))
    return () => { cancelled = true }
  }, [refreshModelConfig])

  const approvals = useApprovals(currentView === 'chat' ? activeId : null)

  const savedSnapshots = useRef(new Map<string, Conversation>())
  const persistConversation = useCallback((conv: Conversation, metadataOnly = false) => {
    if (!conv.loaded || !conv.messages.length) return Promise.resolve()
    const meta: ConvMeta = {
      id: conv.id,
      title: conv.title,
      titleSource: conv.titleSource,
      modelSelection: conv.modelSelection,
      agentProfileId: conv.agentProfileId,
      knowledgeBaseId: conv.knowledgeBaseId,
      projectId: conv.projectId,
      createdAt: conv.createdAt,
      updatedAt: conv.updatedAt,
    }
    const pending = pendingConversationSaves.current.has(conv.id)
    const previous = pending ? undefined : savedSnapshots.current.get(conv.id)
    const updateOnly = metadataOnly && !pending
    const { changes, patch } = messageDelta(updateOnly ? [] : conv.messages,
      previous?.historyBefore === conv.historyBefore ? previous?.messages : undefined)
    // A checkpoint is a stopped answer on disk. Only the live renderer keeps streaming.
    const messages = changes.map(m => toStoredMessage(m.isStreaming ? { ...m, isStopped: true } : m))
    const save = updateOnly ? window.electronAPI.storage.updateMeta(meta)
      : window.electronAPI.storage.save(meta, messages, conv.historyBefore, patch)
    // Attach a rejection handler even for completion callbacks that cannot await.
    // Keep returning the original promise so awaited callers still see failure.
    return trackConversationSave(pendingConversationSaves.current, conv, save, () => {
      if (!updateOnly) savedSnapshots.current.set(conv.id, conv)
      setConversationSaveErrors(prev => { const next = { ...prev }; delete next[conv.id]; return next })
    }, (_id, error) => {
      setConversationSaveErrors(prev => ({ ...prev, [conv.id]: error instanceof Error ? error.message : '磁盘写入失败' }))
    })
  }, [])

  useEffect(() => {
    const timer = window.setInterval(() => {
      for (const conv of currentConversations.current) {
        if (!streamingMsgIdRef.current[conv.id] || pendingConversationSaves.current.has(conv.id) ||
            savedSnapshots.current.get(conv.id)?.messages === conv.messages) continue
        if (conv.messages.some(m => m.isStreaming && m.content)) void persistConversation(conv)
      }
    }, 3000)
    return () => window.clearInterval(timer)
  }, [persistConversation])

  // An unopened conversation only contains its index entry. Read its saved
  // history before appending, then reconcile with any newer in-memory edits.
  const syncTaskChat = useCallback(async (id: string, runs: Task[], name?: string, target?: string) => {
    const scheduleId = runs[0]?.scheduleId
    const existing = currentConversations.current.find(c => c.id === id)
    if (!existing && (!runs.length || runs.some(hasBoundChat))) throw new Error('原会话已删除。')
    if (!runs.length) return id
    const saved = existing && (!existing.loaded || existing.historyBefore)
      ? await window.electronAPI.storage.load(id) as Message[] : undefined
    const title = existing?.title || name ||
      (scheduleId && (await window.electronAPI.automation.list().catch(() => [])).find(item => item.id === scheduleId)?.name) ||
      runs[0].title
    setConversations(prev => {
      const current = prev.find(c => c.id === id)
      if (existing && !current) return prev // deleted while reading
      let base = current
      if (current && saved && (!current.loaded || current.historyBefore)) {
        const boundary = current.loaded ? saved.findIndex(m => m.id === current.historyBefore) : saved.length
        if (boundary < 0) return prev
        base = { ...current, loaded: true, historyBefore: undefined,
          messages: [...saved.slice(0, boundary), ...current.messages] }
      }
      const next = mergeTaskRuns(base, id, title, runs.filter(task => !removedTasks.current.has(task.id)))
      if (!next || next === base) return prev
      void persistConversation(next)
      return current ? prev.map(c => c.id === id ? next : c) : [next, ...prev]
    })
    if (!target) return id
    return existing?.messages.find(m => m.task?.id === target)?.id ??
      saved?.find(m => m.task?.id === target)?.id ?? (scheduleId ? 'schedule-' : 'task-') + 'result-' + target
  }, [persistConversation])

  // Deleting a task chat leaves its task running. Only an explicit open should
  // restore the thread while further events for that run arrive.
  const dismissedTaskChats = useRef(new Set<string>())
  const [taskUpdates, setTaskUpdates] = useState(new Map<string, Task>())
  const [initialRuns, setInitialRuns] = useState<Task[]>([])
  useEffect(() => {
    if (!indexReady || !initialRuns.length) return
    // Reconcile a missed update after a reload without recreating deleted chats.
    const index = new Map(currentConversations.current.map(c => [c.id, c.updatedAt]))
    const chats = new Set(index.keys())
    const missed = initialRuns.map(task => routeTask(task, chats)).filter(task => {
      const saved = index.get(runChatId(task))
      return saved === undefined ? (!task.scheduleId && !task.conversationId) || ['pending', 'running', 'waiting_for_approval', 'paused', 'waiting_for_input', 'blocked'].includes(task.status)
        : task.updatedAt > saved
    })
    setInitialRuns([])
    if (missed.length) setTaskUpdates(current => {
      const next = new Map(current)
      for (const task of missed) if (!next.has(task.id)) next.set(task.id, task)
      return next
    })
  }, [indexReady, initialRuns])
  useEffect(() => {
    if (!indexReady || !taskUpdates.size) return
    const chats = new Set(currentConversations.current.map(c => c.id))
    const ready = [...taskUpdates.values()].filter(task => !loadingConversationIds.includes(runChatId(routeTask(task, chats))))
    if (!ready.length) return
    setTaskUpdates(previous => {
      const remaining = new Map(previous)
      for (const task of ready) if (remaining.get(task.id) === task) remaining.delete(task.id)
      return remaining
    })
    const routed = ready.map(task => routeTask(task, chats))
    for (const id of new Set(routed.map(runChatId))) {
      const exists = chats.has(id)
      if (!exists && dismissedTaskChats.current.has(id)) continue
      const runs = routed.filter(task => runChatId(task) === id &&
        (exists || !hasBoundChat(task)))
      if (!runs.length) continue
      void syncTaskChat(id, runs).catch(error => console.error('同步任务会话失败', error))
      if (!runs.some(task => task.scheduleId || !['pending', 'running'].includes(task.status))) continue
      if ((currentView !== 'chat' || id !== activeId) && id !== visibleSideId.current && !unreadConversationIdsRef.current.has(id)) {
        unreadConversationIdsRef.current.add(id)
        setUnreadConversationIds(prev => [...prev, id])
      }
    }
  }, [indexReady, taskUpdates, loadingConversationIds, syncTaskChat, currentView, activeId])

  useEffect(() => {
    let disposed = false
    const active = new Map<string, ActiveTask>()
    const updates = new Set<string>()
    let loading = true
    function update({ id, title, status, scheduleId }: Task) {
      if (!['running', 'pending', 'waiting_for_approval'].includes(status)) return active.delete(id)
      const previous = active.get(id)
      if (previous?.title === title && previous.status === status && previous.scheduleId === scheduleId) return false
      active.set(id, { id, title, status, scheduleId })
      return true
    }
    void window.electronAPI.task.list(true).then(tasks => {
      if (disposed) return
      setInitialRuns(tasks.filter(task => !updates.has(task.id)))
      for (const task of tasks) if (!updates.has(task.id)) update(task)
      setActiveTasks([...active.values()])
    }).catch(error => console.error('加载活动任务失败', error)).finally(() => {
      updates.clear()
      loading = false
    })
    const remove = window.electronAPI.task.onUpdate((task) => {
      if (removedTasks.current.has(task.id)) return
      if (loading) updates.add(task.id)
      if (update(task)) setActiveTasks([...active.values()])
      if (task.scheduleId || task.conversationId) {
        setTaskUpdates(previous => new Map(previous).set(task.id, task))
      }
    })
    return () => { disposed = true; remove() }
  }, [])

  useEffect(() => {
    const removeRagStatus = window.electronAPI.rag.onStatus((data) => {
      setRagStatusText(data.message || '')

      if (data.status === 'processing') {
        setIsRagProcessing(true)
      } else if (data.status === 'error' || data.status === 'idle') {
        setIsRagProcessing(false)
      }
    })

    return () => {
      removeRagStatus()
    }
  }, [])

  const historyRequests = useRef(new Set<string>())
  const loadOlderMessages = useCallback(async (id: string, target?: string) => {
    const conversation = currentConversations.current.find(c => c.id === id)
    const before = conversation?.historyBefore
    if (!before || historyRequests.current.has(id)) return
    historyRequests.current.add(id)
    try {
      const page = await window.electronAPI.storage.page(id, before, target)
      setConversations(previous => previous.map(c => c.id === id && c.historyBefore === before
        ? { ...c, messages: [...page.messages as Message[], ...c.messages], historyBefore: page.hasOlder ? page.messages[0]?.id ?? before : undefined }
        : c))
    } finally {
      historyRequests.current.delete(id)
    }
  }, [])

  const activeConversation = conversations.find((c) => c.id === activeId) ?? null
  const needsHistory = !!activeConversation && (!activeConversation.loaded || !activeConversation.messages.length)
  const [historyFailure, setHistoryFailure] = useState<string | null>(null)
  const [historyAttempt, retryHistory] = React.useReducer(n => n + 1, 0)
  const targetMessageId = searchJump?.messageId
  useEffect(() => {
    if (!activeId || !needsHistory) return
    let cancelled = false
    setHistoryFailure(null)
    window.electronAPI.storage.page(activeId, undefined, targetMessageId).then(({ messages, hasOlder }) => {
      if (cancelled) return
      if (!messages.length) {
        setHistoryFailure(activeId)
        return
      }
      setConversations(prev => prev.map(c =>
        c.id === activeId && !c.messages.length
          ? { ...c, messages: messages as Message[], loaded: true, historyBefore: hasOlder ? messages[0].id : undefined }
          : c
      ))
    }).catch(error => {
      if (cancelled) return
      console.error('读取对话消息失败', error)
      setHistoryFailure(activeId)
    })
    return () => { cancelled = true }
  }, [activeId, needsHistory, targetMessageId, historyAttempt])

  // 持久化活跃 ID
  useEffect(() => {
    if (activeId) window.electronAPI.storage.setActive(activeId)
  }, [activeId])

  const activeProjectId = activeConversation?.projectId ?? (!activeId ? pendingProjectId : null)
  const activeProject = projects.find(project => project.id === activeProjectId) ?? null
  const activeConversationAgent = agents.find((agent) => agent.id === activeConversation?.agentProfileId) ?? null
  const activeIsLoading = activeId ? loadingConversationIds.includes(activeId) : false

  const isConversationLoading = useCallback(
    (conversationId: string | null | undefined) =>
      Boolean(conversationId && loadingConversationIdsRef.current.has(conversationId)),
    []
  )

  const markConversationLoading = useCallback((conversationId: string) => {
    loadingConversationIdsRef.current.add(conversationId)
    setLoadingConversationIds((prev) =>
      prev.includes(conversationId) ? prev : [...prev, conversationId]
    )
  }, [])

  const clearConversationLoading = useCallback((conversationId: string) => {
    loadingConversationIdsRef.current.delete(conversationId)
    setLoadingConversationIds((prev) => prev.filter((id) => id !== conversationId))
    // 生成完成：若用户当前没在看这个会话，则标记为未读（侧边栏显示圆点）
    if (conversationId !== activeId && conversationId !== visibleSideId.current && !unreadConversationIdsRef.current.has(conversationId)) {
      unreadConversationIdsRef.current.add(conversationId)
      setUnreadConversationIds((prev) => [...prev, conversationId])
    }
  }, [activeId])

  useEffect(() => window.electronAPI.onPrepareQuit(async () => {
    await new Promise(resolve => setTimeout(resolve, 0))
    for (const conversation of currentConversations.current.filter(item => item.loaded)) {
      await persistConversation({ ...conversation, messages: conversation.messages.map(message => message.isStreaming ? { ...message, isStreaming: false, isStopped: true } : message) })
    }
  }), [persistConversation])

  const resetAttachments = useCallback(() => {
    setKeepDocuments(false)
    setRagFiles([])
    ragFilesRef.current = []
    setRagContextId(uuidv4())
  }, [])

  // 新建对话
  const handleNew = useCallback(() => {
    requestAnimationFrame(() => composerRef.current?.focus())
    setPendingProjectId(null)
    setPendingKnowledgeBaseId(null)
    setPendingModel(undefined)
    setActiveId(null)
    setCurrentView('chat')
    resetAttachments()
    window.electronAPI.storage.setActive(null)
  }, [resetAttachments])

  // 切换对话
  const handleSelect = useCallback((id: string) => {
    setSearchJump(null)
    // 进入会话即视为已读，清除未读圆点
    if (unreadConversationIdsRef.current.has(id)) {
      unreadConversationIdsRef.current.delete(id)
      setUnreadConversationIds((prev) => prev.filter((v) => v !== id))
    }
    if (activeId !== id) resetAttachments()
    setActiveId(id)
    setCurrentView('chat')
  }, [activeId, resetAttachments])

  async function openTask(id: string) {
    try {
      const latest = await window.electronAPI.task.get(id)
      if (!latest) throw new Error('找不到任务记录。')
      const task = routeTask(latest, new Set(currentConversations.current.map(c => c.id)), true)
      const chatId = runChatId(task)
      const messageId = await syncTaskChat(chatId, [task], undefined, id)
      dismissedTaskChats.current.delete(chatId)
      handleSelect(chatId)
      setSearchJump({ messageId, requestId: Date.now() })
    } catch (error) {
      window.alert(error instanceof Error ? error.message : '无法打开任务，请重试。')
    }
  }

  async function removeTask(id: string) {
    if (!await window.electronAPI.task.delete(id)) return false
    removedTasks.current.add(id)
    setActiveTasks(current => current.filter(task => task.id !== id))
    setConversations(current => current.map(conv => {
      if (!conv.messages.some(message => message.task?.id === id)) return conv
      const messages = conv.messages.map(message => message.task?.id === id
        ? { ...message, task: undefined, content: message.task.result || '任务记录已删除。' } : message)
      const next = { ...conv, messages }
      void persistConversation(next)
      return next
    }))
    return true
  }

  // 删除对话
  const handleDelete = useCallback(
    async (id: string) => {
      if (isConversationLoading(id)) window.electronAPI.abortChat(id)
      try { await window.electronAPI.storage.delete(id) }
      catch (error) {
        window.alert(`删除对话失败，记录已保留：${error instanceof Error ? error.message : '请重试'}`)
        return
      }
      if (id.startsWith('task-')) dismissedTaskChats.current.add(id)
      savedSnapshots.current.delete(id)
      pendingConversationSaves.current.delete(id)
      setConversationSaveErrors(prev => { const next = { ...prev }; delete next[id]; return next })
      unreadConversationIdsRef.current.delete(id)
      setUnreadConversationIds((prev) => prev.filter((v) => v !== id))
      setOpenWorkspaces(prev => { const next = { ...prev }; delete next[id]; return next })
      setSideSessions(prev => Object.fromEntries(Object.entries(prev).filter(([parent, side]) =>
        parent !== id && side.id !== id)))
      setConversations((prev) => prev.filter((c) => c.id !== id))
      if (activeId === id) {
        const remaining = conversations.filter((c) => c.id !== id)
        const nextId = remaining.length > 0 ? remaining[0].id : null
        resetAttachments()
        setActiveId(nextId)
        if (nextId === null) window.electronAPI.storage.setActive(null)
      }
    },
    [activeId, conversations, resetAttachments, isConversationLoading]
  )

  const summarizeTitle = useCallback(async (id: string, prompt: Message) => {
    const title = await window.electronAPI.storage.summarizeTitle(id).catch(() => null)
    if (!title) return
    setConversations(prev => prev.map(conv => {
      if (conv.id !== id || conv.titleSource || !canSummarizeTitle(conv, prompt)) return conv
      const updated: Conversation = { ...conv, title, titleSource: 'ai' }
      void persistConversation(updated, true).catch(() => {})
      return updated
    }))
  }, [persistConversation])

  const handleRenameConversation = useCallback(async (id: string, title: string) => {
    const nextTitle = title.trim()
    if (!nextTitle) return

    const currentConversation = conversations.find((conv) => conv.id === id)
    if (!currentConversation) return

    const updatedConversation: Conversation = {
      ...currentConversation,
      title: nextTitle,
      titleSource: 'manual',
      updatedAt: Date.now(),
    }

    setConversations((prev) =>
      prev.map((conv) => {
        return conv.id === id ? updatedConversation : conv
      })
    )

    await window.electronAPI.storage.updateMeta({
      id: updatedConversation.id,
      title: updatedConversation.title,
      titleSource: updatedConversation.titleSource,
      modelSelection: updatedConversation.modelSelection,
      agentProfileId: updatedConversation.agentProfileId,
      knowledgeBaseId: updatedConversation.knowledgeBaseId,
      projectId: updatedConversation.projectId,
      createdAt: updatedConversation.createdAt,
      updatedAt: updatedConversation.updatedAt,
    })
  }, [conversations])

  const updateWechatBotConfig = useCallback((patch: Partial<WechatBotConfig>) => {
    const next = { ...draftWechatBotConfig, ...patch }
    setDraftWechatBotConfig(next)
    setModelSaveError('')
    if (settingsLoading.wechat || currentView !== 'settings') return
    if (wechatSaveTimer.current) clearTimeout(wechatSaveTimer.current)
    const version = ++wechatSaveVersion.current
    wechatSaveTimer.current = setTimeout(async () => {
      try {
        const saved = normalizeWechatBotConfig(await window.electronAPI.saveWechatBotSettings(next))
        if (version === wechatSaveVersion.current) {
          setDraftWechatBotConfig(saved)
        }
      } catch (error) {
        if (version === wechatSaveVersion.current) setModelSaveError(error instanceof Error ? error.message : '保存失败，请重试。')
      }
    }, 250)
  }, [draftWechatBotConfig, settingsLoading.wechat, currentView])

  const handleAddSkill = useCallback(() => {
    const nextSkill = createEmptySkill()
    setSkillEditorDraft(nextSkill)
    setSkillEditorMode('new')
    setSkillEditorSessionId(uuidv4())
    setActiveSkillId(nextSkill.id)
  }, [])

  const handleSelectSkill = useCallback((skill: SkillConfig) => {
    setActiveSkillId(skill.id)
    setSkillEditorDraft({ ...skill, keywords: [...skill.keywords] })
    setSkillEditorMode('edit')
    setSkillEditorSessionId(uuidv4())
  }, [])

  const handleToggleSkill = useCallback(async (skill: SkillConfig) => {
    const updated = { ...skill, enabled: !skill.enabled, updatedAt: Date.now() }
    const nextSkills = draftSkills.map(item => item.id === skill.id ? updated : item)
    setSkillEditorDraft(updated)
    try {
      const saved = await window.electronAPI.saveSkills(normalizeDraftSkills(nextSkills))
      setDraftSkills(saved)
      setSkillEditorDraft({ ...updated, keywords: [...updated.keywords] })
      setModelSaveError('')
    } catch (error) {
      setModelSaveError(error instanceof Error ? error.message : '技能保存失败，请重试。')
    }
  }, [draftSkills])

  const handleDeleteSkill = useCallback(async (skillId: string) => {
    if (skillEditorMode === 'new' && skillEditorDraft?.id === skillId) {
      setSkillEditorDraft(null)
      setSkillEditorMode(null)
      setSkillEditorSessionId(uuidv4())
      setActiveSkillId(draftSkills[0]?.id ?? null)
      return
    }

    const nextSkills = draftSkills.filter((skill) => skill.id !== skillId)
    const savedSkills = await window.electronAPI.saveSkills(normalizeDraftSkills(nextSkills))
    setDraftSkills(savedSkills)
    const nextActive = savedSkills[0] ?? null
    setActiveSkillId(nextActive?.id ?? null)
    setSkillEditorDraft(nextActive ? { ...nextActive, keywords: [...nextActive.keywords] } : null)
    setSkillEditorMode(nextActive ? 'edit' : null)
    setSkillEditorSessionId(uuidv4())
  }, [draftSkills, skillEditorDraft, skillEditorMode])

  const handleOpenSettings = useCallback((initialTab: SettingsTab = DEFAULT_SETTINGS_TAB) => {
    if (currentView !== 'settings') viewBeforeSettings.current = currentView
    loadedSettingsTabs.current.clear()
    setModelSaveError('')
    setSettingsSearch('')
    setSettingsTab(initialTab)
    setCurrentView('settings')
  }, [currentView])

  const handleCloseSettings = useCallback(async () => {
    await modelAutoSave.flush()
    if (modelAutoSave.pending()) { setSettingsTab('models'); return false }
    setCurrentView(viewBeforeSettings.current)
    return true
  }, [modelAutoSave])

  const readSkillEditorDraft = useCallback((): SkillConfig | null => {
    if (!skillEditorDraft) return null
    const form = skillFormRef.current
    if (!form) return skillEditorDraft
    const formData = new FormData(form)
    return {
      ...skillEditorDraft,
      name: String(formData.get('name') ?? skillEditorDraft.name),
      description: String(formData.get('description') ?? skillEditorDraft.description),
      systemPrompt: String(formData.get('systemPrompt') ?? skillEditorDraft.systemPrompt),
      keywords: parseSkillKeywords(String(formData.get('keywords') ?? '')),
      priority: Number(formData.get('priority') ?? skillEditorDraft.priority) || 0,
      preferredScene: 'auto',
      updatedAt: Date.now(),
    }
  }, [skillEditorDraft])

  const handleSaveSkills = useCallback(async () => {
    const currentDraft = readSkillEditorDraft()
    if (!currentDraft) return

    if (!currentDraft.name.trim() || !currentDraft.systemPrompt.trim()) return

    const duplicateName = draftSkills.find(
      (skill) =>
        skill.id !== currentDraft.id &&
        skill.name.trim() === currentDraft.name.trim(),
    )
    if (duplicateName) {
      setModelSaveError('技能名称不能重复。')
      return
    }
    setModelSaveError('')

    const skillsToSave =
      skillEditorMode === 'new'
        ? [currentDraft, ...draftSkills]
        : draftSkills.map((skill) =>
            skill.id === currentDraft.id ? currentDraft : skill,
          )
    const savedSkills = await window.electronAPI.saveSkills(normalizeDraftSkills(skillsToSave))
    setDraftSkills(savedSkills)
    const savedActive =
      savedSkills.find((skill) => skill.id === currentDraft.id) ?? savedSkills[0] ?? null
    setActiveSkillId(savedActive?.id ?? null)
    if (skillEditorMode === 'new') {
      setSkillEditorDraft(savedActive ? { ...savedActive, keywords: [...savedActive.keywords] } : null)
      setSkillEditorMode(savedActive ? 'edit' : null)
      setSkillEditorSessionId(uuidv4())
    }
  }, [draftSkills, readSkillEditorDraft, skillEditorMode])

  const selectedModel = activeConversation ? activeConversation.modelSelection : pendingModel
  const chooseConversationModel = useCallback((modelSelection: ConversationModel) => {
    if (!activeConversation) {
      setPendingModel(modelSelection)
      return
    }
    if (!activeConversation.loaded) return
    const updated = { ...activeConversation, modelSelection }
    setConversations(prev => prev.map(c => c.id === updated.id ? { ...c, modelSelection } : c))
    void persistConversation(updated, true).catch(() => {})
  }, [activeConversation, persistConversation])

  useEffect(() => {
    if (!activeConversation?.loaded || selectedModel || modelConfig === defaultModelConfig ||
        settingsLoading.models || settingsLoading.config || settingsLoadErrors.config) return
    const lastReply = [...activeConversation.messages].reverse().find(m => m.role === 'assistant' && m.modelInfo?.model && !m.task)
    const selection = restoreConversationModel(modelConfig, models, lastReply?.modelInfo?.model)
    if (selection) chooseConversationModel(selection)
  }, [activeConversation, selectedModel, modelConfig, models, settingsLoading, settingsLoadErrors, chooseConversationModel])

  const handleInlineUpdateModelThinking = useCallback(
    async (profileId: string, model: string, level: ThinkingLevel) => {
      const profile = modelConfig.onlineProfiles.find((item) => item.id === profileId)
      if (!profile) return
      const modelConfigs = { ...(profile.modelConfigs ?? {}) }
      if (level === 'auto') delete modelConfigs[model]
      else modelConfigs[model] = { ...modelConfigs[model], thinking: level }
      const nextConfig: ModelRouteConfig = {
        ...modelConfig,
        onlineProfiles: modelConfig.onlineProfiles.map(item => item.id === profileId ? { ...item, modelConfigs, updatedAt: Date.now() } : item),
      }
      try {
        const saved = normalizeModelConfig(await window.electronAPI.saveModelConfig(toSettingsPayload(nextConfig)))
        setModelConfig(saved)
        setDraftModelConfig(saved)
      } catch (error) {
        window.alert(`保存思考级别失败：${error instanceof Error ? error.message : '请重试'}`)
      }
    },
    [modelConfig]
  )

  const applyWechatBotStatus = useCallback((status: WechatBotStatus) => {
    if (status.status === 'bound') {
      setDraftWechatBotConfig(prev => ({
        ...prev, enabled: true, status: 'bound', token: status.token ?? prev.token,
        botId: status.botId, userId: status.userId, nickname: status.nickname,
      }))
    } else if (status.status === 'unbound') {
      setDraftWechatBotConfig(prev => ({
        ...prev, enabled: false, status: 'unbound', token: '', qrcode: '', qrContent: '',
        botId: undefined, userId: undefined, nickname: undefined, boundAt: undefined,
      }))
    }
  }, [])

  const selectableModels = models.filter(model => !/embed/i.test(model) && draftModelConfig.localEnabled !== false && !draftModelConfig.localDisabledModels?.includes(model))
  const activeOnlineProfile = draftModelConfig.onlineProfiles.find(item => item.id === draftModelConfig.activeOnlineProfileId) ?? null
  const onlineModelCandidates = activeOnlineProfile ? enabledProfileModels(activeOnlineProfile) : []
  const wechatModelOptions = useMemo<WechatModelOption[]>(
    () => [
      ...selectableModels.map((model) => ({
        value: JSON.stringify({ provider: 'ollama' as const, model }),
        label: `本地 Ollama · ${model}`,
        model,
        provider: 'ollama' as const,
      })),
      ...onlineModelCandidates.map((model) => ({
        value: JSON.stringify({ provider: 'openai-compatible' as const, model }),
        label: `在线模型 · ${model}`,
        model,
        provider: 'openai-compatible' as const,
      })),
    ],
    [onlineModelCandidates, selectableModels]
  )
  const selectedWechatModelValue = useMemo(() => {
    const provider = draftWechatBotConfig.chatProvider
    const model = draftWechatBotConfig.chatModel
    if (!provider || !model) return ''
    const matched = wechatModelOptions.find(
      (option) => option.provider === provider && option.model === model
    )
    return matched?.value ?? JSON.stringify({ provider, model })
  }, [draftWechatBotConfig.chatModel, draftWechatBotConfig.chatProvider, wechatModelOptions])
  const sortedDraftSkills = [...draftSkills].sort(
    (a, b) => b.priority - a.priority || b.updatedAt - a.updatedAt
  )
  const activeSkillDraft = skillEditorDraft

  const handlePickRagFiles = useCallback(async () => {
    setIsRagProcessing(true)
    setRagStatusText('正在选择文档...')

    try {
      const readiness = await window.electronAPI.checkCapability('document')
      if (readiness.status !== 'available') throw new Error(readiness.message)
      const uploaded = await window.electronAPI.rag.pickFiles()
      if (uploaded.length === 0) {
        setIsRagProcessing(false)
        setRagStatusText('')
        return
      }
      const images = uploaded.filter((item): item is ImageAttachment => 'dataUrl' in item)
      const documents = uploaded.filter((item): item is RagFileMeta => 'chunks' in item)
      if (images.length) {
        if (composerDraft.getSnapshot().imageAttachments.length + images.length > 6) throw new Error('每次最多添加 6 张图片，请减少选择。')
        composerDraft.update(draft => ({ ...draft, imageAttachments: [...draft.imageAttachments, ...images] }))
      }
      if (documents.length) setRagContextId(uuidv4())
      setRagFiles((prev) => {
        const merged = new Map(prev.map((file) => [file.path, file]))
        documents.forEach((file) => merged.set(file.path, file))
        const nextFiles = [...merged.values()].sort((a, b) => b.uploadedAt - a.uploadedAt)
        ragFilesRef.current = nextFiles
        return nextFiles
      })
      setIsRagProcessing(false)
      setRagStatusText('文档已解析，发送问题后由当前模型分析。')
    } catch (error) {
      const message = error instanceof Error ? error.message : '文档上传失败'
      setIsRagProcessing(false)
      setRagStatusText('')
      window.alert(message)
    }
  }, [composerDraft])

  const handleRemoveRagFile = useCallback(async (id: string) => {
    try {
      const removed = await window.electronAPI.rag.remove(id)
      if (removed) {
        if (ragFilesRef.current.every(file => file.id === id)) setKeepDocuments(false)
        setRagContextId(uuidv4())
        setRagFiles((prev) => {
          const nextFiles = prev.filter((file) => file.id !== id)
          ragFilesRef.current = nextFiles
          return nextFiles
        })
      }
    } catch (error) {
      console.error('移除文档失败', error)
    }
  }, [])

  const appendToStreamingMessage = useCallback((convId: string, msgId: string, text: string) => {
    if (!text) return
    setConversations((prev) =>
      prev.map((c) =>
        c.id === convId
          ? {
              ...c,
              messages: c.messages.map((m) =>
                m.id === msgId
                  ? { ...m, content: sanitizeAssistantContent(m.content + text) }
                  : m
              ),
            }
          : c
      )
    )
  }, [])

  const resetTokenBuffer = useCallback((convId: string) => {
    const pending = tokenFrames.current.get(convId)
    if (pending) cancelAnimationFrame(pending.frame)
    tokenFrames.current.delete(convId)
  }, [])

  const flushAllQueuedTokens = useCallback((convId: string, msgId: string) => {
    const pending = tokenFrames.current.get(convId)
    if (!pending) return
    resetTokenBuffer(convId)
    appendToStreamingMessage(convId, msgId, pending.text)
  }, [appendToStreamingMessage, resetTokenBuffer])

  const enqueueToken = useCallback((convId: string, msgId: string, token: string) => {
    if (!token) return
    const pending = tokenFrames.current.get(convId)
    if (pending) {
      pending.text += token
      return
    }
    // Show the leading chunk immediately and coalesce bursts until the next paint.
    appendToStreamingMessage(convId, msgId, token)
    const frame = requestAnimationFrame(() => flushAllQueuedTokens(convId, msgId))
    tokenFrames.current.set(convId, { frame, text: '' })
  }, [appendToStreamingMessage, flushAllQueuedTokens])

  // 中断请求
  const handleAbort = useCallback(() => {
    window.electronAPI.abortChat(activeId)
  }, [activeId])

  const buildKnowledgeOptions = useCallback((agent: AgentProfile | null | undefined) => {
    if (agent) {
      return {
        kbIds: agent.knowledge.defaultKbIds,
        ragOnly: agent.knowledge.ragOnly,
        minScore: agent.knowledge.minScore,
        topK: agent.knowledge.topK,
        fallbackToChat: agent.knowledge.fallbackToChat,
        citationRequired: agent.knowledge.citationRequired,
      }
    }

    return {}
  }, [])

  const handleCopyMessage = useCallback((message: Message) => navigator.clipboard.writeText(message.content || ''), [])

  const toggleBookmark = useCallback((messageId: string) => {
    setConversations(prev => prev.map(conv => {
      if (conv.id !== activeId) return conv
      const updated = {
        ...conv,
        messages: conv.messages.map(message => message.id === messageId
          ? { ...message, bookmarked: !message.bookmarked }
          : message),
      }
      persistConversation(updated)
      return updated
    }))
  }, [activeId, persistConversation])

  const handleEditUserMessage = useCallback(
    async (messageId: string, content: string) => {
      if (!activeId || isConversationLoading(activeId)) return false
      const convId = activeId
      const targetConv = conversations.find((c) => c.id === convId)
      if (!targetConv) return

      // 找到被编辑的 user 消息位置
      const userIndex = targetConv.messages.findIndex((m) => m.id === messageId)
      if (userIndex < 0) return

      // 更新消息内容
      const refreshTitle = content !== targetConv.messages[userIndex].content &&
        canSummarizeTitle(targetConv, targetConv.messages[userIndex])
      const titleChange = refreshTitle ? { title: generateTitle(content), titleSource: undefined } : {}

      // 截断到这条 user 消息（保留之前的上下文），删掉之后的所有回复
      const baseMessages = targetConv.messages.slice(0, userIndex)
      const editedUserMsg: Message = {
        ...targetConv.messages[userIndex],
        content,
      }

      // 较早的消息内容未改时不重新生成，最后一条用户消息允许直接重发
      if (editedUserMsg.content === targetConv.messages[userIndex].content &&
          targetConv.messages.slice(userIndex + 1).some((m) => m.role === 'user')) {
        setConversations((prev) =>
          prev.map((c) =>
            c.id === convId
              ? { ...c, messages: c.messages.map((m) => (m.id === messageId ? { ...m, content } : m)), updatedAt: Date.now() }
              : c
          )
        )
        return
      }

      const previousReply = targetConv.messages[userIndex + 1]
      if (previousReply && hasRecordedActions(previousReply) && !await confirm({
        title: '重新提交修改后的请求？', message: '原回复包含工具操作，编辑不会撤销这些操作。新请求可能再次执行工具。',
        confirmText: '重新提交', cancelText: '取消',
      })) return false
      if (isConversationLoading(convId)) return false
      // 创建新的流式 AI 回复
      const aiMsgId = uuidv4()
      const responseStartedAt = Date.now()
      editedUserMsg.createdAt = responseStartedAt
      const targetRagContextId = editedUserMsg.ragContextId
      const nextAiMsg: Message = {
        versions: previousVersions(targetConv.messages[userIndex].content, previousReply),
        id: aiMsgId,
        createdAt: responseStartedAt,
        role: 'assistant',
        answerView: answerView(editedUserMsg.content),
        content: '',
        isStreaming: true,
        toolCalls: [],
        toolResults: [],
        ragContextId: targetRagContextId,
      }

      resetTokenBuffer(convId)
      streamingMsgIdRef.current[convId] = aiMsgId

      const updatedMessages = [...baseMessages, editedUserMsg, nextAiMsg]
      setConversations((prev) =>
        prev.map((c) =>
          c.id === convId
            ? { ...c, ...titleChange, messages: updatedMessages, updatedAt: Date.now() }
            : c
        )
      )

      markConversationLoading(convId)

      // 构建历史（截断到 user 消息之前）
      const history = modelHistory(baseMessages, targetRagContextId)

      const removeToken = window.electronAPI.onToken(({ conversationId, token, isFirstToken, elapsedMs }) => {
        if (conversationId !== convId) return
        if (streamingMsgIdRef.current[convId] !== aiMsgId) return
        enqueueToken(convId, aiMsgId, token)
        if (isFirstToken && elapsedMs !== undefined) {
          setConversations((prev) =>
            prev.map((c) =>
              c.id === convId
                ? { ...c, messages: c.messages.map((m) => (m.id === aiMsgId ? { ...m, firstTokenMs: elapsedMs } : m)) }
                : c
            )
          )
        }
      })

      const removeToolCall = window.electronAPI.onToolCall(({ conversationId, toolName, input }) => {
        if (conversationId !== convId) return
        if (streamingMsgIdRef.current[convId] !== aiMsgId) return
        setConversations((prev) =>
          prev.map((c) =>
            c.id === convId
              ? { ...c, messages: c.messages.map((m) => (m.id === aiMsgId ? recordToolCall(m, toolName, input) : m)) }
              : c
          )
        )
      })

      const removeToolResult = window.electronAPI.onToolResult(({ conversationId, toolName, result, fileChanges }) => {
        if (conversationId !== convId) return
        if (streamingMsgIdRef.current[convId] !== aiMsgId) return
        setConversations((prev) =>
          prev.map((c) =>
            c.id === convId
              ? { ...c, messages: c.messages.map((m) => (m.id === aiMsgId ? { ...m, toolResults: [...(m.toolResults ?? []), { toolName, result }], fileChanges: fileChanges ?? m.fileChanges } : m)) }
              : c
          )
        )
      })

      const removeModelInfo = window.electronAPI.onModelInfo(({ conversationId, modelInfo }) => {
        if (conversationId !== convId) return
        if (streamingMsgIdRef.current[convId] !== aiMsgId) return
        setConversations((prev) =>
          prev.map((c) =>
            c.id === convId
              ? { ...c, messages: c.messages.map((m) => (m.id === aiMsgId ? { ...m, modelInfo } : m)) }
              : c
          )
        )
      })

      const removeAttachments = window.electronAPI.onAttachments(({ conversationId, attachments, stage }) => {
        if (conversationId !== convId) return
        const targetMsgId = stage === 'user-message' ? editedUserMsg.id : aiMsgId
        if (stage !== 'user-message' && streamingMsgIdRef.current[convId] !== aiMsgId) return
        setConversations((prev) => {
          const next = prev.map((c) =>
            c.id === convId ? { ...c, messages: c.messages.map((m) => (m.id === targetMsgId ? { ...m, attachments } : m)) } : c
          )
          if (stage === 'user-message') {
            const updated = next.find((c) => c.id === convId)
            if (updated) void persistConversation(updated)
          }
          return next
        })
      })

      let finalized = false
      const finalize = (errorUpdate?: Partial<Message>) => {
        if (finalized) return
        finalized = true
        flushAllQueuedTokens(convId, aiMsgId)
        const durationMs = Math.max(0, Date.now() - responseStartedAt)
        setConversations(prev => prev.map(c => {
          if (c.id !== convId) return c
          const updated = finishReply(c, aiMsgId, { durationMs, ...errorUpdate })
          if (!updated) return c
          void persistConversation(updated)
          return updated
        }))
        clearConversationLoading(convId)
        cleanup()
      }

      const removeDone = window.electronAPI.onDone(({ conversationId, status, checkpoint }) => {
        if (conversationId !== convId) return
        finalize({ isStopped: status === 'aborted', checkpoint })
        if (refreshTitle && status === 'done') void summarizeTitle(convId, editedUserMsg)
      })

      const removeError = window.electronAPI.onError(event =>
        event.conversationId === convId ? finalize(failedReplyUpdate(event)) : undefined
      )

      const cleanup = () => {
        removeToken()
        removeToolCall()
        removeToolResult()
        removeModelInfo()
        removeAttachments()
        removeDone()
        removeError()
        resetTokenBuffer(convId)
        streamingMsgIdRef.current[convId] = null
      }

      const failSend = (error: unknown) => {
        finalize({ content: `错误：${error instanceof Error ? error.message : '发送失败'}`, isError: true })
      }
      try {
        const earlier = targetConv.historyBefore ? await readEarlierMessages(targetConv) : []
        history.unshift(...modelHistory(earlier, targetRagContextId))
        await persistConversation({ ...targetConv, ...titleChange, messages: updatedMessages })
        const activeAgent = targetConv.agentProfileId ? agents.find((a) => a.id === targetConv.agentProfileId) : null
        // chat:send 会等整轮回复结束。请求发出后即可退出编辑，回复仍由上面的监听器处理。
        void window.electronAPI.sendMessage(
          history,
          content,
          convId,
          Boolean(activeAgent?.models.forceAgent),
          editedUserMsg.documentAttachments?.map(file => file.id) ?? [],
          editedUserMsg.attachments ?? [],
          buildKnowledgeOptions(activeAgent ?? null),
        ).catch(failSend)
      } catch (error) {
        failSend(error)
        return false
      }
    },
    [confirm, activeId, conversations, agents, persistConversation, summarizeTitle, isConversationLoading, markConversationLoading, clearConversationLoading, enqueueToken, flushAllQueuedTokens, resetTokenBuffer, readEarlierMessages, buildKnowledgeOptions]
  )

  const handleRegenerateMessage = useCallback(
    async (messageId: string) => {
      if (!activeId || isConversationLoading(activeId) || isRagProcessing) return

      const convId = activeId
      let targetConv = currentConversations.current.find((c) => c.id === convId)
      if (!targetConv) return

      let aiIndex = targetConv.messages.findIndex(m => m.id === messageId && m.role === 'assistant')
      if (aiIndex < 0) return

      let preceding = targetConv.messages.slice(0, aiIndex)
      let includesEarlierHistory = false
      if (targetConv.historyBefore && !preceding.some(m => m.role === 'user')) {
        // A paginated conversation may load a reply before its prompt.
        try {
          const earlier = await readEarlierMessages(targetConv)
          const current = currentConversations.current.find(c => c.id === convId)
          if (!current || isConversationLoading(convId)) return
          targetConv = current
          aiIndex = targetConv.messages.findIndex(m => m.id === messageId)
          if (aiIndex < 0) return
          preceding = [...earlier, ...preceding]
          includesEarlierHistory = true
        } catch (error) {
          window.alert(`读取原消息失败：${error instanceof Error ? error.message : '请重试'}`)
          return
        }
      }

      let userIndex = preceding.length - 1
      while (userIndex >= 0 && preceding[userIndex].role !== 'user') userIndex--
      if (userIndex < 0) {
        window.alert('未找到这条回复对应的原消息。')
        return
      }

      const originalPrompt = preceding[userIndex]
      const targetReply = targetConv.messages[aiIndex]
      const targetRagContextId = targetReply.ragContextId
      const retryContext = interruptedReplyContext(targetReply, hasRecordedActions(targetReply))
      // Replace the final prompt/reply pair in place; append a retry of an older turn.
      const replaceLast = retryContext === undefined && aiIndex === targetConv.messages.length - 1
        && targetConv.messages[aiIndex - 1]?.id === originalPrompt.id
      const userMsg = replaceLast ? originalPrompt : { ...originalPrompt, id: uuidv4(), bookmarked: undefined }
      const baseMessages = replaceLast ? targetConv.messages.slice(0, aiIndex) : [...targetConv.messages, userMsg]
      const history = modelHistory(preceding.slice(0, userIndex), targetRagContextId)

      const aiMsgId = uuidv4()
      const responseStartedAt = Date.now()
      const nextAiMsg: Message = {
        versions: replaceLast ? previousVersions(originalPrompt.content, targetReply) : undefined,
        id: aiMsgId,
        createdAt: responseStartedAt,
        role: 'assistant',
        answerView: answerView(originalPrompt.content),
        content: '',
        isStreaming: true,
        toolCalls: [],
        toolResults: [],
        ragContextId: targetRagContextId,
      }

      resetTokenBuffer(convId)
      streamingMsgIdRef.current[convId] = aiMsgId
      setConversations((prev) =>
        prev.map((c) =>
          c.id === convId
            ? {
                ...c,
                messages: [...baseMessages, nextAiMsg],
                updatedAt: Date.now(),
              }
            : c
        )
      )

      markConversationLoading(convId)

      const removeToken = window.electronAPI.onToken(({ conversationId, token, isFirstToken, elapsedMs }) => {
        if (conversationId !== convId) return
        if (streamingMsgIdRef.current[convId] !== aiMsgId) return
        enqueueToken(convId, aiMsgId, token)
        if (isFirstToken && elapsedMs !== undefined) {
          setConversations((prev) =>
            prev.map((c) =>
              c.id === convId
                ? {
                    ...c,
                    messages: c.messages.map((m) =>
                      m.id === aiMsgId ? { ...m, firstTokenMs: elapsedMs } : m
                    ),
                  }
                : c
            )
          )
        }
      })

      const removeToolCall = window.electronAPI.onToolCall(({ conversationId, toolName, input }) => {
        if (conversationId !== convId) return
        if (streamingMsgIdRef.current[convId] !== aiMsgId) return
        setConversations((prev) =>
          prev.map((c) =>
            c.id === convId
              ? {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.id === aiMsgId
                      ? recordToolCall(m, toolName, input)
                      : m
                  ),
                }
              : c
          )
        )
      })

      const removeToolResult = window.electronAPI.onToolResult(({ conversationId, toolName, result, fileChanges }) => {
        if (conversationId !== convId) return
        if (streamingMsgIdRef.current[convId] !== aiMsgId) return
        setConversations((prev) =>
          prev.map((c) =>
            c.id === convId
              ? {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.id === aiMsgId
                      ? { ...m, toolResults: [...(m.toolResults ?? []), { toolName, result }], fileChanges: fileChanges ?? m.fileChanges }
                      : m
                  ),
                }
              : c
          )
        )
      })

      const removeModelInfo = window.electronAPI.onModelInfo(({ conversationId, modelInfo }) => {
        if (conversationId !== convId) return
        if (streamingMsgIdRef.current[convId] !== aiMsgId) return
        setConversations((prev) =>
          prev.map((c) =>
            c.id === convId
              ? {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.id === aiMsgId ? { ...m, modelInfo } : m
                  ),
                }
              : c
          )
        )
      })

      const removeAttachments = window.electronAPI.onAttachments(({ conversationId, attachments, stage }) => {
        if (conversationId !== convId) return
        const targetMsgId = stage === 'user-message' ? (userMsg?.id ?? aiMsgId) : aiMsgId
        if (stage !== 'user-message' && streamingMsgIdRef.current[convId] !== aiMsgId) return
        setConversations((prev) => {
          const next = prev.map((c) =>
            c.id === convId
              ? { ...c, messages: c.messages.map((m) => m.id === targetMsgId ? { ...m, attachments } : m) }
              : c
          )
          if (stage === 'user-message') {
            const updated = next.find(c => c.id === convId)
            if (updated) void persistConversation(updated)
          }
          return next
        })
      })

      let finalized = false
      const finalize = (errorUpdate?: Partial<Message>) => {
        if (finalized) return
        finalized = true
        flushAllQueuedTokens(convId, aiMsgId)
        const durationMs = Math.max(0, Date.now() - responseStartedAt)
        setConversations(prev => prev.map(c => {
          if (c.id !== convId) return c
          const updated = finishReply(c, aiMsgId, { durationMs, ...errorUpdate })
          if (!updated) return c
          void persistConversation(updated)
          return updated
        }))
        clearConversationLoading(convId)
        cleanup()
      }

      const removeDone = window.electronAPI.onDone(({ conversationId, status, checkpoint }) => {
        if (conversationId !== convId) return
        finalize({ isStopped: status === 'aborted', checkpoint })
      })
      const removeError = window.electronAPI.onError(event =>
        event.conversationId === convId
          ? finalize(failedReplyUpdate(event))
          : undefined
      )

      const cleanup = () => {
        removeToken()
        removeToolCall()
        removeToolResult()
        removeModelInfo()
        removeAttachments()
        removeDone()
        removeError()
        resetTokenBuffer(convId)
        streamingMsgIdRef.current[convId] = null
      }

      try {
        const earlier = targetConv.historyBefore && !includesEarlierHistory ? await readEarlierMessages(targetConv) : []
        history.unshift(...modelHistory(earlier, targetRagContextId))
        await persistConversation({ ...targetConv, messages: [...baseMessages, nextAiMsg] })
        await window.electronAPI.sendMessage(
          history,
          userMsg.content,
          convId,
          // 仅在显式开启 forceAgent 时强制走 Agent，避免简单问答因智能体类型被误送入工具链路。
          Boolean(activeConversationAgent?.models.forceAgent),
          userMsg.documentAttachments?.map(file => file.id) ?? [],
          userMsg.attachments ?? [],
          buildKnowledgeOptions(activeConversationAgent),
          retryContext,
        )
      } catch (error) {
        finalize({
          content: `错误：${error instanceof Error ? error.message : '发送失败'}`,
          isError: true,
        })
      }
    },
    [activeConversationAgent, buildKnowledgeOptions, isRagProcessing, activeId, persistConversation, enqueueToken, flushAllQueuedTokens, resetTokenBuffer, isConversationLoading, markConversationLoading, clearConversationLoading]
  )

  // 发送消息
  const handleSend = useCallback(
    async (
      text: string,
      attachments: ImageAttachment[] = [],
      documentAttachments: RagFileMeta[] = [],
      skillId?: string,
      sideTarget?: Conversation,
      schedule?: Plan,
      background?: { selection?: ConversationModel }
    ) => {
      if (!sideTarget && isRagProcessing) return

      let convId = sideTarget?.id ?? activeId
      if (convId && isConversationLoading(convId)) return
      let targetConv = sideTarget ?? conversations.find((c) => c.id === convId)
      if (!convId) {
        const conv = { ...createConversation(null), modelSelection: pendingModel ?? defaultConversationModel(modelConfig), projectId: pendingProjectId, knowledgeBaseId: pendingKnowledgeBaseId }
        targetConv = conv
        // Keep an existing side conversation attached when the main draft gets its ID.
        setSideSessions(prev => {
          if (!prev[workspaceKey]) return prev
          const { [workspaceKey]: session, ...rest } = prev
          return { ...rest, [conv.id]: session }
        })
        setOpenWorkspaces(prev => {
          const { [workspaceKey]: open, ...rest } = prev
          return open ? { ...rest, [conv.id]: true } : rest
        })
        setConversations((prev) => [conv, ...prev])
        setPendingModel(undefined)
        setActiveId(conv.id)
        setPendingKnowledgeBaseId(null)
        convId = conv.id
      }

      if (!convId || !targetConv?.loaded) return

      if (schedule) {
        markConversationLoading(convId)
        const user = createMessage('user', text)
        // A previous scheduled run may have finished while confirmation was open.
        const source = currentConversations.current.find(c => c.id === convId) ?? targetConv
        const pending = {
          ...source, title: source.messages.length ? source.title : schedule.name,
          messages: [...source.messages, user], updatedAt: Date.now(),
        }
        setConversations(prev => prev.map(c => c.id === convId ? pending : c))
        let reply: Message
        try {
          // Commit the destination before arming a plan, including in a new chat.
          await persistConversation(pending)
          const [item] = await window.electronAPI.automation.change({
            action: 'save', plan: schedule, conversationId: convId,
          })
          const next = new Date(item.next).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short', hour12: false })
          reply = createMessage('assistant', '已创建定时任务「' + item.name + '」。' + scheduleTime(item) +
            '（本机时间）执行，结果发回本会话。\n\n下次运行：' + next + '。请保持 Sage 运行，可最小化到托盘。可在「定时任务」编辑或暂停。')
        } catch (error) {
          reply = {
            ...createMessage('assistant', '定时任务创建失败：' + (error instanceof Error ? error.message : '请重试')),
            isError: true,
          }
        } finally {
          clearConversationLoading(convId)
        }
        setConversations(prev => prev.map(c => {
          if (c.id !== convId) return c
          const updated = { ...c, messages: [...c.messages, reply], updatedAt: Date.now() }
          void persistConversation(updated)
          return updated
        }))
        return !reply.isError
      }

      const knowledge = buildKnowledgeOptions(agents.find(agent => agent.id === targetConv.agentProfileId))
      if (!sideTarget && (background || shouldStartBackgroundTask(text, {
        projectId: targetConv.projectId,
        hasAttachments: Boolean(attachments.length || documentAttachments.length || ragFilesRef.current.length),
        hasKnowledge: Boolean(targetConv.knowledgeBaseId || knowledge.ragOnly || knowledge.kbIds?.length),
      }))) {
        markConversationLoading(convId)
        const userMsg = createMessage('user', text, attachments, documentAttachments)
        const isFirstMsg = targetConv.messages.length === 0
        const newTitle = isFirstMsg ? generateTitle(text) : targetConv.title

        const taskStartedAt = Date.now()
        try {
          // The manual form retains its draft if submission fails. Persist only
          // its destination until creation succeeds, avoiding a phantom prompt.
          await persistConversation(background ? targetConv :
            { ...targetConv, title: newTitle, messages: [...targetConv.messages, userMsg] })
          if (!attachments.length && !documentAttachments.length && !skillId &&
              (background?.selection ?? targetConv.modelSelection ?? defaultConversationModel(modelConfig))?.provider === 'ollama')
            markAuthored(userMsg.id)
          const taskId = await window.electronAPI.task.create(text, targetConv.agentProfileId, 'chat', convId, background?.selection)
          // A failed snapshot read must not prompt the user to submit a second run.
          const task = (await window.electronAPI.task.get(taskId).catch(() => null)) ??
            { ...createPendingTaskSnapshot(taskId, text), conversationId: convId, updatedAt: taskStartedAt }
          const taskMessage: Message = {
            id: uuidv4(),
            createdAt: Date.now(),
            role: 'assistant',
            answerView: answerView(text),
            content: getTaskMessageContent(task),
            task,
            modelInfo: TASK_MODEL_INFO,
          }
          const updatedConversation: Conversation = {
            ...targetConv,
            title: newTitle,
            messages: [...targetConv.messages, userMsg, taskMessage],
            updatedAt: Date.now(),
          }

          setConversations((prev) => prev.map((conversation) =>
            conversation.id === convId ? updatedConversation : conversation
          ))
          persistConversation(updatedConversation)
          if (isFirstMsg) void summarizeTitle(convId, userMsg)
        } catch (error) {
          if (background) throw error
          const errorText = error instanceof Error ? error.message : '任务创建失败'
          const errorMessage: Message = {
            id: uuidv4(),
            createdAt: Date.now(),
            role: 'assistant',
            content: `错误：${errorText}`,
            isError: true,
            durationMs: Math.max(0, Date.now() - taskStartedAt),
            modelInfo: TASK_MODEL_INFO,
          }
          const updatedConversation: Conversation = {
            ...targetConv,
            title: newTitle,
            messages: [...targetConv.messages, userMsg, errorMessage],
            updatedAt: Date.now(),
          }

          setConversations((prev) => prev.map((conversation) =>
            conversation.id === convId ? updatedConversation : conversation
          ))
          persistConversation(updatedConversation)
        } finally {
          clearConversationLoading(convId)
        }

        return true
      }

      const currentRagFiles = sideTarget ? [] : ragFilesRef.current
      const activeRagContextId = currentRagFiles.length > 0 ? ragContextId : undefined
      const userMsg: Message = {
        ...createMessage('user', text, attachments, documentAttachments),
        ragContextId: activeRagContextId,
      }
      const aiMsgId = uuidv4()
      const responseStartedAt = Date.now()
      const aiMsg: Message = {
        id: aiMsgId,
        createdAt: responseStartedAt,
        role: 'assistant',
        answerView: answerView(text),
        content: '',
        isStreaming: true,
        toolCalls: [],
        toolResults: [],
        ragContextId: activeRagContextId,
      }

      resetTokenBuffer(convId)
      streamingMsgIdRef.current[convId] = aiMsgId

      const isFirstMsg = (targetConv?.messages.length ?? 0) === 0
      const newTitle = isFirstMsg ? generateTitle(text) : (targetConv?.title ?? '新对话')

      setConversations((prev) =>
        prev.map((c) =>
          c.id === convId
            ? {
                ...c,
                title: newTitle,
                messages: [...c.messages, userMsg, aiMsg],
                updatedAt: Date.now(),
              }
            : c
        )
      )

      markConversationLoading(convId)

      const history = modelHistory(targetConv.messages, activeRagContextId)

      const removeToken = window.electronAPI.onToken(({ conversationId, token, isFirstToken, elapsedMs }) => {
        if (conversationId !== convId) return
        if (streamingMsgIdRef.current[convId] !== aiMsgId) return
        enqueueToken(convId, aiMsgId, token)
        if (isFirstToken && elapsedMs !== undefined) {
          setConversations((prev) =>
            prev.map((c) =>
              c.id === convId
                ? {
                    ...c,
                    messages: c.messages.map((m) =>
                      m.id === aiMsgId ? { ...m, firstTokenMs: elapsedMs } : m
                    ),
                  }
                : c
            )
          )
        }
      })

      const removeToolCall = window.electronAPI.onToolCall(({ conversationId, toolName, input }) => {
        if (conversationId !== convId) return
        if (streamingMsgIdRef.current[convId] !== aiMsgId) return
        setConversations((prev) =>
          prev.map((c) =>
            c.id === convId
              ? {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.id === aiMsgId
                      ? recordToolCall(m, toolName, input)
                      : m
                  ),
                }
              : c
          )
        )
      })

      const removeToolResult = window.electronAPI.onToolResult(({ conversationId, toolName, result, fileChanges }) => {
        if (conversationId !== convId) return
        if (streamingMsgIdRef.current[convId] !== aiMsgId) return
        setConversations((prev) =>
          prev.map((c) =>
            c.id === convId
              ? {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.id === aiMsgId
                      ? { ...m, toolResults: [...(m.toolResults ?? []), { toolName, result }], fileChanges: fileChanges ?? m.fileChanges }
                      : m
                  ),
                }
              : c
          )
        )
      })

      const removeModelInfo = window.electronAPI.onModelInfo(({ conversationId, modelInfo }) => {
        if (conversationId !== convId) return
        if (streamingMsgIdRef.current[convId] !== aiMsgId) return
        setConversations((prev) =>
          prev.map((c) =>
            c.id === convId
              ? {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.id === aiMsgId ? { ...m, modelInfo } : m
                  ),
                }
              : c
          )
        )
      })

      const removeAttachments = window.electronAPI.onAttachments(({ conversationId, attachments, stage }) => {
        if (conversationId !== convId) return
        const targetMsgId = stage === 'user-message' ? (userMsg?.id ?? aiMsgId) : aiMsgId
        if (stage !== 'user-message' && streamingMsgIdRef.current[convId] !== aiMsgId) return
        setConversations((prev) => {
          const next = prev.map((c) =>
            c.id === convId
              ? { ...c, messages: c.messages.map((m) => m.id === targetMsgId ? { ...m, attachments } : m) }
              : c
          )
          if (stage === 'user-message') {
            const updated = next.find(c => c.id === convId)
            if (updated) void persistConversation(updated)
          }
          return next
        })
      })

      let finalized = false
      const finalize = (errorUpdate?: Partial<Message>) => {
        if (finalized) return
        finalized = true
        flushAllQueuedTokens(convId, aiMsgId)
        const durationMs = Math.max(0, Date.now() - responseStartedAt)
        setConversations(prev => prev.map(c => {
          if (c.id !== convId) return c
          const updated = finishReply(c, aiMsgId, { durationMs, ...errorUpdate })
          if (!updated) return c
          void persistConversation(updated)
          return updated
        }))
        clearConversationLoading(convId)
        cleanup()
      }

      const removeDone = window.electronAPI.onDone(({ conversationId, status, checkpoint }) => {
        if (conversationId !== convId) return
        if (isFirstMsg && status === 'done') void summarizeTitle(convId, userMsg)
        if (!sideTarget && shouldReleaseDocuments(status, checkpoint, keepDocuments, documentAttachments, ragFilesRef.current)) resetAttachments()
        finalize({ isStopped: status === 'aborted', checkpoint })
      })

      const removeError = window.electronAPI.onError(event =>
        event.conversationId === convId
          ? finalize(failedReplyUpdate(event))
          : undefined
      )

      const cleanup = () => {
        removeToken()
        removeToolCall()
        removeToolResult()
        removeModelInfo()
        removeAttachments()
        removeDone()
        removeError()
        resetTokenBuffer(convId)
        streamingMsgIdRef.current[convId] = null
      }

      try {
        // Commit the agent binding before main resolves permissions, including
        // the first message of a newly created conversation.
        const earlier = targetConv.historyBefore ? await readEarlierMessages(targetConv) : []
        history.unshift(...modelHistory(earlier, activeRagContextId))
        await persistConversation({ ...targetConv, title: newTitle, messages: [...targetConv.messages, userMsg] })
        const reply = window.electronAPI.sendMessage(
          history,
          text,
          convId,
          Boolean(
            (targetConv?.agentProfileId
              ? agents.find((agent) => agent.id === targetConv?.agentProfileId)
              : null)?.models.forceAgent
          ),
          documentAttachments.map((file) => file.id),
          userMsg.attachments ?? [],
          knowledge,
          undefined,
          skillId,
        )
        await reply
      } catch (error) {
        finalize({
          content: `错误：${error instanceof Error ? error.message : '发送失败'}`,
          isError: true,
        })
      }
    },
    [workspaceKey, pendingModel, modelConfig, keepDocuments, resetAttachments, agents, buildKnowledgeOptions, isRagProcessing, activeId, conversations, ragContextId, pendingProjectId, pendingKnowledgeBaseId, persistConversation, summarizeTitle, enqueueToken, flushAllQueuedTokens, resetTokenBuffer, isConversationLoading, markConversationLoading, clearConversationLoading]
  )

  const selectProject = async (id: string | null) => {
    setPendingModel(undefined)
    setPendingProjectId(id); setActiveId(null); setCurrentView('chat')
    resetAttachments(); await window.electronAPI.storage.setActive(null)
  }
  const openProject = () => setShowCreateProject(true)
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && !event.isComposing) {
        if (document.querySelector('[aria-modal="true"], dialog[open]')) return
        event.preventDefault(); setShowSearch(true)
      }
    }
    document.addEventListener('keydown', shortcut)
    return () => document.removeEventListener('keydown', shortcut)
  }, [])

  const [previewTarget, setPreviewTarget] = useState<{ conversationId: typeof activeId; filePath: string; source?: boolean; requestId: number } | null>(null)
  useEffect(() => setPreviewTarget(null), [activeId])
  const [uiRequest, setUIRequest] = useState<({ conversationId: typeof activeId } & UIRequest) | null>(null)
  useEffect(() => setUIRequest(null), [activeId])
  const previewTrigger = useRef<HTMLElement | null>(null)
  const showUI = useCallback((request: UIRequest) => {
    previewTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setPreviewTarget(null)
    setUIRequest({ conversationId: activeId, ...request })
    setWorkbenchOpen(true)
  }, [activeId, setWorkbenchOpen])
  const uiHost = React.useMemo(() => ({
    open: (surface: Surface) => showUI({ surface }),
    source: (url: string) => showUI({ url }),
    save(surface: Surface, fields: Fields) {
      setConversations(previous => previous.map(conv => {
        if (conv.id !== activeId) return conv
        const index = conv.messages.findIndex(m => m.id === surface.messageId)
        const message = conv.messages[index]
        if (!message || message.isStreaming || message.role !== 'assistant') return conv
        const messages = conv.messages.slice()
        messages[index] = { ...message, openUIState: { ...message.openUIState, [surface.key]: fields } }
        const updated = { ...conv, messages }
        void persistConversation(updated).catch(() => {})
        return updated
      }))
    },
  }), [activeId, persistConversation, showUI])
  const handlePreviewFile = (change: PreviewTarget) => {
    setUIRequest(null)
    previewTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setWorkbenchOpen(true)
    setPreviewTarget({ conversationId: activeId, filePath: change.filePath, source: change.source, requestId: Date.now() })
  }
  const side = sideSessions[workspaceKey]
  const sideConversation = side?.id ? conversations.find(c => c.id === side.id) : undefined
  const [chatTabActive, setChatTabActive] = useState(false)
  const visibleId = currentView === 'chat' && chatTabActive && workbenchOpen ? side?.id : undefined
  useEffect(() => {
    visibleSideId.current = visibleId
    if (visibleId && unreadConversationIdsRef.current.delete(visibleId)) {
      setUnreadConversationIds(prev => prev.filter(id => id !== visibleId))
    }
  }, [visibleId])
  const updateSide = (session: SideSession) => {
    setSideSessions(prev => ({ ...prev, [workspaceKey]: session }))
  }
  const openSide = (quote?: string, resume = false) => {
    // A fresh selection starts a new thread after closing a sent chat, unless a draft is pending.
    const draft = side?.store.getSnapshot()
    const startNew = !resume && side?.id && !side.open && !draft?.input && !draft?.quotes?.length &&
      !draft?.imageAttachments.length && !draft?.selectedSkills.length
    const session = !side || startNew ? { store: createComposerDraft(), focus: 0 } : side
    if (quote) session.store.update(draft => ({
      ...draft, quotes: [...(draft.quotes ?? []), quote],
    }))
    setPreviewTarget(null)
    setUIRequest(null)
    setWorkbenchOpen(true)
    updateSide({ ...session, open: true, focus: session.focus + 1 })
  }
  const sideModel = sideConversation?.modelSelection ?? side?.model ?? selectedModel
  const chooseSideModel = (model: ConversationModel) => {
    if (!side) return
    if (!sideConversation) return updateSide({ ...side, model })
    const updated = { ...sideConversation, modelSelection: model }
    setConversations(prev => prev.map(c => c.id === updated.id ? updated : c))
    void persistConversation(updated, true).catch(() => {})
  }
  const sendSide = (text: string, images: ImageAttachment[], documents: RagFileMeta[], skillId?: string, schedule?: Plan) => {
    if (!side || isConversationLoading(side.id)) return
    const target = sideConversation ?? {
      ...createConversation(activeConversation?.agentProfileId ?? null),
      modelSelection: sideModel ?? defaultConversationModel(modelConfig),
      projectId: activeProjectId,
      knowledgeBaseId: activeConversation ? activeConversation.knowledgeBaseId : pendingKnowledgeBaseId,
    }
    if (!sideConversation) {
      setConversations(prev => [target, ...prev])
      updateSide({ ...side, id: target.id })
    }
    return handleSend(text, images, documents, skillId, target, schedule)
  }
  const quoteSelection = (text: string, inSide: boolean) => {
    if (inSide) openSide(text)
    else appendBlockDraft(text, true)
  }
  const composerOptions = (selection: ConversationModel | undefined, choose: (model: ConversationModel) => void) => ({
    onSchedule: async (text: string, plan: Plan, inSide: boolean) => {
      const accepted = await confirm({
        title: '创建定时任务？',
        message: scheduleTime(plan) + '（本机时间）\n' + plan.prompt,
        description: '结果将发回当前会话。任务只使用以上要求，不附带聊天历史或项目文件。使用' +
          (selection?.model || '全局模型') + '及任务权限，可能联网。请保持 Sage 运行。',
        confirmText: '创建并启用', cancelText: '返回修改',
      })
      if (!accepted) return false
      const requested = { ...plan, modelSelection: selection }
      return Boolean(await (inSide ? sendSide(text, [], [], undefined, requested)
        : handleSend(text, [], [], undefined, undefined, requested)))
    },
    projects, selectedProjectId: activeProjectId, localModels: selectableModels,
    onlineModelCandidates, skills: draftSkills,
    modelConfig, modelSelection: selection,
    onUpdateRoute: (_key: 'chat' | 'agent' | 'rag', patch: Partial<RouteModelConfig>) => {
      if (patch.provider === 'ollama' && patch.model) choose({ provider: 'ollama', model: patch.model })
    },
    onApplyOnlineProfile: (profileId: string, model?: string) => {
      const profile = modelConfig.onlineProfiles.find(item => item.id === profileId)
      if (profile && model && enabledProfileModels(profile).includes(model))
        choose({ provider: 'openai-compatible', profileId, model })
    },
    onUpdateModelThinking: handleInlineUpdateModelThinking,
  })
  const workspaceToggle = !workbenchOpen && <>
    {side && <Action icon="chat" label="重新打开侧边聊天" onClick={() => openSide(undefined, true)} />}
    <Action icon="sidebar" label="展开工作区" className={desk.workspaceToggle} data-open-workbench
      aria-expanded={false} onClick={() => {
        setWorkbenchOpen(true)
        requestAnimationFrame(() => workspace.current?.querySelector<HTMLButtonElement>('[data-close-workbench]')?.focus())
      }} />
  </>
  const matchingSettings = [
    { id: DEFAULT_SETTINGS_TAB, icon: 'settings' as const, label: '外观设置', keywords: ' 颜色 主题 深色 浅色 背景 强调色 前景 文字颜色 字体 界面字号 内容字体大小 代码字体大小 聊天字号 行距 布局 动画 代码 换行' },
    { id: 'models', icon: 'sliders' as const, label: '模型设置', keywords: ' API Key 密钥 模型 服务商 本地 Ollama' },
    { id: 'wechat', icon: 'wechat' as const, label: '微信 Bot', keywords: ' 机器人 绑定 二维码' },
    { id: 'tools', icon: 'shield' as const, label: '权限审批', keywords: ' 工具 安全 自动 手动 访问' },
    { id: 'storage', icon: 'folder' as const, label: '数据与存储', keywords: ' 备份 目录 空间 导出 导入 恢复' },
    { id: 'diagnostics', icon: 'activity' as const, label: '日志诊断', keywords: ' Trace 错误 排查' },
  ].filter(item => `${item.label}${item.keywords ?? ''}`.toLowerCase().includes(settingsSearch.trim().toLowerCase()))
  const chatLoading = activeIsLoading || needsHistory
  const showWelcome = !activeId
  const chatContent = (
    <>
      {!activeProject && <div className={`${styles.topbar} conversation-header`}>
        <span className={styles.convTitle} {...(activeConversation && conversationTooltip(activeConversation))}>{activeConversation?.title ?? '新对话'}</span>
        {workspaceToggle}
      </div>}

      {needsHistory && historyFailure === activeId ? (
        <div role="alert" className={styles.historyFailure}>
          <span>未能读取这条对话的消息</span>
          <button type="button" className={styles.miniBtn} onClick={() => retryHistory()}>重新加载</button>
        </div>
      ) : !showWelcome && <ChatArea
        key={activeId}
        onQuote={quoteSelection}
        conversationId={activeId}
        projectMode={Boolean(activeConversation?.projectId)}
        awaitingApproval={approvals.requests.some(item => item.conversationId === activeId)}
        onToggleBookmark={toggleBookmark}
        jumpTarget={searchJump}
        hasOlder={!!activeConversation?.historyBefore}
        onLoadOlder={activeId ? target => loadOlderMessages(activeId, target) : undefined}
        onJumpHandled={() => setSearchJump(null)}
        messages={activeConversation?.messages ?? []}
        isLoading={chatLoading}
        isGenerating={activeIsLoading}
        onCopyMessage={handleCopyMessage}
        onEditUserMessage={handleEditUserMessage}
        onRegenerateMessage={handleRegenerateMessage}
        onCheckpoint={async command => {
          if (command === '/discard' && !await confirm({
            title: '放弃检查点？', message: '放弃后无法继续该任务。已经写入的文件和外部操作不会撤销。',
            confirmText: '放弃检查点', cancelText: '取消', tone: 'danger',
          })) return
          await handleSend(command)
        }}
        onAttachmentsReuse={reuseAttachments}
        onPreviewFile={handlePreviewFile}
      />}

      {activeId && <ApprovalAction inbox={approvals} conversationId={activeId} />}
      {!needsHistory && <ChatComposer
        welcome={showWelcome}
        inputRef={composerRef}
        store={composerDraft}
        {...composerOptions(selectedModel, chooseConversationModel)}
        onSelectProject={!activeId ? id => { if (id !== activeProjectId) void selectProject(id) } : undefined}
        onNewProject={() => void openProject()}
        knowledgeBases={knowledgeBases}
        selectedKnowledgeBaseId={pendingKnowledgeBaseId}
        onSelectKnowledgeBase={!activeId ? setPendingKnowledgeBaseId : undefined}
        knowledgeState={settingsLoading.knowledge ? 'loading' : settingsLoadErrors.knowledge ? 'error' : 'ready'}
        onRetryKnowledge={() => void refreshModelConfig('knowledge')}
        projectMode={Boolean(activeProject)}
        onBackgroundTask={activeProjectId || (activeConversation ? activeConversation.knowledgeBaseId : pendingKnowledgeBaseId)
          ? undefined : () => setTaskDraft(composerDraft.getSnapshot().input)}
        onSend={handleSend}
        onAbort={handleAbort}
        isLoading={activeIsLoading}
        isRagProcessing={isRagProcessing}
        ragStatusText={ragStatusText}
        ragFiles={ragFiles}
        onPickFiles={handlePickRagFiles}
        keepDocuments={keepDocuments}
        onKeepDocuments={setKeepDocuments}
        onRemoveFile={handleRemoveRagFile}
        modelSelectionDisabled={chatLoading}
      />}
    </>
  )

  return (
    <div className={styles.app}>
      {taskDraft !== null && <TaskEditor source={{ modelConfig, localModels: selectableModels }}
        initial={{ goal: taskDraft, selection: selectedModel }} close={() => setTaskDraft(null)}
        start={async (goal, selection) => {
          if (!await handleSend(goal, [], [], undefined, undefined, undefined, { selection }))
            throw new Error('当前会话正忙，请稍后重试。')
          composerDraft.update(draft => draft.input === taskDraft ? { ...draft, input: '' } : draft)
        }}/>}
      {Object.keys(conversationSaveErrors).length > 0 && <div role="alert" style={{ position: 'fixed', top: 42, left: '25%', right: 24, zIndex: 10000, padding: 12, background: 'var(--ui-surface-warning)', border: '1px solid var(--ui-color-warning)', borderRadius: 8 }}>
        <strong>有 {Object.keys(conversationSaveErrors).length} 个对话尚未保存，请暂勿退出。</strong>
        <span> {Object.values(conversationSaveErrors)[0]} </span>
        <button onClick={() => {
          for (const id of Object.keys(conversationSaveErrors)) {
            const pending = pendingConversationSaves.current.get(id)
            if (pending) void persistConversation(pending).catch(() => {})
          }
        }}>重试保存</button>
      </div>}
      {editingProject && <CreateProjectDialog key={editingProject.id} project={editingProject} onClose={() => setEditingProject(null)} onCreated={project => {
        setProjects(current => current.map(item => item.id === project.id ? project : item))
        setEditingProject(null)
      }} onRemoved={id => {
        setProjects(current => current.filter(item => item.id !== id))
        setEditingProject(null)
        if (id === activeProjectId) handleNew()
      }} />}
      {showCreateProject && <CreateProjectDialog onClose={() => setShowCreateProject(false)} onCreated={async project => {
        setProjects(current => [...current.filter(item => item.id !== project.id), project])
        setProjectError('')
        setShowCreateProject(false)
        await selectProject(project.id)
      }} />}
      {showSearch && <ConversationSearch projects={projects} onClose={() => setShowSearch(false)} onSelect={hit => {
        handleSelect(hit.conversationId)
        setSearchJump(hit.messageId ? { messageId: hit.messageId, requestId: Date.now() } : null)
        setShowSearch(false)
      }} />}
      <TitleBar collapsed={collapsed} onToggle={currentView === 'settings' ? undefined : () => setCollapsed(value => !value)} />
      {currentView !== 'settings' && <Sidebar
        collapsed={collapsed}
        projects={projects}
        activeProjectId={activeProjectId}
        projectError={projectError}
        onOpenProject={() => void openProject()}
        onSelectProject={id => void selectProject(id)}
        onEditProject={setEditingProject}
        onUpdateProject={async (id, name) => {
          setProjects(await window.electronAPI.projects.update(id, name))
          if (name === null && id === activeProjectId) handleNew()
        }}
        approvalIds={approvals.requests.map(item => item.conversationId)}
        conversations={conversations}
        activeId={activeId}
        onSelect={handleSelect}
        onNew={handleNew}
        onNewInProject={id => {
          void selectProject(id)
          requestAnimationFrame(() => composerRef.current?.focus())
        }}
        onDelete={handleDelete}
        onRename={handleRenameConversation}
        onSearch={() => setShowSearch(true)}
        onOpenSettings={() => handleOpenSettings()}
        currentView={currentView}
        onViewChange={setCurrentView}
        activeTasks={activeTasks}
        onOpenTask={openTask}
        streamingConversationIds={loadingConversationIds}
        unreadConversationIds={unreadConversationIds}
      />}
      <div ref={workspace} className={styles.main} role="region" aria-label={currentView === 'settings' ? '设置' : '工作区'} tabIndex={-1}>
        {currentView === 'outputs' ? (
          <OutputCenter onCreate={() => {
            handleNew()
            composerDraft.update(draft => draft.input ? draft : { ...draft, input: '请帮我创建一份' })
          }} openSource={item => {
            if (item.taskId) return void openTask(item.taskId)
            if (item.conversationId && item.messageId) {
              handleSelect(item.conversationId)
              setSearchJump({ messageId: item.messageId, requestId: Date.now() })
            }
          }} />
        ) : currentView === 'kb' ? (
          <KnowledgeBasePanel activeKbId={activeKbId} onActiveKbIdChange={setActiveKbId} />
        ) : currentView === 'skills' ? (
          <ExtensionCenter onSkillsSaved={syncSavedSkills} />
        ) : currentView === 'task' ? (
          <TaskPanel
            source={{ modelConfig, localModels: selectableModels }}
            openRun={task => void openTask(task.id)}
            openScheduleChat={async (item, runs) => {
              const id = await syncTaskChat(item.conversationId ?? scheduleChatId(item.id), runs, item.name)
              handleSelect(id)
            }}
          />
        ) : currentView === 'wechat' ? (
          <WechatBotPanel onOpenSettings={() => handleOpenSettings('wechat')} />
        ) : currentView === 'settings' ? (
          <div className={styles.settingsPage}>
            <div className={styles.modalLayout}>
              <aside className={styles.settingsSidebar} aria-labelledby="settings-heading">
                <header className={styles.settingsHeader}>
                  <button
                    type="button"
                    className={styles.settingsBackBtn}
                    onClick={handleCloseSettings}
                    aria-label="返回主界面"
                    title="返回主界面"
                  >
                    <AppIcon name="arrowLeft" size={18} />
                  </button>
                  <h1 id="settings-heading" className={styles.modalTitle}>设置</h1>
                </header>
                <nav className={styles.settingsNav} aria-label="设置分类">
                  <div className={styles.settingsSearchBox}>
                    <AppIcon name="search" size={14} aria-hidden="true" />
                    <FormInput
                      type="search"
                      aria-label="搜索设置项"
                      placeholder="搜索设置…"
                      value={settingsSearch}
                      onKeyDown={event => {
                        if (event.nativeEvent.isComposing) return
                        if (event.key === 'Escape') setSettingsSearch('')
                        if (event.key === 'Enter' && matchingSettings.length) setSettingsTab(matchingSettings[0].id as SettingsTab)
                      }}
                      onChange={(e) => setSettingsSearch(e.target.value)}
                    />
                  </div>
                  {!matchingSettings.length && <p role="status" className={styles.emptyHint}>没有匹配的设置</p>}
                  {matchingSettings.map(item => (
                    <button
                      key={item.id}
                      type="button"
                      aria-current={settingsTab === item.id ? 'page' : undefined}
                      className={`${styles.settingsNavItem} ${settingsTab === item.id ? styles.settingsNavItemActive : ''}`}
                      onClick={() => setSettingsTab(item.id as typeof settingsTab)}
                    >
                      <span className={styles.settingsNavIcon}><AppIcon name={item.icon} size={16} /></span>
                      <span className={styles.settingsNavText}>{item.label}</span>
                    </button>
                  ))}
                </nav>
              </aside>

              <div className={styles.modalContent}>
                {currentSettingsErrors.length > 0 && <div className={styles.settingsLoadNotice} role="alert">
                  <span>{currentSettingsErrors.map(([, error]) => error).join('；')}</span>
                  <button className={styles.miniBtn} onClick={() => void refreshModelConfig(settingsTab, true)}>重试失败项</button>
                </div>}
                <div className={styles.modalBody}>
            {modelSaveError && <div className={styles.settingsLoadNotice} role="alert">{modelSaveError}</div>}
            {settingsTab === 'appearance' && <AppearanceSettings />}
            {settingsTab === 'models' && (
              <fieldset className={styles.settingsFields} disabled={settingsLoading.config || Boolean(settingsLoadErrors.config)}>
              <ModelSettings
                config={draftModelConfig}
                saveState={modelAutoState}
                onRetrySave={() => void modelAutoSave.retry()}
                models={models}
                onRefreshModels={setModels}
                onChange={handleModelConfigChange}
              />
              <RetrievalSettings config={draftModelConfig} onChange={handleModelConfigChange} />
              </fieldset>
            )}

            {settingsTab === 'skills' && (
              <div className={styles.modalSection}>
                <div className={styles.modalLabel}>Skills 技能中心</div>

              <div className={styles.profileToolbar}>
                <button className={styles.secondaryBtn} onClick={() => handleAddSkill()}>
                  新建技能
                </button>
                <span className={styles.statusNote}>
                  技能只保存在本机；支持关键词自动触发，也支持在提问里输入 `#技能名` 显式指定。
                </span>
              </div>

              <div className={styles.skillsLayout}>
                <div className={styles.skillList}>
                  {sortedDraftSkills.length === 0 ? (
                    <div className={styles.emptyHint}>还没有创建技能，可先添加一个本地技能模板。</div>
                  ) : (
                    sortedDraftSkills.map((skill) => (
                      <button
                        key={skill.id}
                        className={`${styles.skillCard} ${
                          skill.id === activeSkillId ? styles.skillCardActive : ''
                        }`}
                        onClick={() => handleSelectSkill(skill)}
                      >
                        <div className={styles.skillCardHeader}>
                          <span className={styles.skillCardName}>{skill.name || '未命名技能'}</span>
                          <span
                            className={`${styles.skillState} ${
                              skill.enabled ? styles.skillEnabled : styles.skillDisabled
                            }`}
                          >
                            {skill.enabled ? '已启用' : '已停用'}
                          </span>
                        </div>
                        <div className={styles.skillCardDesc}>
                          {skill.description || '未填写技能说明'}
                        </div>
                        <div className={styles.skillCardMeta}>
                          <span>优先级 {skill.priority}</span>
                        </div>
                        {skill.keywords.length > 0 && (
                          <div className={styles.modelList}>
                            {skill.keywords.slice(0, 4).map((keyword) => (
                              <span key={`${skill.id}-${keyword}`} className={styles.modelTag}>
                                {keyword}
                              </span>
                            ))}
                          </div>
                        )}
                      </button>
                    ))
                  )}
                </div>

                <div className={styles.skillEditor}>
                  {activeSkillDraft ? (
                    <form
                      ref={skillFormRef}
                      key={skillEditorSessionId}
                      className={styles.skillEditorForm}
                      onBlur={() => void handleSaveSkills()}
                      onSubmit={(e) => {
                        e.preventDefault()
                        void handleSaveSkills()
                      }}
                    >
                      <div className={styles.skillEditorHeader}>
                        <div>
                          <div className={styles.routeTitle}>{activeSkillDraft.name || '未命名技能'}</div>
                          <div className={styles.routeHint}>
                            {skillEditorMode === 'new'
                            ? '填写名称和提示词后，离开输入框会自动保存。'
                              : '更改后离开输入框会自动保存到本机。技能会影响提示词和自动路由策略。'}
                          </div>
                        </div>
                        <div className={styles.profileActions}>
                          <button
                            type="button"
                            className={styles.miniBtn}
                            onClick={() =>
                              void handleToggleSkill(activeSkillDraft)
                            }
                          >
                            {activeSkillDraft.enabled ? '停用' : '启用'}
                          </button>
                          <button
                            type="button"
                            className={`${styles.miniBtn} ${styles.dangerBtn}`}
                              onClick={async () => {
                                if (await confirm({ message: `确定删除技能“${activeSkillDraft.name || '未命名技能'}”吗？`, tone: 'danger' })) {
                                  void handleDeleteSkill(activeSkillDraft.id)
                                }
                              }}
                          >
                            删除
                          </button>
                        </div>
                      </div>

                      <div className={styles.fieldGrid}>
                        <label className={styles.fieldItem}>
                          <span>技能名称</span>
                          <FormInput
                            name="name"
                            defaultValue={activeSkillDraft.name}
                            placeholder="例如：写作助手 / 前端代码审查"
                          />
                        </label>

                        <label className={styles.fieldItem}>
                          <span>优先级（0-100）</span>
                          <FormNumberInput
                            min={0}
                            max={100}
                            name="priority"
                            defaultValue={activeSkillDraft.priority}
                          />
                        </label>

                        <label className={styles.fieldItem}>
                          <span>触发关键词</span>
                          <FormInput
                            name="keywords"
                            defaultValue={formatSkillKeywords(activeSkillDraft.keywords)}
                            placeholder="例如：润色, 摘要, 邮件"
                          />
                        </label>
                      </div>

                      <label className={styles.fieldItem}>
                        <span>技能说明</span>
                        <FormInput
                          name="description"
                          defaultValue={activeSkillDraft.description}
                          placeholder="简要说明这个技能适合解决什么任务"
                        />
                      </label>

                      <label className={styles.fieldItem}>
                        <span>自定义提示词</span>
                        <FormTextarea
                          className={styles.fieldTextarea}
                          name="systemPrompt"
                          defaultValue={activeSkillDraft.systemPrompt}
                          placeholder="例如：你是一名资深前端架构师，回答时先给结论，再给可执行步骤与代码示例。"
                        />
                      </label>
                    </form>
                  ) : (
                    <div className={styles.emptyHint}>从左侧选择一个技能，或先新建技能。</div>
                  )}
                </div>
              </div>
              </div>
            )}

            {settingsTab === 'wechat' && (
              <WechatBotSettings
                model={selectedWechatModelValue}
                options={wechatModelOptions}
                disabled={currentSettingsLoading || !!settingsLoadErrors.wechat}
                onStatus={applyWechatBotStatus}
                onModelChange={value => {
                  const selected = wechatModelOptions.find(option => option.value === value)
                  updateWechatBotConfig({ chatModel: selected?.model, chatProvider: selected?.provider })
                }}
              />
            )}
            {settingsTab === 'storage' && <StorageSettings key={activeId} current={activeConversation} busy={isBackupBusy} onExport={handleExportBackup} onImport={handleImportBackup} />}
            {settingsTab === 'tools' && <ApprovalSettings />}

            {settingsTab === 'diagnostics' && (
              <div className={styles.modalSection}>
                <DiagnosticReport key={activeId} conversationId={activeId} {...diagnosticLogInfo}
                  loading={settingsLoading.logs} failed={!!settingsLoadErrors.logs} />
                <TracePanel traceSummaries={traceSummaries} loading={settingsLoading.traces} failed={!!settingsLoadErrors.traces} />
              </div>
            )}
                </div>

              </div>
            </div>
          </div>
        ) : (
          <TaskChat.Provider value={{ source: { modelConfig, localModels: selectableModels }, approvals, remove: removeTask }}>
          <UIHost.Provider value={uiHost}>
          <DraftAction.Provider value={chatLoading ? null : appendBlockDraft}>
          <div className={desk.split}>
            <div className={desk.chat}>
              {activeProject ? <ProjectWorkbench key={activeProject.id} project={activeProject} conversation={activeConversation} action={workspaceToggle}>{chatContent}</ProjectWorkbench> : chatContent}
            </div>
            {workbenchOpen && <Workbench
              key={JSON.stringify([workspaceKey, activeProject?.root])}
              sideChat={{
                request: side?.open ? side.focus : undefined,
                start: () => openSide(),
                close: () => { if (side) updateSide({ ...side, open: false }) },
                promote: sideConversation ? () => handleSelect(sideConversation.id) : undefined,
                onVisible: setChatTabActive,
                content: close => side && <SideChat session={side} conversation={sideConversation}
                  busy={isConversationLoading(side.id)}
                  onQuote={quoteSelection}
                  composer={{ ...composerOptions(sideModel, chooseSideModel), onSend: sendSide }}
                  onClose={close}>
                  {side.id && <ApprovalAction inbox={approvals} conversationId={side.id} />}
                </SideChat>,
              }}
              project={activeProject}
              messages={activeConversation?.messages ?? []}
              earlier={activeConversation?.historyBefore ? async () =>
                (await readEarlierMessages(activeConversation)).flatMap(message => message.fileChanges ?? []) : undefined}
              busy={activeIsLoading}
              onClose={() => {
                setPreviewTarget(null)
                setUIRequest(null)
                setWorkbenchOpen(false)
                if (side?.open) updateSide({ ...side, open: false })
                requestAnimationFrame(() => {
                  const trigger = previewTrigger.current
                  previewTrigger.current = null
                  if (chatTabActive) composerRef.current?.focus()
                  else if (trigger?.isConnected && trigger.offsetWidth) trigger.focus()
                  else workspace.current?.querySelector<HTMLButtonElement>('[data-open-workbench]')?.focus()
                })
              }}
              uiRequest={uiRequest?.conversationId === activeId ? uiRequest : null}
              preview={previewTarget?.conversationId === activeId ? previewTarget : null}
            />}
          </div>
          </DraftAction.Provider>
          </UIHost.Provider>
          </TaskChat.Provider>
        )}
      </div>
    </div>
  )
}

export default App
