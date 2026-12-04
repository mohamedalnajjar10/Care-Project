'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import type {
  CallCredentials,
  CallSession,
  CallStatusResponse,
  StartCallResponse,
} from '../lib/booking';
import { errorMessage, protectedRequest } from '../lib/client-api';
import { connectNamespaceSocket } from '../lib/realtime';

interface SignalPacket {
  callId: string;
  senderUserId: string;
  signal:
    | { type: 'offer'; sdp: string }
    | { type: 'answer'; sdp: string }
    | { type: 'candidate'; candidate: RTCIceCandidateInit };
}

export function CallRoom({
  appointmentId,
  currentUserId,
}: {
  appointmentId: string;
  currentUserId?: string;
}) {
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const socketRef = useRef<Socket | null>(null);

  const [statusData, setStatusData] = useState<CallStatusResponse>();
  const [credentials, setCredentials] = useState<CallCredentials>();
  const [error, setError] = useState('');
  const [mediaNotice, setMediaNotice] = useState('');
  const [hasLocalAudio, setHasLocalAudio] = useState(false);
  const [muted, setMuted] = useState(false);
  const [mutating, setMutating] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const cleanupMedia = useCallback(() => {
    if (pcRef.current) {
      pcRef.current.close();
      pcRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) track.stop();
      streamRef.current = null;
    }
    setHasLocalAudio(false);
    if (localVideoRef.current) localVideoRef.current.srcObject = null;
    if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;
  }, []);

  const setupWebRtcSession = useCallback(
    async (session: CallSession, creds: CallCredentials, initiator: boolean) => {
      if (creds.provider !== 'webrtc' || !socketRef.current) return;
      cleanupMedia();

      socketRef.current.emit('joinCall', { callId: session.id });

      let localStream: MediaStream | null = null;
      if (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia) {
        try {
          localStream = await navigator.mediaDevices.getUserMedia({
            audio: true,
            video: session.callType === 'VIDEO',
          });
          streamRef.current = localStream;
          setHasLocalAudio(localStream.getAudioTracks().length > 0);
          if (localVideoRef.current) {
            localVideoRef.current.srcObject = localStream;
          }
          setMediaNotice('');
        } catch {
          setMediaNotice(
            'Camera/microphone unavailable or denied; connected in signaling-only mode.',
          );
        }
      }

      if (typeof RTCPeerConnection === 'undefined') return;
      const pc = new RTCPeerConnection({
        iceServers: creds.iceServers ?? [],
      });
      pcRef.current = pc;

      if (localStream) {
        for (const track of localStream.getTracks()) {
          pc.addTrack(track, localStream);
        }
      }

      pc.ontrack = (event) => {
        if (remoteVideoRef.current && event.streams[0]) {
          remoteVideoRef.current.srcObject = event.streams[0];
        }
      };

      pc.onicecandidate = (event) => {
        if (!event.candidate || !socketRef.current) return;
        socketRef.current.emit('signal', {
          callId: session.id,
          signal: {
            type: 'candidate',
            candidate: event.candidate.toJSON(),
          },
        });
      };

      if (initiator) {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        socketRef.current.emit('signal', {
          callId: session.id,
          signal: { type: 'offer', sdp: offer.sdp ?? '' },
        });
      }
    },
    [cleanupMedia],
  );

  useEffect(() => {
    const controller = new AbortController();

    protectedRequest<CallStatusResponse>(
      `/api/calls/appointments/${appointmentId}`,
      { signal: controller.signal },
    )
      .then(setStatusData)
      .catch((problem) => {
        if (!controller.signal.aborted) setError(errorMessage(problem));
      });

    void connectNamespaceSocket('/calls', controller.signal)
      .then((socket) => {
        if (controller.signal.aborted) {
          socket.disconnect();
          return;
        }
        socketRef.current = socket;

        socket.on('call:incoming', (session: CallSession) => {
          if (session.appointmentId !== appointmentId) return;
          setStatusData((prev) => (prev ? { ...prev, session } : prev));
        });

        socket.on('call:state', (session: CallSession) => {
          if (session.appointmentId !== appointmentId) return;
          setStatusData((prev) => (prev ? { ...prev, session } : prev));
          if (session.status === 'ENDED' || session.status === 'MISSED') {
            cleanupMedia();
          }
        });

        socket.on('signal', async (packet: SignalPacket) => {
          const pc = pcRef.current;
          if (!pc || packet.senderUserId === currentUserId) return;
          try {
            if (packet.signal.type === 'offer') {
              await pc.setRemoteDescription({
                type: 'offer',
                sdp: packet.signal.sdp,
              });
              const answer = await pc.createAnswer();
              await pc.setLocalDescription(answer);
              socket.emit('signal', {
                callId: packet.callId,
                signal: { type: 'answer', sdp: answer.sdp ?? '' },
              });
            } else if (packet.signal.type === 'answer') {
              await pc.setRemoteDescription({
                type: 'answer',
                sdp: packet.signal.sdp,
              });
            } else if (packet.signal.type === 'candidate') {
              await pc.addIceCandidate(packet.signal.candidate);
            }
          } catch {
            // Ignore stale or out-of-order signaling frames.
          }
        });
      })
      .catch(() => {
        // Call status stays readable even if realtime socket fails to connect.
      });

    return () => {
      controller.abort();
      cleanupMedia();
      socketRef.current?.disconnect();
      socketRef.current = null;
    };
  }, [appointmentId, attempt, cleanupMedia, currentUserId]);

  async function startCall(callType: 'AUDIO' | 'VIDEO') {
    if (mutating) return;
    setMutating(true);
    setError('');
    try {
      const response = await protectedRequest<StartCallResponse>(
        `/api/calls/appointments/${appointmentId}/start`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ callType }),
        },
      );
      setStatusData((prev) =>
        prev ? { ...prev, session: response.session } : prev,
      );
      setCredentials(response.credentials);
      await setupWebRtcSession(response.session, response.credentials, true);
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      setMutating(false);
    }
  }

  async function joinCall(callId: string) {
    if (mutating) return;
    setMutating(true);
    setError('');
    try {
      const response = await protectedRequest<StartCallResponse>(
        `/api/calls/${callId}/join`,
        { method: 'POST' },
      );
      setStatusData((prev) =>
        prev ? { ...prev, session: response.session } : prev,
      );
      setCredentials(response.credentials);
      await setupWebRtcSession(response.session, response.credentials, false);
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      setMutating(false);
    }
  }

  async function endCall(callId: string) {
    if (mutating) return;
    setMutating(true);
    setError('');
    try {
      const ended = await protectedRequest<CallSession>(
        `/api/calls/${callId}/end`,
        { method: 'POST' },
      );
      cleanupMedia();
      setCredentials(undefined);
      setStatusData((prev) =>
        prev ? { ...prev, session: ended } : prev,
      );
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      setMutating(false);
    }
  }

  function toggleMute() {
    if (!streamRef.current) return;
    const next = !muted;
    for (const track of streamRef.current.getAudioTracks()) {
      track.enabled = !next;
    }
    setMuted(next);
  }

  const session = statusData?.session;
  const activeOrRinging =
    session && (session.status === 'RINGING' || session.status === 'ACTIVE');

  return (
    <main id="main" className="shell directory">
      <div className="booking-actions">
        <h1>Consultation call</h1>
        <Link href="/appointments" className="button quiet">
          Back to appointments
        </Link>
      </div>

      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      {mediaNotice && (
        <p className="state-panel" role="status">
          {mediaNotice}
        </p>
      )}

      {!statusData ? (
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
          <p role="status">Checking call eligibility…</p>
        )
      ) : (
        <div className="appointment-list">
          <section className="profile-panel">
            <h2>Visit call status</h2>
            <p className="badge-row">
              <span className="status-badge">
                {statusData.eligible ? 'Call window open' : 'Unavailable now'}
              </span>
              {session && (
                <span className="fee-chip">
                  {session.callType} · {session.status}
                </span>
              )}
            </p>
            <p className="muted-note">
              Call window:{' '}
              {new Intl.DateTimeFormat('en', {
                dateStyle: 'medium',
                timeStyle: 'short',
              }).format(new Date(statusData.windowStart))}{' '}
              to{' '}
              {new Intl.DateTimeFormat('en', {
                timeStyle: 'short',
              }).format(new Date(statusData.windowEnd))}
            </p>
            {!statusData.eligible && (
              <p>
                {statusData.reason === 'CALL_PAYMENT_REQUIRED'
                  ? 'Calls unlock once the appointment is confirmed and paid.'
                  : 'Calls open 5 minutes before the appointment and close 30 minutes after start.'}
              </p>
            )}

            {statusData.eligible && (
              <div className="booking-actions">
                {!activeOrRinging && (
                  <>
                    <button
                      type="button"
                      className="button primary"
                      disabled={mutating}
                      onClick={() => void startCall('VIDEO')}
                    >
                      Start video call
                    </button>
                    <button
                      type="button"
                      className="button secondary"
                      disabled={mutating}
                      onClick={() => void startCall('AUDIO')}
                    >
                      Start audio call
                    </button>
                  </>
                )}
                {activeOrRinging && !credentials && (
                  <button
                    type="button"
                    className="button primary"
                    disabled={mutating}
                    onClick={() => void joinCall(session.id)}
                  >
                    Join {session.callType.toLowerCase()} call
                  </button>
                )}
                {credentials && hasLocalAudio && (
                  <button
                    type="button"
                    className="button secondary"
                    onClick={toggleMute}
                  >
                    {muted ? 'Unmute microphone' : 'Mute microphone'}
                  </button>
                )}
                {activeOrRinging && (
                  <button
                    type="button"
                    className="button quiet"
                    disabled={mutating}
                    onClick={() => void endCall(session.id)}
                  >
                    End call
                  </button>
                )}
              </div>
            )}
          </section>

          {credentials && (
            <section className="profile-panel">
              <h2>Room: {credentials.roomName}</h2>
              {credentials.provider === 'livekit' ? (
                <p role="status">
                  Connected via LiveKit room ({credentials.roomName}).
                </p>
              ) : (
                <div className="call-video-grid">
                  <div>
                    <p>You</p>
                    <video
                      ref={localVideoRef}
                      autoPlay
                      muted
                      playsInline
                      className="call-video"
                    />
                  </div>
                  <div>
                    <p>Participant</p>
                    <video
                      ref={remoteVideoRef}
                      autoPlay
                      playsInline
                      className="call-video"
                    />
                  </div>
                </div>
              )}
            </section>
          )}
        </div>
      )}
    </main>
  );
}
