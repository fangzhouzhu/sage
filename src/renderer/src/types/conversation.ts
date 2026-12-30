import { v4 as uuidv4 } from "uuid";
import type { ChatErrorEvent, DocumentAttachment, ImageAttachment, Task, CodeChange } from "../../../preload/index";
import { splitTruncatedReply, stripPrivateReasoning, type ReplyError } from "../../../shared/assistantText";

export interface MessageModelInfo {
  context?: import('../../../shared/replyVersion').ReplyContext;
  evidence?: import('../../../shared/evidence').EvidenceSnapshot;
  model: string;
  scene: string;
  skill?: string;
  skillReason?: string;
  routeMs?: number;
  diagnostics?: {
    routeMs?: number;
    firstToolCallMs?: number;
    toolCount?: number;
    toolTotalMs?: number;
    lastToolFinishedMs?: number;
    finalAnswerStartMs?: number;
    firstTokenMs?: number;
    totalMs?: number;
  };
}

export interface Message {
  id: string;
  createdAt?: number;
  role: "user" | "assistant";
  content: string;
  attachments?: ImageAttachment[];
  documentAttachments?: DocumentAttachment[];
  task?: Task;
  toolCalls?: { callId?: string; toolName: string; input: unknown; pdfReview?: { pages: number; links: number } }[];
  toolResults?: { callId?: string; toolName: string; result: string }[];
  fileChanges?: CodeChange[];
  answerView?: import('../../../shared/answerView').AnswerView;
  openUIState?: Record<string, Record<string, unknown>>;
  // Live UI only. Excluded from stored messages and retry context.
  agentPreview?: string;
  pageImages?: Record<number, { page: number; src: string }[]>;
  layoutPreview?: { index: number; images: { path: string; src: string }[] };
  modelInfo?: MessageModelInfo;
  ragContextId?: string;
  durationMs?: number;
  firstTokenMs?: number;
  isStreaming?: boolean;
  isError?: boolean;
  replyError?: ReplyError;
  isStopped?: boolean;
  versions?: import('../../../shared/replyVersion').ReplyVersion[];
  checkpoint?: 'resume' | 'review';
  bookmarked?: boolean;
}

export interface ConvMeta {
  id: string;
  title: string;
  titleSource?: 'ai' | 'manual';
  modelSelection?: import('../../../shared/conversationModel').ConversationModel;
  agentProfileId: string | null;
  knowledgeBaseId?: string | null;
  projectId?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface Conversation extends ConvMeta {
  messages: Message[];
  loaded: boolean;
  historyBefore?: string;
}

export function createConversation(
  agentProfileId: string | null,
): Conversation {
  return {
    id: uuidv4(),
    title: "新对话",
    agentProfileId,
    messages: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
    loaded: true,
  };
}

export function createMessage(
  role: "user" | "assistant",
  content: string,
  attachments?: ImageAttachment[],
  documentAttachments?: DocumentAttachment[],
): Message {
  return {
    id: uuidv4(),
    createdAt: Date.now(),
    role,
    content,
    attachments,
    documentAttachments,
  };
}

const titleLength = 24;
export function generateTitle(firstMessage: string): string {
  const clean = firstMessage.trim().replace(/\n/g, " ");
  return clean.length > titleLength ? `${clean.slice(0, titleLength)}...` : clean;
}

export function conversationTooltip(conv: Conversation) {
  return { 'data-conversation-tooltip': '', ...conversationTitleProps(conv) }
}

function conversationTitleProps(conv: Conversation) {
  const { title } = conv
  if (conv.titleSource || title.length !== titleLength + 3 || !title.endsWith('...')) return { title }
  if (!conv.loaded || conv.historyBefore) return { title, 'data-title-chat': conv.id }
  const first = conv.messages.find(message => message.role === 'user')
  return { title: fullConversationTitle(title, first?.content ?? '') }
}

export function fullConversationTitle(title: string, text: string) {
  return generateTitle(text) === title ? text.trim() : title
}

export function canSummarizeTitle(conv: Conversation, prompt: Message) {
  if (conv.historyBefore || conv.titleSource === 'manual') return false
  const first = conv.messages.find(message => message.role === 'user')
  return first?.id === prompt.id && first.content === prompt.content &&
    (conv.titleSource === 'ai' || conv.title === generateTitle(prompt.content))
}

export function recordToolCall(message: Message, toolName: string, input: unknown, callId?: string): Message {
  if (toolName === 'agent_preview') return typeof input === 'string' ? { ...message, agentPreview: input } : message
  if (message.agentPreview) message = { ...message, agentPreview: undefined }
  const calls = message.toolCalls ?? []
  if (toolName === 'pdf_page_review') {
    const last = calls.at(-1)
    const review = input as { pages: number; links: number; images: { page: number; src: string }[] }
    if (last?.toolName !== 'generate_pdf' || !Number.isSafeInteger(review?.pages) || review.pages < 1 ||
        !Number.isSafeInteger(review.links) || review.links < 0 || !Array.isArray(review.images)) return message
    const images = review.images.slice(0, 24).filter(item => Number.isInteger(item?.page) &&
      item.page > 0 && item.page <= review.pages && typeof item.src === 'string' &&
      item.src.length <= 65560 && /^data:image\/jpeg;base64,[a-zA-Z0-9+/]+=*$/.test(item.src))
    return {
      ...message, pageImages: { ...message.pageImages, [calls.length - 1]: images },
      toolCalls: [...calls.slice(0, -1), { ...last, pdfReview: { pages: review.pages, links: review.links } }],
    }
  }
  if (toolName === 'project_layout_preview') {
    const last = calls.at(-1)
    if ((last?.input as { operation?: string })?.operation !== 'verify_changes' || !Array.isArray(input)) return message
    const images = input.slice(0, 3).filter(item => typeof item?.path === 'string' &&
      typeof item.src === 'string' && item.src.length <= 171_000 && /^data:image\/jpeg;base64,[a-zA-Z0-9+/]+=*$/.test(item.src))
    return { ...message, layoutPreview: { index: calls.length - 1, images } }
  }
  if (toolName !== 'project_model_progress') return { ...message, toolCalls: [...calls, { toolName, input, ...(callId && { callId }) }] }
  const last = calls.at(-1)
  if (last?.toolName !== 'project_model_round' ||
    (last.input as { startedAt?: number })?.startedAt !== (input as { startedAt?: number })?.startedAt) return message
  return { ...message, toolCalls: [...calls.slice(0, -1), { ...last, input }] }
}

export function toStoredMessage(m: Message) {
  return {
    id: m.id,
    createdAt: m.createdAt,
    role: m.role,
    content: m.content,
    attachments: m.attachments,
    documentAttachments: m.documentAttachments,
    task: m.task,
    toolCalls: m.toolCalls,
    toolResults: m.toolResults,
    fileChanges: m.fileChanges,
    ...(m.answerView && { answerView: m.answerView }),
    ...(m.openUIState && { openUIState: m.openUIState }),
    modelInfo: m.modelInfo,
    ragContextId: m.ragContextId,
    durationMs: m.durationMs,
    firstTokenMs: m.firstTokenMs,
    isError: m.isError,
    replyError: m.replyError,
    isStopped: m.isStopped,
    versions: m.versions,
    checkpoint: m.checkpoint,
    bookmarked: m.bookmarked,
  };
}

// Version snapshots contain display text only, never tool calls, images or private reasoning.
export function previousVersions(prompt: string, reply?: Message) {
  const content = stripPrivateReasoning(reply?.content ?? '');
  if (!content.trim() || reply?.isError) return reply?.versions;
  const info = reply?.modelInfo;
  return [...(reply?.versions ?? []), { prompt, content, ...(reply?.answerView && {answerView:reply.answerView}), model: info?.model, savedAt: Date.now(),
    context: info?.context, skill: info?.skill, toolCount: info?.diagnostics?.toolCount }];
}

function isAction({ toolName }: { toolName: string }) {
  return !['agent_step', 'model_retry', 'model_without_tools', 'project_model_round', 'project_model_progress'].includes(toolName);
}

export function hasRecordedActions(message: Message) {
  return Boolean(message.fileChanges?.length || message.toolCalls?.some(isAction));
}

export function failedReplyUpdate({ error, retryWithoutTools }: ChatErrorEvent): Pick<Message, 'isError' | 'replyError'> {
  return { isError: true, replyError: { message: error, retryWithoutTools } };
}

export function modelHistory(messages: Message[], ragContextId?: string) {
  const incomplete = (message: Message) => message.isStreaming || message.isStopped ||
    (message.task && !message.content.trim()) ||
    (message.replyError && !message.content.trim());
  return messages
    .filter((message, index) => {
      const next = messages[index + 1];
      if (message.role === 'user' && next?.role === 'assistant' && !next.isStopped && incomplete(next)) return false;
      return !incomplete(message) && (ragContextId ? message.ragContextId === ragContextId : !message.ragContextId);
    })
    .map(({ role, content, attachments }) => ({ role, content, attachments }));
}

export function shouldRetryWithoutTools(message: Message): boolean {
  if (message.replyError) return message.replyError.retryWithoutTools;
  return Boolean(message.isError && message.toolCalls?.some(isAction));
}

export function interruptedReplyContext(message: Message, answerOnly = false): string | undefined {
  const partial = splitTruncatedReply(message.content ?? '');
  const resume = message.isStopped || partial.truncated;
  if (!resume && !answerOnly && !shouldRetryWithoutTools(message)) return undefined;
  const reply = resume || message.replyError ? stripPrivateReasoning(partial.text).slice(-4000) : '';
  const toolResults = (message.toolResults ?? [])
    .filter(({ toolName }) => toolName !== 'project_model_round')
    .slice(-8)
    .map(({ toolName, result }) => [toolName, stripPrivateReasoning(result).slice(0, 1000)]);
  return JSON.stringify({ reply, toolResults });
}

// A late completion must never detach a new draft's documents.
export function shouldReleaseDocuments(status: string, checkpoint: string | undefined, pinned: boolean,
  sent: readonly DocumentAttachment[], current: readonly DocumentAttachment[]) {
  return status === 'done' && !checkpoint && !pinned && sent.length > 0 && sent === current;
}
