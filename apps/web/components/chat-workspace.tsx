'use client';

import {
  CheckCircle2,
  Download,
  FileText,
  ImagePlus,
  Lock,
  Search,
  Send,
  Video,
  X,
  ZoomIn,
} from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import type { Socket } from 'socket.io-client';
import {
  bookingRequest,
  CAIRO_TIMEZONE,
  formatCairoDateTime,
  type ChatAttachment,
  type ChatConversation,
  type ChatMessage,
  type ConversationStatusUpdate,
  type ConversationsPage,
  type MessagesPage,
} from '../lib/booking';
import { errorMessage, protectedRequest, RequestError } from '../lib/client-api';
import { connectNamespaceSocket } from '../lib/realtime';

const ALLOWED_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
]);
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_BYTES = 10 * 1024 * 1024;
const ATTACHMENT_RETRY_MS = 24 * 60 * 60_000;

interface AttachmentAttempt {
  id: string;
  attachmentId?: string;
  startedAt: number;
}

function saveAttachmentAttempt(key: string, attempt?: AttachmentAttempt) {
  try {
    if (attempt) sessionStorage.setItem(key, JSON.stringify(attempt));
    else sessionStorage.removeItem(key);
  } catch {
    // The in-memory attempt is still available if storage is disabled.
  }
}

function loadAttachmentAttempt(key: string): AttachmentAttempt | undefined {
  try {
    const saved = sessionStorage.getItem(key);
    return saved ? JSON.parse(saved) as AttachmentAttempt : undefined;
  } catch {
    return undefined;
  }
}

function newClientMessageId(): string {
  return `msg_${crypto.randomUUID().replace(/-/g, '')}`;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function safeAvatarUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function isImageAttachment(attachment: ChatAttachment | null): boolean {
  return Boolean(attachment && IMAGE_TYPES.has(attachment.mimeType));
}

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatTimeOnly(iso: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      timeZone: CAIRO_TIMEZONE,
    }).format(new Date(iso));
  } catch {
    return formatCairoDateTime(iso, 'short');
  }
}

function cairoDayKey(iso: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      timeZone: CAIRO_TIMEZONE,
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
}

function formatDayDivider(iso: string): string {
  const key = cairoDayKey(iso);
  const todayKey = cairoDayKey(new Date().toISOString());
  if (key === todayKey) return 'Today';
  const yesterday = new Date(Date.now() - 86_400_000).toISOString();
  if (key === cairoDayKey(yesterday)) return 'Yesterday';
  try {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: CAIRO_TIMEZONE,
    }).format(new Date(iso));
  } catch {
    return key;
  }
}

function formatSidebarTimestamp(iso: string | null): string {
  if (!iso) return '';
  const key = cairoDayKey(iso);
  const todayKey = cairoDayKey(new Date().toISOString());
  if (key === todayKey) return formatTimeOnly(iso);
  const yesterday = new Date(Date.now() - 86_400_000).toISOString();
  if (key === cairoDayKey(yesterday)) return 'Yesterday';
  try {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      timeZone: CAIRO_TIMEZONE,
    }).format(new Date(iso));
  } catch {
    return '';
  }
}

function lastMessagePreview(conv: ChatConversation): string {
  if (!conv.lastMessage) return 'No messages yet';
  if (conv.lastMessage.type === 'ATTACHMENT') return 'Shared an attachment';
  const text = conv.lastMessage.body?.trim();
  if (!text) return 'No messages yet';
  return text.length > 52 ? `${text.slice(0, 52)}…` : text;
}

function mergeMessages(
  existing: ChatMessage[],
  incoming: ChatMessage[],
  mode: 'prepend' | 'append',
): ChatMessage[] {
  const seen = new Set<string>();
  const combined =
    mode === 'prepend'
      ? [...incoming, ...existing]
      : [...existing, ...incoming];
  const unique: ChatMessage[] = [];
  for (const item of combined) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    unique.push(item);
  }
  return unique.sort((a, b) => {
    const diff =
      new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    return diff !== 0 ? diff : a.id.localeCompare(b.id);
  });
}

function updateConversationPreview(
  conversations: ChatConversation[] | undefined,
  conversationId: string,
  message: ChatMessage,
): ChatConversation[] | undefined {
  return conversations?.map((conv) =>
    conv.id === conversationId
      ? {
          ...conv,
          lastMessageAt: message.createdAt,
          lastMessage: {
            id: message.id,
            senderId: message.senderId,
            type: message.type,
            body: message.body,
            createdAt: message.createdAt,
          },
        }
      : conv,
  );
}

function applyConversationStatus(
  conversations: ChatConversation[] | undefined,
  update: ConversationStatusUpdate,
): ChatConversation[] | undefined {
  return conversations?.map((conv) =>
    conv.id === update.conversationId
      ? {
          ...conv,
          canSendMessages: update.canSendMessages,
          closedReason: update.closedReason,
          activeAppointmentId: update.activeAppointmentId,
          activeAppointmentDate: update.activeAppointmentDate,
          activeAppointmentStatus: update.activeAppointmentStatus,
        }
      : conv,
  );
}

function ChatAvatar({
  name,
  avatar,
  size = 40,
}: {
  name: string;
  avatar?: string | null;
  size?: number;
}) {
  const safeUrl = safeAvatarUrl(avatar);
  if (safeUrl) {
    return (
      <Image
        src={safeUrl}
        alt=""
        width={size}
        height={size}
        unoptimized
        className="chat-avatar-img"
      />
    );
  }
  return (
    <span className="chat-avatar-initials" aria-hidden="true">
      {initials(name)}
    </span>
  );
}

export function ChatWorkspace({
  currentUserId,
  initialDoctorProfileId,
  initialConversationId,
  initialPatientId,
}: {
  currentUserId?: string;
  initialDoctorProfileId?: string;
  initialConversationId?: string;
  initialPatientId?: string;
}) {
  const [viewerId, setViewerId] = useState(currentUserId ?? '');
  const [conversations, setConversations] = useState<ChatConversation[]>();
  const [selected, setSelected] = useState<ChatConversation>();
  const [pagination, setPagination] = useState<{
    query: string;
    cursor: ConversationsPage['nextCursor'];
  }>();
  const [loadingMore, setLoadingMore] = useState(false);
  const moreRequest = useRef<AbortController | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const searchId = useId();
  const term = searchQuery.trim();

  useEffect(() => () => moreRequest.current?.abort(), []);

  const handleMessage = useCallback((message: ChatMessage) => {
    setConversations((prev) =>
      updateConversationPreview(prev, message.conversationId, message),
    );
    setSelected((prev) =>
      prev && updateConversationPreview([prev], message.conversationId, message)?.[0],
    );
  }, []);

  const handleStatusUpdate = useCallback((update: ConversationStatusUpdate) => {
    setConversations((prev) => applyConversationStatus(prev, update));
    setSelected((prev) => prev && applyConversationStatus([prev], update)?.[0]);
  }, []);

  const reloadConversations = useCallback(() => {
    moreRequest.current?.abort();
    setAttempt((v) => v + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();

    async function bootstrap() {
      try {
        if (!currentUserId) {
          const me = await protectedRequest<{ id: string }>('/api/profile', {
            signal: controller.signal,
          }).catch(() => undefined);
          if (me?.id && !controller.signal.aborted) setViewerId(me.id);
        }

        const query = new URLSearchParams(term ? { q: term } : {});
        const list = await protectedRequest<ConversationsPage>(
          term ? `/api/chat/conversations?${query}` : '/api/chat/conversations',
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setConversations(list.data);
        setPagination({ query: term, cursor: list.nextCursor });

        const preferredFilters = initialConversationId
          ? { conversationId: initialConversationId }
          : initialPatientId ? { patientId: initialPatientId }
          : initialDoctorProfileId ? { doctorProfileId: initialDoctorProfileId }
          : null;
        let preferred =
          list.data.find((c) => c.id === initialConversationId) ??
          list.data.find((c) => c.patientId === initialPatientId) ??
          list.data.find((c) => c.doctorProfileId === initialDoctorProfileId);
        if (!term && !preferred && preferredFilters) {
          const filters = new URLSearchParams();
          for (const [key, value] of Object.entries(preferredFilters)) {
            if (value) filters.set(key, value);
          }
          const result = await protectedRequest<ConversationsPage>(
            `/api/chat/conversations?${filters}`,
            { signal: controller.signal },
          );
          preferred = result.data[0];
        }
        if (!controller.signal.aborted) {
          setSelected((current) =>
            list.data.find((conversation) => conversation.id === current?.id)
            ?? current ?? (!term ? preferred ?? list.data[0] : undefined),
          );
        }
      } catch (problem) {
        if (!controller.signal.aborted) setError(errorMessage(problem));
      }
    }

    const timer = window.setTimeout(() => void bootstrap(), term ? 250 : 0);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [
    attempt,
    currentUserId,
    initialConversationId,
    initialDoctorProfileId,
    initialPatientId,
    term,
  ]);

  async function loadMoreConversations() {
    const cursor = pagination?.cursor;
    if (!cursor || pagination.query !== term || moreRequest.current) return;
    const controller = new AbortController();
    moreRequest.current = controller;
    setLoadingMore(true);
    setError('');
    try {
      const query = new URLSearchParams({
        q: term,
        cursorUpdatedAt: cursor.updatedAt,
        cursorId: cursor.id,
      });
      const page = await protectedRequest<ConversationsPage>(
        `/api/chat/conversations?${query}`,
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setConversations((current = []) => {
        const entries = new Map(current.map((item) => [item.id, item]));
        for (const item of page.data) {
          if (!entries.has(item.id)) entries.set(item.id, item);
        }
        return [...entries.values()];
      });
      setPagination({ query: term, cursor: page.nextCursor });
    } catch (problem) {
      if (!controller.signal.aborted) setError(errorMessage(problem));
    } finally {
      if (moreRequest.current === controller) {
        moreRequest.current = null;
        setLoadingMore(false);
      }
    }
  }

  const activeConversation = selected;
  const filteredConversations = pagination?.query === term ? conversations ?? [] : [];

  return (
    <main id="main" className="shell directory chat-page-shell">
      <div className="chat-page-heading">
        <h1>Messages</h1>
      </div>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      {!conversations ? (
        error ? (
          <button
            type="button"
            className="button secondary"
            onClick={() => {
              setError('');
              setAttempt((v) => v + 1);
            }}
          >
            Try again
          </button>
        ) : (
          <p role="status">Loading conversations…</p>
        )
      ) : !conversations.length && pagination?.query === '' && !term ? (
        <div className="state-panel">
          <h2>No conversations yet</h2>
          <p>
            Patient–doctor chat unlocks automatically after your first paid
            appointment.
          </p>
          <Link href="/appointments" className="button primary">
            My appointments
          </Link>
        </div>
      ) : (
        <div className="chat-shell">
          <aside className="chat-sidebar" aria-label="Conversations">
            <div className="chat-sidebar-head">
              <h2>Conversations</h2>
              <div className="chat-search-box">
                <Search size={15} aria-hidden="true" />
                <label htmlFor={searchId} className="sr-only">
                  Search conversations
                </label>
                <input
                  id={searchId}
                  type="search"
                  value={searchQuery}
                  maxLength={100}
                  onChange={(event) => {
                    moreRequest.current?.abort();
                    setError('');
                    setSearchQuery(event.target.value);
                  }}
                  placeholder="Search conversations…"
                />
              </div>
            </div>
            <ul className="conversation-list">
              {filteredConversations.length ? (
                filteredConversations.map((conv) => {
                  const isPatient = viewerId === conv.patientId;
                  const counterpart = isPatient
                    ? conv.doctorProfile.user.fullName
                    : conv.patient.fullName;
                  const avatar = isPatient
                    ? conv.doctorProfile.user.avatar
                    : conv.patient.avatar;
                  const subtitle = isPatient
                    ? conv.doctorProfile.hospitalName
                    : conv.doctorProfile.specialty?.name || 'Patient';
                  const open = conv.canSendMessages !== false;
                  const timestamp = formatSidebarTimestamp(
                    conv.lastMessage?.createdAt ?? conv.lastMessageAt,
                  );
                  return (
                    <li key={conv.id}>
                      <button
                        type="button"
                        className={`conversation-button ${
                          conv.id === activeConversation?.id ? 'active' : ''
                        }`}
                        onClick={() => {
                          setError('');
                          setSelected(conv);
                        }}
                      >
                        <ChatAvatar
                          name={counterpart}
                          avatar={avatar}
                          size={40}
                        />
                        <span className="conversation-button-body">
                          <span className="conversation-button-head">
                            <strong dir="auto">{counterpart}</strong>
                            <span
                              className="conversation-status-pill"
                              data-open={open ? 'true' : 'false'}
                            >
                              {open ? 'Active' : 'Ended'}
                            </span>
                            {timestamp && (
                              <span className="conversation-time">
                                {timestamp}
                              </span>
                            )}
                          </span>
                          <span className="conversation-preview" dir="auto">
                            {subtitle} · {lastMessagePreview(conv)}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })
              ) : (
                <li className="chat-sidebar-empty">
                  {pagination?.query !== term
                    ? <span role="status">Searching conversations…</span>
                    : <>No conversations match “{searchQuery}”.</>}
                </li>
              )}
            </ul>
            {pagination?.query === term && pagination.cursor && (
              <button
                type="button"
                className="button secondary"
                disabled={loadingMore}
                onClick={() => void loadMoreConversations()}
              >
                {loadingMore ? 'Loading conversations…' : 'Load more conversations'}
              </button>
            )}
          </aside>

          <section className="chat-main" aria-label="Chat thread">
            {activeConversation ? (
              <ChatThread
                key={activeConversation.id}
                conversation={activeConversation}
                viewerId={viewerId}
                onMessage={handleMessage}
                onStatusUpdate={handleStatusUpdate}
                onReloadConversations={reloadConversations}
              />
            ) : (
              <div className="chat-empty-pane">
                <p>Select a conversation to begin messaging.</p>
              </div>
            )}
          </section>
        </div>
      )}
    </main>
  );
}

function ChatThread({
  conversation,
  viewerId,
  onMessage,
  onStatusUpdate,
  onReloadConversations,
}: {
  conversation: ChatConversation;
  viewerId: string;
  onMessage: (message: ChatMessage) => void;
  onStatusUpdate: (update: ConversationStatusUpdate) => void;
  onReloadConversations: () => void;
}) {
  const activeId = conversation.id;
  const isPatient = Boolean(viewerId && viewerId === conversation.patientId);
  const counterpartName = isPatient
    ? conversation.doctorProfile.user.fullName
    : conversation.patient.fullName;
  const counterpartAvatar = isPatient
    ? conversation.doctorProfile.user.avatar
    : conversation.patient.avatar;
  const counterpartMeta = isPatient
    ? conversation.doctorProfile.hospitalName
    : conversation.doctorProfile.specialty?.name || 'Patient';
  const canSend = conversation.canSendMessages !== false;
  const canDoctorEnd = Boolean(
    !isPatient && canSend && conversation.activeAppointmentId,
  );
  const mounted = useRef(false);
  const pendingDraft = useRef<{ body: string; id: string } | null>(null);
  const inputId = useId();
  const fileId = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const shouldScrollBottomRef = useRef(true);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<{
    createdAt: string;
    id: string;
  } | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [statusNotice, setStatusNotice] = useState('');
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [retryFile, setRetryFile] = useState<File>();
  const attachmentAttempts = useRef(new Map<string, AttachmentAttempt>());
  const uploadInProgress = useRef(false);
  const [endingConsultation, setEndingConsultation] = useState(false);
  const [confirmingEnd, setConfirmingEnd] = useState(false);
  const [failedImages, setFailedImages] = useState<Set<string>>(
    () => new Set(),
  );
  const [lightbox, setLightbox] = useState<{
    src: string;
    attachment: ChatAttachment;
  } | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!lightbox) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setLightbox(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightbox]);

  useEffect(() => {
    if (!shouldScrollBottomRef.current) return;
    const el = threadRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages]);

  useEffect(() => {
    if (!activeId) return;
    const controller = new AbortController();
    let activeSocket: Socket | undefined;
    shouldScrollBottomRef.current = true;

    async function loadMessages() {
      setLoadingMessages(true);
      try {
        const page = await protectedRequest<MessagesPage>(
          `/api/chat/conversations/${activeId}/messages?limit=30`,
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setMessages((prev) =>
          mergeMessages([...page.data].reverse(), prev, 'append'),
        );
        setHasMore(page.hasMore);
        setNextCursor(page.nextCursor);
      } catch (problem) {
        if (!controller.signal.aborted) setError(errorMessage(problem));
      } finally {
        if (!controller.signal.aborted) setLoadingMessages(false);
      }
    }

    void loadMessages();

    void connectNamespaceSocket('/chat', controller.signal)
      .then((socket) => {
        if (controller.signal.aborted) {
          socket.disconnect();
          return;
        }
        activeSocket = socket;
        let hasConnectedOnce = false;
        const joinActiveRoom = () => {
          socket.emit('joinConversation', { conversationId: activeId });
          if (hasConnectedOnce) {
            onReloadConversations();
          }
          hasConnectedOnce = true;
        };
        if (socket.connected) {
          joinActiveRoom();
        }
        socket.on('connect', joinActiveRoom);
        socket.on('message', (incoming: ChatMessage) => {
          if (controller.signal.aborted || incoming.conversationId !== activeId)
            return;
          shouldScrollBottomRef.current = true;
          setMessages((prev) => mergeMessages(prev, [incoming], 'append'));
          if (!controller.signal.aborted) onMessage(incoming);
        });
        socket.on('conversation:status', (update: ConversationStatusUpdate) => {
          if (controller.signal.aborted) return;
          onStatusUpdate(update);
          if (update.conversationId === activeId && !update.canSendMessages) {
            setConfirmingEnd(false);
          }
        });
      })
      .catch(() => {
        // REST delivery & manual reload keep chat functional if WebSocket is blocked.
      });

    return () => {
      controller.abort();
      activeSocket?.disconnect();
    };
  }, [activeId, onMessage, onReloadConversations, onStatusUpdate]);

  useEffect(() => {
    if (!canSend || !conversation.activeAppointmentDate) return;
    const deadlineMs =
      Date.parse(conversation.activeAppointmentDate) + 30 * 60_000;
    if (!Number.isFinite(deadlineMs)) return;
    const delayMs = Math.max(0, deadlineMs - Date.now() + 500);
    if (delayMs > 2_147_483_647) return;
    const timer = window.setTimeout(() => {
      onReloadConversations();
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [canSend, conversation.activeAppointmentDate, onReloadConversations]);

  async function loadOlder() {
    if (!activeId || !nextCursor || loadingMessages) return;
    setLoadingMessages(true);
    setError('');
    shouldScrollBottomRef.current = false;
    try {
      const query = new URLSearchParams({
        limit: '30',
        cursorCreatedAt: nextCursor.createdAt,
        cursorId: nextCursor.id,
      });
      const page = await protectedRequest<MessagesPage>(
        `/api/chat/conversations/${activeId}/messages?${query}`,
      );
      setMessages((prev) =>
        mergeMessages(prev, [...page.data].reverse(), 'prepend'),
      );
      setHasMore(page.hasMore);
      setNextCursor(page.nextCursor);
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      setLoadingMessages(false);
    }
  }

  async function submitTextMessage() {
    const body = draft.trim();
    if (!activeId || !body || sending || !canSend) return;
    if (pendingDraft.current?.body !== body) {
      pendingDraft.current = { body, id: newClientMessageId() };
    }
    const request = pendingDraft.current;
    setSending(true);
    setError('');
    shouldScrollBottomRef.current = true;
    try {
      const sent = await protectedRequest<ChatMessage>(
        `/api/chat/conversations/${activeId}/messages`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            clientMessageId: request.id,
            body,
          }),
        },
      );
      pendingDraft.current = null;
      setDraft((current) => (current.trim() === body ? '' : current));
      setMessages((prev) => mergeMessages(prev, [sent], 'append'));
      onMessage(sent);
    } catch (problem) {
      setError(errorMessage(problem));
      onReloadConversations();
    } finally {
      setSending(false);
    }
  }

  function sendText(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submitTextMessage();
  }

  function handleComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void submitTextMessage();
    }
  }

  async function handleFileSelect(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) await sendAttachment(file);
  }

  async function sendAttachment(file: File) {
    if (!activeId || uploadInProgress.current || !canSend) return;

    if (!ALLOWED_TYPES.has(file.type)) {
      setError('Only JPEG, PNG, WebP images and PDF documents are supported.');
      return;
    }
    if (file.size <= 0 || file.size > MAX_BYTES) {
      setError('Attachment size must be between 1 byte and 10 MB.');
      return;
    }

    uploadInProgress.current = true;
    setUploading(true);
    setRetryFile(file);
    setError('');
    shouldScrollBottomRef.current = true;
    let attemptKey: string | undefined;

    try {
      const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
      const fingerprint = Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, '0'),
      ).join('');
      attemptKey = JSON.stringify(['cure-upload', viewerId, activeId, file.name, file.type, fingerprint]);
      const previous = attachmentAttempts.current.get(attemptKey)
        ?? loadAttachmentAttempt(attemptKey);
      const now = Date.now();
      const attempt = previous && now - previous.startedAt < ATTACHMENT_RETRY_MS
        ? previous
        : { id: crypto.randomUUID(), startedAt: now };
      attachmentAttempts.current.set(attemptKey, attempt);
      saveAttachmentAttempt(attemptKey, attempt);

      if (!attempt.attachmentId) {
        const presigned = await protectedRequest<{
          attachment: { id: string };
          uploaded: boolean;
          uploadUrl: string;
          method: string;
          headers: Record<string, string>;
        }>(`/api/chat/conversations/${activeId}/attachments/presign`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            clientUploadId: attempt.id,
            fileName: file.name,
            mimeType: file.type,
            sizeBytes: file.size,
          }),
        });

        if (!presigned.uploaded) {
          const upload = await fetch(presigned.uploadUrl, {
            method: presigned.method,
            headers: presigned.headers,
            body: file,
          });
          // The first PUT may have reached storage before its response was lost.
          if (!upload.ok && upload.status !== 409 && upload.status !== 412) {
            throw new RequestError(upload.status, 'Could not upload the file to private storage.');
          }
          await protectedRequest(
            `/api/chat/conversations/${activeId}/attachments/${presigned.attachment.id}/confirm`,
            { method: 'POST' },
          );
        }

        attempt.attachmentId = presigned.attachment.id;
        saveAttachmentAttempt(attemptKey, attempt);
      }

      const sent = await protectedRequest<ChatMessage>(
        `/api/chat/conversations/${activeId}/messages`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            clientMessageId: attempt.id,
            attachmentId: attempt.attachmentId,
          }),
        },
      );
      saveAttachmentAttempt(attemptKey);
      attachmentAttempts.current.delete(attemptKey);
      setRetryFile(undefined);
      setMessages((prev) => mergeMessages(prev, [sent], 'append'));
      onMessage(sent);
    } catch (problem) {
      if (attemptKey && problem instanceof RequestError && ['ATTACHMENT_UPLOAD_EXPIRED', 'ATTACHMENT_UPLOAD_INVALID', 'ATTACHMENT_UPLOAD_UNAVAILABLE'].includes(problem.code ?? '')) {
        saveAttachmentAttempt(attemptKey);
        attachmentAttempts.current.delete(attemptKey);
      }
      setError(errorMessage(problem));
      onReloadConversations();
    } finally {
      uploadInProgress.current = false;
      setUploading(false);
    }
  }

  async function endConsultation() {
    const appointmentId = conversation.activeAppointmentId;
    if (!appointmentId || endingConsultation) return;
    setEndingConsultation(true);
    setError('');
    shouldScrollBottomRef.current = true;
    try {
      await bookingRequest(`/${appointmentId}/complete`, { method: 'POST' });
      setConfirmingEnd(false);
      setStatusNotice(
        'Consultation ended. The appointment is marked Completed, and patient chat and calls are now closed.',
      );
      onReloadConversations();
      const page = await protectedRequest<MessagesPage>(
        `/api/chat/conversations/${activeId}/messages?limit=30`,
      ).catch(() => undefined);
      if (page && mounted.current) {
        setMessages((prev) =>
          mergeMessages([...page.data].reverse(), prev, 'append'),
        );
      }
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      if (mounted.current) setEndingConsultation(false);
    }
  }

  async function openAttachment(attachmentId: string) {
    if (!activeId) return;
    setError('');
    try {
      const result = await protectedRequest<{ downloadUrl: string }>(
        `/api/chat/conversations/${activeId}/attachments/${attachmentId}/download-url`,
      );
      const parsed = new URL(result.downloadUrl);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('Unsafe download URL.');
      }
      if (mounted.current)
        window.open(parsed.toString(), '_blank', 'noopener,noreferrer');
    } catch (problem) {
      setError(errorMessage(problem));
    }
  }

  return (
    <>
      <div className="chat-thread-header">
        <div className="chat-thread-title">
          <ChatAvatar
            name={counterpartName}
            avatar={counterpartAvatar}
            size={42}
          />
          <div className="chat-thread-identity">
            <div className="chat-thread-name-row">
              <h2 dir="auto">{counterpartName}</h2>
              <span
                className="conversation-status-pill"
                data-open={canSend ? 'true' : 'false'}
              >
                {canSend ? 'Active consultation' : 'Consultation ended'}
              </span>
            </div>
            <span className="muted-note">{counterpartMeta}</span>
          </div>
        </div>
        <div className="booking-actions">
          {canSend && conversation.activeAppointmentId && (
            <Link
              href={`/calls/${conversation.activeAppointmentId}`}
              className="button secondary chat-header-action"
            >
              <Video size={16} aria-hidden="true" /> Call room
            </Link>
          )}
          {canDoctorEnd && (
            <button
              type="button"
              className="button secondary call-end-button chat-header-action"
              disabled={endingConsultation}
              onClick={() => setConfirmingEnd((open) => !open)}
            >
              <CheckCircle2 size={16} aria-hidden="true" /> End consultation
            </button>
          )}
        </div>
      </div>

      {error && (
        <p className="field-error chat-inline-alert" role="alert">
          {error}
        </p>
      )}
      {statusNotice && (
        <div
          className="appointment-banner chat-inline-alert"
          data-tone="success"
          role="status"
        >
          <p>{statusNotice}</p>
        </div>
      )}

      {canDoctorEnd && confirmingEnd && (
        <div
          className="consultation-confirm-bar chat-inline-alert"
          role="region"
          aria-label="Confirm ending consultation"
        >
          <p>
            End this consultation? This will terminate any active call, mark the
            appointment completed, and close patient messaging and calls.
          </p>
          <div className="booking-actions">
            <button
              type="button"
              className="button primary call-end-confirm"
              disabled={endingConsultation}
              onClick={() => void endConsultation()}
            >
              {endingConsultation
                ? 'Ending consultation…'
                : 'Confirm end consultation'}
            </button>
            <button
              type="button"
              className="button quiet"
              disabled={endingConsultation}
              onClick={() => setConfirmingEnd(false)}
            >
              Keep open
            </button>
          </div>
        </div>
      )}

      <div
        ref={threadRef}
        className="message-thread"
        aria-live="polite"
      >
        {hasMore && (
          <div className="chat-load-older">
            <button
              type="button"
              className="button quiet"
              disabled={loadingMessages}
              onClick={() => void loadOlder()}
            >
              {loadingMessages ? 'Loading…' : 'Load older messages'}
            </button>
          </div>
        )}

        {loadingMessages && !messages.length ? (
          <p role="status" className="chat-thread-empty">
            Loading messages…
          </p>
        ) : !messages.length ? (
          <p className="chat-thread-empty">
            {canSend
              ? 'No messages yet. Say hello below.'
              : 'No messages were exchanged during this consultation.'}
          </p>
        ) : (
          messages.map((msg, index) => {
            const currentDay = cairoDayKey(msg.createdAt);
            const prevDay =
              index > 0 ? cairoDayKey(messages[index - 1].createdAt) : null;
            const showDayDivider = currentDay !== prevDay;

            const mine = Boolean(viewerId && msg.senderId === viewerId);
            const isImage =
              isImageAttachment(msg.attachment) &&
              !failedImages.has(msg.attachment!.id);
            const previewSrc = msg.attachment
              ? `/api/chat/conversations/${activeId}/attachments/${msg.attachment.id}/preview`
              : '';

            return (
              <div key={msg.id} className="chat-message-group">
                {showDayDivider && (
                  <div className="chat-day-divider">
                    <span>{formatDayDivider(msg.createdAt)}</span>
                  </div>
                )}

                {msg.type === 'SYSTEM' ? (
                  <article className="message-system" role="status">
                    {msg.body && <p>{msg.body}</p>}
                    <time dateTime={msg.createdAt}>
                      {formatTimeOnly(msg.createdAt)}
                    </time>
                  </article>
                ) : (
                  <article
                    className={`message-bubble ${mine ? 'mine' : ''} ${
                      isImage ? 'has-image' : ''
                    }`}
                  >
                    {msg.attachment && isImage && (
                      <div className="chat-image-frame">
                        <button
                          type="button"
                          className="chat-image-trigger"
                          aria-label={`View full size image ${msg.attachment.fileName}`}
                          onClick={() =>
                            setLightbox({
                              src: previewSrc,
                              attachment: msg.attachment!,
                            })
                          }
                        >
                          <Image
                            src={previewSrc}
                            alt={msg.attachment.fileName}
                            width={340}
                            height={240}
                            unoptimized
                            loading="lazy"
                            className="chat-inline-image"
                            onError={() => {
                              setFailedImages((prev) =>
                                new Set(prev).add(msg.attachment!.id),
                              );
                            }}
                          />
                          <span className="chat-image-zoom-badge" aria-hidden="true">
                            <ZoomIn size={15} />
                          </span>
                        </button>
                        <button
                          type="button"
                          className="chat-image-download-btn"
                          aria-label={`Download ${msg.attachment.fileName}`}
                          title={`Download ${msg.attachment.fileName}`}
                          onClick={() => void openAttachment(msg.attachment!.id)}
                        >
                          <Download size={15} aria-hidden="true" />
                        </button>
                      </div>
                    )}

                    {msg.attachment && !isImage && (
                      <div className="chat-file-card">
                        <span className="chat-file-icon" aria-hidden="true">
                          <FileText size={18} />
                        </span>
                        <span className="chat-file-meta">
                          <strong title={msg.attachment.fileName}>
                            {msg.attachment.fileName}
                          </strong>
                          <span>{formatFileSize(msg.attachment.sizeBytes)}</span>
                        </span>
                        <button
                          type="button"
                          className="chat-file-download"
                          aria-label={`Download ${msg.attachment.fileName}`}
                          title={`Download ${msg.attachment.fileName}`}
                          onClick={() => void openAttachment(msg.attachment!.id)}
                        >
                          <Download size={16} aria-hidden="true" />
                        </button>
                      </div>
                    )}

                    {msg.body && (
                      <p className="message-text" dir="auto">
                        {msg.body}
                      </p>
                    )}

                    <time dateTime={msg.createdAt} className="message-time">
                      {formatTimeOnly(msg.createdAt)}
                    </time>
                  </article>
                )}
              </div>
            );
          })
        )}
      </div>

      {canSend && retryFile && !uploading && (
          <button type="button" className="button secondary" onClick={() => void sendAttachment(retryFile)}>
            Retry attachment
          </button>
      )}
      {canSend ? (
        <form onSubmit={sendText} className="chat-composer">
          <label
            htmlFor={fileId}
            className="chat-attach-button"
            title={uploading ? 'Uploading attachment…' : 'Attach image or PDF'}
            aria-disabled={uploading}
          >
            <ImagePlus size={19} aria-hidden="true" />
            <span className="sr-only">
              {uploading ? 'Uploading…' : 'Attach file'}
            </span>
          </label>
          <input
            ref={fileRef}
            id={fileId}
            type="file"
            accept="image/jpeg,image/png,image/webp,application/pdf"
            className="sr-only"
            disabled={uploading}
            onChange={(e) => void handleFileSelect(e)}
          />
          <label htmlFor={inputId} className="sr-only">
            Write a message
          </label>
          <textarea
            id={inputId}
            rows={1}
            maxLength={4000}
            value={draft}
            dir="auto"
            onKeyDown={handleComposerKeyDown}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={
              uploading ? 'Uploading attachment…' : 'Write a message…'
            }
          />
          <button
            type="submit"
            className="button primary chat-send-button"
            aria-label="Send message"
            disabled={sending || !draft.trim()}
          >
            <span>{sending ? 'Sending…' : 'Send'}</span>
            <Send size={15} aria-hidden="true" />
          </button>
        </form>
      ) : (
        <div className="consultation-closed-panel chat-closed-footer" role="status">
          <div className="consultation-closed-head">
            <Lock size={16} aria-hidden="true" />
            <strong>Consultation ended</strong>
          </div>
          <p>
            {isPatient
              ? 'This consultation has ended. Sending new messages, uploading attachments, and starting audio or video calls are closed. Your conversation history and shared files remain available above.'
              : 'This consultation has ended. Patient messaging and audio/video calls are closed until a new appointment is booked. Previous messages and files remain available for your records.'}
          </p>
          {isPatient && (
            <div className="booking-actions">
              <Link
                href={`/doctors/${conversation.doctorProfileId}`}
                className="button primary"
              >
                Book new appointment
              </Link>
              <Link
                href="/appointments?tab=completed"
                className="button secondary"
              >
                My appointments
              </Link>
            </div>
          )}
        </div>
      )}

      {lightbox && (
        <div
          className="chat-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={`Image preview: ${lightbox.attachment.fileName}`}
          onClick={() => setLightbox(null)}
        >
          <div
            className="chat-lightbox-panel"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="chat-lightbox-bar">
              <span className="chat-lightbox-name">
                {lightbox.attachment.fileName} (
                {formatFileSize(lightbox.attachment.sizeBytes)})
              </span>
              <div className="booking-actions">
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => void openAttachment(lightbox.attachment.id)}
                >
                  <Download size={16} aria-hidden="true" /> Download
                </button>
                <button
                  type="button"
                  className="button quiet"
                  aria-label="Close image preview"
                  onClick={() => setLightbox(null)}
                >
                  <X size={18} aria-hidden="true" />
                </button>
              </div>
            </div>
            <div className="chat-lightbox-stage">
              <Image
                src={lightbox.src}
                alt={lightbox.attachment.fileName}
                width={1200}
                height={900}
                unoptimized
                className="chat-lightbox-img"
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
