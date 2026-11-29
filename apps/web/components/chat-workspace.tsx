'use client';

import Link from 'next/link';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import type {
  ChatConversation,
  ChatMessage,
  MessagesPage,
} from '../lib/booking';
import { errorMessage, protectedRequest } from '../lib/client-api';
import { connectNamespaceSocket } from '../lib/realtime';

const ALLOWED_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
]);
const MAX_BYTES = 10 * 1024 * 1024;

function newClientMessageId(): string {
  return `msg_${crypto.randomUUID().replace(/-/g, '')}`;
}

function mergeMessages(
  existing: ChatMessage[],
  incoming: ChatMessage[],
  mode: 'prepend' | 'append',
): ChatMessage[] {
  const seen = new Set<string>();
  const combined =
    mode === 'prepend' ? [...incoming, ...existing] : [...existing, ...incoming];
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

export function ChatWorkspace({
  currentUserId,
  initialDoctorProfileId,
  initialConversationId,
}: {
  currentUserId?: string;
  initialDoctorProfileId?: string;
  initialConversationId?: string;
}) {
  const inputId = useId();
  const fileId = useId();
  const fileRef = useRef<HTMLInputElement>(null);

  const [viewerId, setViewerId] = useState(currentUserId ?? '');
  const [conversations, setConversations] = useState<ChatConversation[]>();
  const [activeId, setActiveId] = useState<string>('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<{
    createdAt: string;
    id: string;
  } | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [attempt, setAttempt] = useState(0);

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

        const list = await protectedRequest<{ data: ChatConversation[] }>(
          '/api/chat/conversations',
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setConversations(list.data);

        const preferred =
          list.data.find((c) => c.id === initialConversationId) ??
          list.data.find((c) => c.doctorProfileId === initialDoctorProfileId) ??
          list.data[0];
        if (preferred) {
          setActiveId((prev) => prev || preferred.id);
        }
      } catch (problem) {
        if (!controller.signal.aborted) setError(errorMessage(problem));
      }
    }

    void bootstrap();
    return () => controller.abort();
  }, [
    attempt,
    currentUserId,
    initialConversationId,
    initialDoctorProfileId,
  ]);

  useEffect(() => {
    if (!activeId) return;
    const controller = new AbortController();
    let activeSocket:
      | {
          emit: (event: string, data: unknown) => void;
          on: (event: string, fn: (payload: ChatMessage) => void) => void;
          disconnect: () => void;
        }
      | undefined;

    async function loadMessages() {
      setLoadingMessages(true);
      try {
        const page = await protectedRequest<MessagesPage>(
          `/api/chat/conversations/${activeId}/messages?limit=30`,
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setMessages([...page.data].reverse());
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
        socket.emit('joinConversation', { conversationId: activeId });
        socket.on('message', (incoming: ChatMessage) => {
          if (incoming.conversationId !== activeId) return;
          setMessages((prev) => mergeMessages(prev, [incoming], 'append'));
          setConversations((prev) =>
            prev?.map((conv) =>
              conv.id === activeId
                ? {
                    ...conv,
                    lastMessageAt: incoming.createdAt,
                    lastMessage: {
                      id: incoming.id,
                      senderId: incoming.senderId,
                      type: incoming.type,
                      body: incoming.body,
                      createdAt: incoming.createdAt,
                    },
                  }
                : conv,
            ),
          );
        });
      })
      .catch(() => {
        // REST delivery & manual reload keep chat functional if WebSocket is blocked.
      });

    return () => {
      controller.abort();
      activeSocket?.disconnect();
    };
  }, [activeId]);

  async function loadOlder() {
    if (!activeId || !nextCursor || loadingMessages) return;
    setLoadingMessages(true);
    setError('');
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

  async function sendText(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = draft.trim();
    if (!activeId || !body || sending) return;
    setSending(true);
    setError('');
    try {
      const sent = await protectedRequest<ChatMessage>(
        `/api/chat/conversations/${activeId}/messages`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            clientMessageId: newClientMessageId(),
            body,
          }),
        },
      );
      setDraft('');
      setMessages((prev) => mergeMessages(prev, [sent], 'append'));
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      setSending(false);
    }
  }

  async function handleFileSelect(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !activeId || uploading) return;

    if (!ALLOWED_TYPES.has(file.type)) {
      setError('Only JPEG, PNG, WebP images and PDF documents are supported.');
      return;
    }
    if (file.size <= 0 || file.size > MAX_BYTES) {
      setError('Attachment size must be between 1 byte and 10 MB.');
      return;
    }

    setUploading(true);
    setError('');
    try {
      const presigned = await protectedRequest<{
        attachment: { id: string };
        uploadUrl: string;
        method: string;
        headers: Record<string, string>;
      }>(`/api/chat/conversations/${activeId}/attachments/presign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: file.name,
          mimeType: file.type,
          sizeBytes: file.size,
        }),
      });

      const uploadResponse = await fetch(presigned.uploadUrl, {
        method: presigned.method || 'PUT',
        headers: presigned.headers,
        body: file,
      });
      if (!uploadResponse.ok) {
        throw new Error('Could not upload the file to private storage.');
      }

      await protectedRequest(
        `/api/chat/conversations/${activeId}/attachments/${presigned.attachment.id}/confirm`,
        { method: 'POST' },
      );

      const sent = await protectedRequest<ChatMessage>(
        `/api/chat/conversations/${activeId}/messages`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            clientMessageId: newClientMessageId(),
            attachmentId: presigned.attachment.id,
          }),
        },
      );
      setMessages((prev) => mergeMessages(prev, [sent], 'append'));
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      setUploading(false);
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
      window.open(parsed.toString(), '_blank', 'noopener,noreferrer');
    } catch (problem) {
      setError(errorMessage(problem));
    }
  }

  const activeConversation = conversations?.find((c) => c.id === activeId);

  return (
    <main id="main" className="shell directory">
      <h1>Messages</h1>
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
      ) : !conversations.length ? (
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
        <div className="chat-layout">
          <aside className="profile-panel chat-sidebar" aria-label="Conversations">
            <h2>Conversations</h2>
            <ul className="conversation-list">
              {conversations.map((conv) => {
                const isPatient = viewerId === conv.patientId;
                const counterpart = isPatient
                  ? conv.doctorProfile.user.fullName
                  : conv.patient.fullName;
                const subtitle = isPatient
                  ? conv.doctorProfile.hospitalName
                  : conv.doctorProfile.specialty?.name || 'Patient';
                return (
                  <li key={conv.id}>
                    <button
                      type="button"
                      className={`conversation-button ${
                        conv.id === activeId ? 'active' : ''
                      }`}
                      onClick={() => {
                        setError('');
                        setActiveId(conv.id);
                      }}
                    >
                      <strong>{counterpart}</strong>
                      <div className="muted-note">{subtitle}</div>
                      {conv.lastMessage?.body && (
                        <div className="muted-note">
                          {conv.lastMessage.body.slice(0, 60)}
                        </div>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </aside>

          <section className="profile-panel chat-main" aria-label="Chat thread">
            {activeConversation ? (
              <>
                <div className="booking-actions">
                  <h2>
                    {viewerId === activeConversation.patientId
                      ? activeConversation.doctorProfile.user.fullName
                      : activeConversation.patient.fullName}
                  </h2>
                  {hasMore && (
                    <button
                      type="button"
                      className="button secondary"
                      disabled={loadingMessages}
                      onClick={() => void loadOlder()}
                    >
                      Load older messages
                    </button>
                  )}
                </div>

                <div className="message-thread" aria-live="polite">
                  {loadingMessages && !messages.length ? (
                    <p role="status">Loading messages…</p>
                  ) : !messages.length ? (
                    <p>No messages yet. Say hello below.</p>
                  ) : (
                    messages.map((msg) => {
                      const mine = Boolean(viewerId && msg.senderId === viewerId);
                      return (
                        <article
                          key={msg.id}
                          className={`message-bubble ${mine ? 'mine' : ''}`}
                        >
                          {msg.body && <p>{msg.body}</p>}
                          {msg.attachment && (
                            <p>
                              <button
                                type="button"
                                className="button quiet"
                                onClick={() =>
                                  void openAttachment(msg.attachment!.id)
                                }
                              >
                                Download {msg.attachment.fileName} (
                                {Math.max(
                                  1,
                                  Math.round(msg.attachment.sizeBytes / 1024),
                                )}{' '}
                                KB)
                              </button>
                            </p>
                          )}
                          <time
                            dateTime={msg.createdAt}
                            className="muted-note"
                          >
                            {new Intl.DateTimeFormat('en', {
                              dateStyle: 'short',
                              timeStyle: 'short',
                            }).format(new Date(msg.createdAt))}
                          </time>
                        </article>
                      );
                    })
                  )}
                </div>

                <form onSubmit={(e) => void sendText(e)} className="form-stack">
                  <label htmlFor={inputId}>Write a message</label>
                  <textarea
                    id={inputId}
                    rows={2}
                    maxLength={4000}
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    placeholder="Type a message…"
                  />
                  <div className="booking-actions">
                    <button
                      type="submit"
                      className="button primary"
                      disabled={sending || !draft.trim()}
                    >
                      {sending ? 'Sending…' : 'Send message'}
                    </button>
                    <label
                      htmlFor={fileId}
                      className="button secondary"
                      aria-disabled={uploading}
                    >
                      {uploading ? 'Uploading…' : 'Attach file'}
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
                  </div>
                </form>
              </>
            ) : (
              <p>Select a conversation to begin messaging.</p>
            )}
          </section>
        </div>
      )}
    </main>
  );
}
