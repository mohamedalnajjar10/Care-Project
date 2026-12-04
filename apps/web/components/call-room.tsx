'use client';

import {
  ArrowLeft,
  CheckCircle2,
  MessageSquare,
  Mic,
  MicOff,
  MonitorUp,
  PhoneOff,
  Video,
  VideoOff,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import {
  bookingRequest,
  formatCallWindow,
  type Appointment,
  type CallCredentials,
  type CallSession,
  type CallStatusResponse,
  type StartCallResponse,
} from '../lib/booking';
import { errorMessage, protectedRequest } from '../lib/client-api';
import {
  LiveKitCallController,
  type LiveKitTracksSnapshot,
} from '../lib/livekit-room';
import { connectNamespaceSocket } from '../lib/realtime';
import {
  acquireLocalMedia,
  createPeerInstanceId,
  emitJoinCallRoom,
  type IcePathInfo,
  inspectIcePath,
  mapPeerConnectionState,
  type PeerMediaState,
  peerMediaStateLabel,
  waitForSocketConnected,
} from '../lib/webrtc';

type CallSignal =
  | { type: 'ready'; instanceId?: string }
  | { type: 'offer'; sdp: string }
  | { type: 'answer'; sdp: string }
  | { type: 'candidate'; candidate: RTCIceCandidateInit };

interface SignalPacket {
  callId: string;
  fromUserId?: string;
  signal: CallSignal;
}

interface ActiveCallContext {
  session: CallSession;
  creds: CallCredentials;
  isOfferer: boolean;
  instanceId: string;
}

export function CallRoom({
  appointmentId,
  currentUserId,
  isDoctor = false,
  backHref = '/appointments',
}: {
  appointmentId: string;
  currentUserId?: string;
  isDoctor?: boolean;
  backHref?: string;
}) {
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const remoteAudioRef = useRef<HTMLAudioElement>(null);

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const lkRef = useRef<LiveKitCallController | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const socketPromiseRef = useRef<Promise<Socket> | null>(null);

  const activeCallRef = useRef<ActiveCallContext | null>(null);
  const mediaCallIdRef = useRef<string | null>(null);
  const mediaAttemptRef = useRef(0);
  const pendingCandidatesRef = useRef<RTCIceCandidateInit[]>([]);
  const pendingReadyRef = useRef<{ callId: string; instanceId?: string } | null>(
    null,
  );
  const remoteInstanceIdRef = useRef<string | null>(null);
  const makingOfferRef = useRef(false);
  const statsTimerRef = useRef<number | null>(null);
  const peerStateRef = useRef<PeerMediaState>('idle');

  const [statusData, setStatusData] = useState<CallStatusResponse>();
  const [credentials, setCredentials] = useState<CallCredentials>();
  const [lkTracks, setLkTracks] = useState<LiveKitTracksSnapshot | null>(null);
  const [error, setError] = useState('');
  const [mediaError, setMediaError] = useState('');
  const [mediaNotice, setMediaNotice] = useState('');
  const [peerState, setPeerState] = useState<PeerMediaState>('idle');
  const [icePath, setIcePath] = useState<IcePathInfo | null>(null);
  const [socketConnected, setSocketConnected] = useState(false);

  const [hasLocalAudio, setHasLocalAudio] = useState(false);
  const [hasLocalVideo, setHasLocalVideo] = useState(false);
  const [hasRemoteMedia, setHasRemoteMedia] = useState(false);
  const [muted, setMuted] = useState(false);
  const [cameraOff, setCameraOff] = useState(false);
  const [screenSharing, setScreenSharing] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [mutating, setMutating] = useState(false);
  const [confirmingComplete, setConfirmingComplete] = useState(false);
  const [completionNotice, setCompletionNotice] = useState('');
  const [attempt, setAttempt] = useState(0);

  const updatePeerState = useCallback((next: PeerMediaState) => {
    peerStateRef.current = next;
    setPeerState(next);
  }, []);

  const stopStatsPolling = useCallback(() => {
    if (statsTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearInterval(statsTimerRef.current);
      statsTimerRef.current = null;
    }
  }, []);

  const closePeerConnectionOnly = useCallback(() => {
    stopStatsPolling();
    pendingCandidatesRef.current = [];
    makingOfferRef.current = false;
    remoteStreamRef.current = null;
    setHasRemoteMedia(false);
    setIcePath(null);
    if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;
    if (remoteAudioRef.current) remoteAudioRef.current.srcObject = null;

    const pc = pcRef.current;
    if (pc) {
      pc.onicecandidate = null;
      pc.ontrack = null;
      pc.onconnectionstatechange = null;
      pc.oniceconnectionstatechange = null;
      pc.close();
      pcRef.current = null;
    }
  }, [stopStatsPolling]);

  const cleanupMedia = useCallback(() => {
    mediaAttemptRef.current += 1;
    mediaCallIdRef.current = null;
    closePeerConnectionOnly();
    if (lkRef.current) {
      lkRef.current.disconnect();
      lkRef.current = null;
    }
    setLkTracks(null);
    activeCallRef.current = null;
    pendingReadyRef.current = null;
    remoteInstanceIdRef.current = null;
    updatePeerState('idle');

    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) track.stop();
      streamRef.current = null;
    }
    setHasLocalAudio(false);
    setHasLocalVideo(false);
    setMuted(false);
    setCameraOff(false);
    setScreenSharing(false);
    setMediaError('');
    setMediaNotice('');
    if (localVideoRef.current) localVideoRef.current.srcObject = null;
  }, [closePeerConnectionOnly, updatePeerState]);

  const session = statusData?.session;
  const appointmentStartsAt = statusData?.appointmentStartsAt;

  useEffect(() => {
    if (!isDoctor || !appointmentStartsAt) return;
    const startsAt = Date.parse(appointmentStartsAt);
    if (!Number.isFinite(startsAt)) return;
    let timer: number;
    function updateAtStart() {
      const now = Date.now();
      if (now >= startsAt) {
        setNowTick(now);
        return;
      }
      timer = window.setTimeout(
        updateAtStart,
        Math.min(startsAt - now, 2_147_483_647),
      );
    }
    timer = window.setTimeout(updateAtStart, 0);
    return () => window.clearTimeout(timer);
  }, [appointmentStartsAt, isDoctor]);

  useEffect(() => {
    if (!session || (session.status !== 'RINGING' && session.status !== 'ACTIVE')) {
      return;
    }
    const deadline = Date.parse(session.expiresAt);
    const timer = window.setTimeout(() => {
      if (mediaCallIdRef.current === session.id) {
        cleanupMedia();
        setCredentials(undefined);
      }
      setStatusData((current) => {
        if (!current || current.session?.id !== session.id ||
            (current.session.status !== 'RINGING' && current.session.status !== 'ACTIVE')) {
          return current;
        }
        return {
          ...current,
          eligible: false,
          reason: 'CALL_WINDOW_CLOSED',
          session: {
            ...current.session,
            status: current.session.status === 'ACTIVE' ? 'ENDED' : 'MISSED',
            endedAt: session.expiresAt,
          },
        };
      });
    }, Math.max(0, deadline - Date.now()));
    return () => window.clearTimeout(timer);
  }, [cleanupMedia, session]);

  const flushPendingCandidates = useCallback(async (pc: RTCPeerConnection) => {
    const queued = pendingCandidatesRef.current.splice(0);
    for (const candidate of queued) {
      try {
        await pc.addIceCandidate(candidate);
      } catch {
        // Ignore stale candidates after renegotiation.
      }
    }
  }, []);

  const createPeerConnection = useCallback(
    (
      session: CallSession,
      creds: CallCredentials,
      localStream: MediaStream | null,
      socket: Socket,
      isOfferer: boolean,
    ): RTCPeerConnection | null => {
      closePeerConnectionOnly();
      if (typeof RTCPeerConnection === 'undefined') {
        updatePeerState('unavailable');
        return null;
      }

      const pc = new RTCPeerConnection({
        iceServers: creds.iceServers ?? [],
      });
      pcRef.current = pc;
      updatePeerState('waiting-peer');

      const hasAudioTrack = Boolean(localStream?.getAudioTracks().length);
      const hasVideoTrack = Boolean(localStream?.getVideoTracks().length);

      if (localStream) {
        for (const track of localStream.getTracks()) {
          pc.addTrack(track, localStream);
        }
      }
      if (!hasAudioTrack) {
        pc.addTransceiver('audio', { direction: 'recvonly' });
      }
      if (session.callType === 'VIDEO' && !hasVideoTrack) {
        pc.addTransceiver('video', { direction: 'recvonly' });
      }
      // Keep an active BUNDLE transport so ICE/TURN connectivity can verify even in receive-only fallback.
      if (isOfferer && typeof pc.createDataChannel === 'function') {
        pc.createDataChannel('cure-signal-check');
      }

      const syncRemoteState = () => {
        const currentStream = remoteStreamRef.current;
        const live = Boolean(
          currentStream
            ?.getTracks()
            .some((track) => track.readyState === 'live'),
        );
        setHasRemoteMedia(live);
      };

      pc.ontrack = (event) => {
        const stream =
          event.streams[0] ?? remoteStreamRef.current ?? new MediaStream();
        if (!stream.getTracks().some((t) => t.id === event.track.id)) {
          stream.addTrack(event.track);
        }
        remoteStreamRef.current = stream;
        if (session.callType === 'VIDEO' && remoteVideoRef.current) {
          remoteVideoRef.current.srcObject = stream;
        } else if (session.callType === 'AUDIO' && remoteAudioRef.current) {
          remoteAudioRef.current.srcObject = stream;
        }
        event.track.onended = syncRemoteState;
        syncRemoteState();
      };

      pc.onicecandidate = (event) => {
        if (!event.candidate || !socket.connected) return;
        socket.emit('signal', {
          callId: session.id,
          signal: {
            type: 'candidate',
            candidate: event.candidate.toJSON(),
          },
        });
      };

      const handleStateChange = () => {
        const next = mapPeerConnectionState(
          pc.connectionState,
          pc.iceConnectionState,
          peerStateRef.current,
        );
        if (next === peerStateRef.current) return;
        updatePeerState(next);

        if (next === 'connected') {
          void inspectIcePath(pc).then((info) => {
            if (pcRef.current === pc && info) setIcePath(info);
          });
          stopStatsPolling();
          if (typeof window !== 'undefined') {
            statsTimerRef.current = window.setInterval(() => {
              if (pcRef.current !== pc) return;
              void inspectIcePath(pc).then((info) => {
                if (pcRef.current === pc && info) setIcePath(info);
              });
            }, 4000);
          }
        } else {
          stopStatsPolling();
          if (next === 'failed') {
            setMediaNotice('');
          }
        }
      };

      pc.onconnectionstatechange = handleStateChange;
      pc.oniceconnectionstatechange = handleStateChange;
      return pc;
    },
    [closePeerConnectionOnly, stopStatsPolling, updatePeerState],
  );

  const sendOffer = useCallback(
    async (callId: string) => {
      const pc = pcRef.current;
      const socket = socketRef.current;
      if (!pc || !socket || !socket.connected || makingOfferRef.current) return;
      if (pc.signalingState !== 'stable') return;

      makingOfferRef.current = true;
      try {
        const offer = await pc.createOffer();
        if (pcRef.current !== pc || pc.signalingState !== 'stable') return;
        await pc.setLocalDescription(offer);
        socket.emit('signal', {
          callId,
          signal: { type: 'offer', sdp: offer.sdp ?? '' },
        });
        updatePeerState('connecting');
      } catch {
        // Keep session recoverable on Retry media.
      } finally {
        makingOfferRef.current = false;
      }
    },
    [updatePeerState],
  );

  const ensureRealtimeSocket = useCallback(async (): Promise<Socket> => {
    if (socketRef.current) {
      await waitForSocketConnected(socketRef.current);
      return socketRef.current;
    }
    if (socketPromiseRef.current) {
      const socket = await socketPromiseRef.current;
      await waitForSocketConnected(socket);
      return socket;
    }
    throw new Error('Signaling connection is unavailable. Try reloading.');
  }, []);

  const setupWebRtcSession = useCallback(
    async (session: CallSession, creds: CallCredentials, initiator: boolean) => {
      if (Date.parse(session.expiresAt) <= Date.now()) return false;
      cleanupMedia();
      mediaCallIdRef.current = session.id;
      const attemptId = mediaAttemptRef.current;

      if (creds.provider === 'livekit') {
        if (!creds.url || !creds.token) {
          throw new Error('LiveKit room credentials are missing.');
        }
        const instanceId = createPeerInstanceId();
        activeCallRef.current = {
          session,
          creds,
          isOfferer: initiator,
          instanceId,
        };
        const controller = new LiveKitCallController({
          onPeerState: updatePeerState,
          onTracksChange: (snapshot) => {
            if (mediaAttemptRef.current !== attemptId) return;
            setLkTracks(snapshot);
            setHasLocalAudio(snapshot.hasLocalAudio);
            setHasLocalVideo(snapshot.hasLocalVideo);
            setMuted(snapshot.muted);
            setCameraOff(snapshot.cameraOff);
            setScreenSharing(snapshot.screenSharing);
            setHasRemoteMedia(snapshot.hasRemoteMedia);
          },
          onMediaNotice: (notice) => {
            if (mediaAttemptRef.current === attemptId) setMediaNotice(notice);
          },
          onMediaError: (err) => {
            if (mediaAttemptRef.current === attemptId) setMediaError(err);
          },
        });
        lkRef.current = controller;
        await controller.connect({
          url: creds.url,
          token: creds.token,
          callType: session.callType,
        });
        return mediaAttemptRef.current === attemptId;
      }

      updatePeerState('acquiring');

      const socket = await ensureRealtimeSocket();
      if (mediaAttemptRef.current !== attemptId) return false;
      await emitJoinCallRoom(socket, session.id);
      if (mediaAttemptRef.current !== attemptId) return false;

      const media = await acquireLocalMedia(session.callType);
      if (mediaAttemptRef.current !== attemptId || Date.parse(session.expiresAt) <= Date.now()) {
        media.stream?.getTracks().forEach((track) => track.stop());
        return false;
      }
      streamRef.current = media.stream;
      setHasLocalAudio(media.hasAudio);
      setHasLocalVideo(media.hasVideo);
      setMuted(false);
      setCameraOff(false);
      setMediaNotice(media.notice);
      setMediaError(media.mediaError);
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = media.stream;
      }

      const instanceId = createPeerInstanceId();
      const isOfferer = currentUserId
        ? session.initiatedById === currentUserId
        : initiator;

      activeCallRef.current = {
        session,
        creds,
        isOfferer,
        instanceId,
      };

      const pc = createPeerConnection(
        session,
        creds,
        media.stream,
        socket,
        isOfferer,
      );
      if (!pc) return true;

      socket.emit('signal', {
        callId: session.id,
        signal: { type: 'ready', instanceId },
      });

      if (
        isOfferer &&
        pendingReadyRef.current?.callId === session.id
      ) {
        remoteInstanceIdRef.current =
          pendingReadyRef.current.instanceId ?? null;
        pendingReadyRef.current = null;
        await sendOffer(session.id);
      }
      return mediaAttemptRef.current === attemptId;
    },
    [
      cleanupMedia,
      createPeerConnection,
      currentUserId,
      ensureRealtimeSocket,
      sendOffer,
      updatePeerState,
    ],
  );

  // Keep media element bindings synchronized whenever stream refs or UI layout change.
  useEffect(() => {
    if (credentials?.provider === 'livekit') return;
    if (localVideoRef.current && localVideoRef.current.srcObject !== streamRef.current) {
      localVideoRef.current.srcObject = streamRef.current;
    }
    const callType = statusData?.session?.callType;
    if (
      callType === 'VIDEO' &&
      remoteVideoRef.current &&
      remoteVideoRef.current.srcObject !== remoteStreamRef.current
    ) {
      remoteVideoRef.current.srcObject = remoteStreamRef.current;
    } else if (
      callType === 'AUDIO' &&
      remoteAudioRef.current &&
      remoteAudioRef.current.srcObject !== remoteStreamRef.current
    ) {
      remoteAudioRef.current.srcObject = remoteStreamRef.current;
    }
  }, [credentials, hasLocalVideo, hasRemoteMedia, statusData?.session?.callType]);

  // Attach/detach LiveKit tracks to media elements cleanly.
  useEffect(() => {
    if (credentials?.provider !== 'livekit' || !lkTracks) return;
    const localEl = localVideoRef.current;
    const remoteVideoEl = remoteVideoRef.current;
    const remoteAudioEl = remoteAudioRef.current;

    const localTrack = lkTracks.localVideoTrack;
    const mainRemoteVideo = lkTracks.remoteScreenTrack ?? lkTracks.remoteVideoTrack;
    const remoteAudio = lkTracks.remoteAudioTrack;

    if (localTrack && localEl) localTrack.attach(localEl);
    if (mainRemoteVideo && remoteVideoEl) mainRemoteVideo.attach(remoteVideoEl);
    if (remoteAudio && remoteAudioEl) remoteAudio.attach(remoteAudioEl);

    return () => {
      if (localTrack && localEl) localTrack.detach(localEl);
      if (mainRemoteVideo && remoteVideoEl) mainRemoteVideo.detach(remoteVideoEl);
      if (remoteAudio && remoteAudioEl) remoteAudio.detach(remoteAudioEl);
    };
  }, [credentials?.provider, lkTracks]);

  // Live call duration timer while the session is ACTIVE.
  useEffect(() => {
    if (session?.status !== 'ACTIVE' || !session.startedAt) return;
    const timer = window.setInterval(() => {
      setNowTick(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [session?.startedAt, session?.status]);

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

    const socketPromise = connectNamespaceSocket('/calls', controller.signal);
    socketPromiseRef.current = socketPromise;

    void socketPromise
      .then((socket) => {
        if (controller.signal.aborted) {
          socket.disconnect();
          return;
        }
        socketRef.current = socket;
        setSocketConnected(socket.connected);

        socket.on('connect', () => {
          setSocketConnected(true);
          const active = activeCallRef.current;
          void protectedRequest<CallStatusResponse>(
            `/api/calls/appointments/${appointmentId}`,
            { signal: controller.signal },
          )
            .then(async (status) => {
              if (controller.signal.aborted) return;
              setStatusData(status);
              if (!active || activeCallRef.current !== active) return;
              if (
                status.session?.id !== active.session.id ||
                (status.session.status !== 'ACTIVE' &&
                  status.session.status !== 'RINGING')
              ) {
                cleanupMedia();
                setCredentials(undefined);
                return;
              }
              await emitJoinCallRoom(socket, active.session.id);
              if (activeCallRef.current !== active || controller.signal.aborted)
                return;
              if (peerStateRef.current !== 'connected') {
                socket.emit('signal', {
                  callId: active.session.id,
                  signal: { type: 'ready', instanceId: active.instanceId },
                });
              }
            })
            .catch(() => {
              // Room may have ended while disconnected.
            });
        });

        socket.on('disconnect', () => {
          setSocketConnected(false);
        });

        socket.on('call:incoming', (session: CallSession) => {
          if (session.appointmentId !== appointmentId) return;
          setStatusData((prev) => (prev ? { ...prev, session } : prev));
        });

        socket.on('call:state', (session: CallSession) => {
          if (session.appointmentId !== appointmentId) return;
          const finished = session.status === 'ENDED' || session.status === 'MISSED';
          setStatusData((prev) =>
            prev && (!finished || prev.session?.id === session.id)
              ? { ...prev, session }
              : prev,
          );
          if (finished && mediaCallIdRef.current === session.id) {
            setCredentials(undefined);
            cleanupMedia();
          }
        });

        socket.on(
          'call:appointment-ended',
          (payload: {
            appointmentId: string;
            status: Appointment['status'];
          }) => {
            if (payload.appointmentId !== appointmentId) return;
            cleanupMedia();
            setCredentials(undefined);
            setConfirmingComplete(false);
            setStatusData((prev) =>
              prev
                ? {
                    ...prev,
                    eligible: false,
                    reason: 'CALL_APPOINTMENT_ENDED',
                    appointmentStatus: payload.status,
                    session:
                      prev.session &&
                      (prev.session.status === 'RINGING' ||
                        prev.session.status === 'ACTIVE')
                        ? {
                            ...prev.session,
                            status: 'ENDED',
                            endedAt: new Date().toISOString(),
                          }
                        : prev.session,
                  }
                : prev,
            );
            if (!isDoctor && payload.status === 'COMPLETED') {
              setCompletionNotice(
                'The doctor has ended this consultation. Audio/video calls and chat are now closed.',
              );
            }
          },
        );

        socket.on(
          'call:participant-left',
          (payload: { callId: string; userId: string }) => {
            const active = activeCallRef.current;
            if (!active || payload.callId !== active.session.id) return;
            if (payload.userId === currentUserId) return;
            setMediaNotice(
              'Participant left signaling — waiting for them to rejoin.',
            );
            if (peerStateRef.current !== 'connected') {
              updatePeerState('waiting-peer');
            }
          },
        );

        socket.on('signal', async (packet: SignalPacket) => {
          if (currentUserId && packet.fromUserId === currentUserId) return;

          const active = activeCallRef.current;
          if (!active || packet.callId !== active.session.id) {
            if (packet.signal.type === 'ready') {
              pendingReadyRef.current = {
                callId: packet.callId,
                instanceId: packet.signal.instanceId,
              };
            }
            return;
          }

          let pc = pcRef.current;
          if (!pc) return;

          try {
            if (packet.signal.type === 'ready') {
              setMediaNotice((prev) =>
                prev.startsWith('Participant left signaling') ? '' : prev,
              );
              const incomingInstanceId = packet.signal.instanceId ?? null;
              const isNewPeerInstance =
                remoteInstanceIdRef.current !== null &&
                incomingInstanceId !== null &&
                incomingInstanceId !== remoteInstanceIdRef.current;

              if (isNewPeerInstance && pc.remoteDescription) {
                const refreshed = createPeerConnection(
                  active.session,
                  active.creds,
                  streamRef.current,
                  socket,
                  active.isOfferer,
                );
                if (!refreshed) return;
                pc = refreshed;
              }

              const alreadySeenThisInstance =
                incomingInstanceId !== null &&
                incomingInstanceId === remoteInstanceIdRef.current;
              remoteInstanceIdRef.current = incomingInstanceId;

              if (active.isOfferer) {
                await sendOffer(active.session.id);
              } else if (!alreadySeenThisInstance && !pc.remoteDescription) {
                socket.emit('signal', {
                  callId: active.session.id,
                  signal: { type: 'ready', instanceId: active.instanceId },
                });
              }
              return;
            }

            if (packet.signal.type === 'offer') {
              if (pc.signalingState !== 'stable') {
                await pc.setLocalDescription({ type: 'rollback' });
              }
              await pc.setRemoteDescription({
                type: 'offer',
                sdp: packet.signal.sdp,
              });
              await flushPendingCandidates(pc);
              const answer = await pc.createAnswer();
              await pc.setLocalDescription(answer);
              socket.emit('signal', {
                callId: packet.callId,
                signal: { type: 'answer', sdp: answer.sdp ?? '' },
              });
              updatePeerState('connecting');
              return;
            }

            if (packet.signal.type === 'answer') {
              if (pc.signalingState !== 'have-local-offer') return;
              await pc.setRemoteDescription({
                type: 'answer',
                sdp: packet.signal.sdp,
              });
              await flushPendingCandidates(pc);
              return;
            }

            if (packet.signal.type === 'candidate') {
              if (pc.remoteDescription) {
                await pc.addIceCandidate(packet.signal.candidate);
              } else {
                pendingCandidatesRef.current.push(packet.signal.candidate);
              }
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
      socketPromiseRef.current = null;
      socketRef.current?.disconnect();
      socketRef.current = null;
      setSocketConnected(false);
    };
  }, [
    appointmentId,
    attempt,
    cleanupMedia,
    createPeerConnection,
    currentUserId,
    flushPendingCandidates,
    isDoctor,
    sendOffer,
    updatePeerState,
  ]);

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
      if (await setupWebRtcSession(response.session, response.credentials, true)) {
        setCredentials(response.credentials);
      }
    } catch (problem) {
      setError(errorMessage(problem));
      setAttempt((v) => v + 1);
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
      if (await setupWebRtcSession(response.session, response.credentials, false)) {
        setCredentials(response.credentials);
      }
    } catch (problem) {
      setError(errorMessage(problem));
      setAttempt((v) => v + 1);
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

  async function completeAppointment() {
    if (mutating) return;
    setMutating(true);
    setError('');
    try {
      await bookingRequest(`/${appointmentId}/complete`, {
        method: 'POST',
      });
      cleanupMedia();
      setCredentials(undefined);
      setConfirmingComplete(false);
      setStatusData((prev) =>
        prev
          ? {
              ...prev,
              eligible: false,
              reason: 'CALL_APPOINTMENT_ENDED',
              appointmentStatus: 'COMPLETED',
              session:
                prev.session &&
                (prev.session.status === 'RINGING' ||
                  prev.session.status === 'ACTIVE')
                  ? {
                      ...prev.session,
                      status: 'ENDED',
                      endedAt: new Date().toISOString(),
                    }
                  : prev.session,
            }
          : prev,
      );
      setCompletionNotice(
        'Consultation ended. The appointment is marked as Completed, and patient chat and calls are now closed.',
      );
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      setMutating(false);
    }
  }

  async function retryMediaSession() {
    const active = activeCallRef.current;
    if (!active || mutating) return;
    setMutating(true);
    setError('');
    try {
      await setupWebRtcSession(active.session, active.creds, active.isOfferer);
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      setMutating(false);
    }
  }

  async function toggleMute() {
    if (credentials?.provider === 'livekit' && lkRef.current) {
      const nextMuted = !muted;
      try {
        await lkRef.current.setMicrophoneEnabled(!nextMuted);
        setMuted(nextMuted);
      } catch (problem) {
        setMediaError(errorMessage(problem));
      }
      return;
    }
    if (!streamRef.current) return;
    const next = !muted;
    for (const track of streamRef.current.getAudioTracks()) {
      track.enabled = !next;
    }
    setMuted(next);
  }

  async function toggleCamera() {
    if (credentials?.provider === 'livekit' && lkRef.current) {
      const nextOff = !cameraOff;
      try {
        await lkRef.current.setCameraEnabled(!nextOff);
        setCameraOff(nextOff);
      } catch (problem) {
        setMediaError(errorMessage(problem));
      }
      return;
    }
    if (!streamRef.current) return;
    const next = !cameraOff;
    for (const track of streamRef.current.getVideoTracks()) {
      track.enabled = !next;
    }
    setCameraOff(next);
  }

  async function toggleScreenShare() {
    if (credentials?.provider !== 'livekit' || !lkRef.current) return;
    const nextSharing = !screenSharing;
    try {
      await lkRef.current.setScreenShareEnabled(nextSharing);
      setScreenSharing(nextSharing);
    } catch (problem) {
      setMediaError(errorMessage(problem));
    }
  }

  const activeOrRinging =
    session && (session.status === 'RINGING' || session.status === 'ACTIVE');
  const canDoctorEndConsultation = Boolean(
    isDoctor &&
      statusData &&
      nowTick >= Date.parse(statusData.appointmentStartsAt) &&
      statusData.reason !== 'CALL_APPOINTMENT_ENDED' &&
      (statusData.appointmentStatus === 'CONFIRMED' ||
        statusData.appointmentStatus === 'RESCHEDULED'),
  );
  const peerDisplayName = statusData?.peerName || 'Participant';
  const peerInitials = peerDisplayName
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
  const startMs =
    session?.status === 'ACTIVE' && session.startedAt
      ? Date.parse(session.startedAt)
      : Number.NaN;
  const elapsedSeconds = Number.isFinite(startMs)
    ? Math.max(0, Math.floor((nowTick - startMs) / 1000))
    : 0;
  const formattedDuration = `${String(Math.floor(elapsedSeconds / 60)).padStart(2, '0')}:${String(elapsedSeconds % 60).padStart(2, '0')}`;

  return (
    <main id="main" className="shell directory call-page-shell">
      <div className="call-page-header">
        <h1>Consultation call</h1>
        <div className="booking-actions">
          <Link href={backHref} className="button secondary">
            <ArrowLeft size={16} aria-hidden="true" /> Back to appointments
          </Link>
          <Link href="/messages" className="button quiet">
            <MessageSquare size={16} aria-hidden="true" /> Open chat
          </Link>
        </div>
      </div>

      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      {completionNotice && (
        <div
          className="appointment-banner"
          data-tone="success"
          role="status"
        >
          <p>{completionNotice}</p>
          <div className="booking-actions">
            <Link href={backHref} className="button secondary">
              Back to appointments
            </Link>
          </div>
        </div>
      )}
      {mediaError && (
        <div className="state-panel" role="alert">
          <p className="field-error">{mediaError}</p>
          {activeOrRinging && credentials && (
            <button
              type="button"
              className="button secondary"
              disabled={mutating}
              onClick={() => void retryMediaSession()}
            >
              Retry media
            </button>
          )}
        </div>
      )}
      {mediaNotice && (
        <p className="state-panel" role="status">
          {mediaNotice}
        </p>
      )}
      {credentials?.provider === 'webrtc' && !socketConnected && (
        <p className="state-panel" role="status">
          Signaling connection interrupted — attempting to reconnect…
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
          <section className="profile-panel call-status-card">
            <div className="call-status-head">
              <div className="call-peer-identity">
                <span className="chat-avatar-initials" aria-hidden="true">
                  {peerInitials || 'P'}
                </span>
                <div>
                  <h2>{peerDisplayName}</h2>
                  <p className="muted-note">
                    Call window:{' '}
                    {formatCallWindow(
                      statusData.windowStart,
                      statusData.windowEnd,
                    )}
                  </p>
                </div>
              </div>
              <div className="badge-row">
                <span
                  className="call-status-pill"
                  data-eligible={statusData.eligible ? 'true' : 'false'}
                >
                  {statusData.eligible ? 'Call window open' : 'Unavailable now'}
                </span>
                {session && (
                  <span
                    className="call-status-pill"
                    data-state={session.status.toLowerCase()}
                  >
                    {session.callType} · {session.status}
                  </span>
                )}
                {credentials && (
                  <span className="status-badge" role="status">
                    {peerMediaStateLabel(peerState)}
                  </span>
                )}
                {session?.status === 'ACTIVE' && (
                  <span className="call-timer-chip" aria-label="Call duration">
                    {formattedDuration}
                  </span>
                )}
              </div>
            </div>
            {credentials?.provider === 'webrtc' && (
              <p className="badge-row">
                <span className="muted-note">
                  {credentials.turnConfigured
                    ? 'TURN relay configured'
                    : 'STUN only (no TURN server configured)'}
                </span>
                {icePath && (
                  <span className="fee-chip">Path: {icePath.pathLabel}</span>
                )}
              </p>
            )}
            {!statusData.eligible && (
              <p className="call-closed-copy">
                {statusData.reason === 'CALL_APPOINTMENT_ENDED'
                  ? 'Calls are closed because this appointment is completed or cancelled.'
                  : statusData.reason === 'CALL_PAYMENT_REQUIRED'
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
                    onClick={() => void toggleMute()}
                  >
                    {muted ? (
                      <>
                        <MicOff size={16} aria-hidden="true" /> Unmute microphone
                      </>
                    ) : (
                      <>
                        <Mic size={16} aria-hidden="true" /> Mute microphone
                      </>
                    )}
                  </button>
                )}
                {credentials &&
                  session?.callType === 'VIDEO' &&
                  hasLocalVideo && (
                    <button
                      type="button"
                      className="button secondary"
                      onClick={() => void toggleCamera()}
                    >
                      {cameraOff ? (
                        <>
                          <VideoOff size={16} aria-hidden="true" /> Turn camera on
                        </>
                      ) : (
                        <>
                          <Video size={16} aria-hidden="true" /> Turn camera off
                        </>
                      )}
                    </button>
                  )}
                {credentials?.provider === 'livekit' &&
                  session?.callType === 'VIDEO' && (
                    <button
                      type="button"
                      className="button secondary"
                      onClick={() => void toggleScreenShare()}
                    >
                      <MonitorUp size={16} aria-hidden="true" />{' '}
                      {screenSharing ? 'Stop sharing' : 'Share screen'}
                    </button>
                  )}
                {credentials &&
                  (peerState === 'failed' || peerState === 'reconnecting') && (
                    <button
                      type="button"
                      className="button secondary"
                      disabled={mutating}
                      onClick={() => void retryMediaSession()}
                    >
                      Reconnect media
                    </button>
                  )}
                {activeOrRinging && (
                  <button
                    type="button"
                    className="button quiet call-end-button"
                    disabled={mutating}
                    onClick={() => void endCall(session.id)}
                  >
                    <PhoneOff size={16} aria-hidden="true" /> End call
                  </button>
                )}
                {canDoctorEndConsultation && (
                  <button
                    type="button"
                    className="button secondary call-end-button"
                    disabled={mutating}
                    onClick={() => setConfirmingComplete((open) => !open)}
                  >
                    <CheckCircle2 size={16} aria-hidden="true" /> End
                    consultation &amp; close chat
                  </button>
                )}
              </div>
            )}

            {!statusData.eligible && canDoctorEndConsultation && (
              <div className="booking-actions">
                <button
                  type="button"
                  className="button secondary call-end-button"
                  disabled={mutating}
                  onClick={() => setConfirmingComplete((open) => !open)}
                >
                  <CheckCircle2 size={16} aria-hidden="true" /> End
                  consultation &amp; close chat
                </button>
              </div>
            )}

            {canDoctorEndConsultation && confirmingComplete && (
              <div
                className="consultation-confirm-bar"
                role="region"
                aria-label="Confirm ending consultation"
              >
                <p>
                  End this consultation? This will terminate any active call,
                  mark the appointment as completed, and close patient messaging
                  and calls.
                </p>
                <div className="booking-actions">
                  <button
                    type="button"
                    className="button primary call-end-confirm"
                    disabled={mutating}
                    onClick={() => void completeAppointment()}
                  >
                    {mutating
                      ? 'Ending consultation…'
                      : 'Confirm end consultation'}
                  </button>
                  <button
                    type="button"
                    className="button quiet"
                    disabled={mutating}
                    onClick={() => setConfirmingComplete(false)}
                  >
                    Keep open
                  </button>
                </div>
              </div>
            )}
          </section>

          {credentials && (
            <section className="profile-panel">
              <div className="call-room-header">
                <h2>
                  {session?.callType === 'AUDIO' ? 'Audio' : 'Video'} consultation
                  with {peerDisplayName}
                </h2>
                <span className="muted-note">
                  {credentials.provider === 'livekit'
                    ? 'LiveKit HD media'
                    : 'Direct WebRTC'}
                </span>
              </div>
              <audio ref={remoteAudioRef} autoPlay playsInline />
              {session?.callType === 'AUDIO' ? (
                <div className="call-video-grid">
                  <div className="call-audio-card">
                    <p>You</p>
                    <p className="call-caption">
                      {!hasLocalAudio
                        ? 'Microphone unavailable'
                        : muted
                          ? 'Microphone muted'
                          : 'Microphone active'}
                    </p>
                  </div>
                  <div className="call-audio-card">
                    <p>{peerDisplayName}</p>
                    <p className="call-caption">
                      {hasRemoteMedia
                        ? 'Audio stream receiving'
                        : peerState === 'connected'
                          ? 'Connected (participant audio muted or unavailable)'
                          : peerMediaStateLabel(peerState)}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="call-stage">
                  <div className="call-stage-remote">
                    <video
                      ref={remoteVideoRef}
                      autoPlay
                      playsInline
                      className="call-stage-video"
                    />
                    <div className="call-stage-label">
                      <strong>{peerDisplayName}</strong>
                      <span>
                        {lkTracks?.remoteScreenTrack
                          ? 'Sharing screen'
                          : hasRemoteMedia
                            ? 'Remote media connected'
                            : peerState === 'connected'
                              ? 'Connected (camera off or unavailable)'
                              : peerMediaStateLabel(peerState)}
                      </span>
                    </div>
                  </div>
                  <div className="call-stage-local">
                    <video
                      ref={localVideoRef}
                      autoPlay
                      muted
                      playsInline
                      className="call-stage-video"
                    />
                    <div className="call-stage-label">
                      <strong>You</strong>
                      <span>
                        {!hasLocalVideo
                          ? 'Camera unavailable'
                          : cameraOff
                            ? 'Camera turned off'
                            : muted
                              ? 'Camera live · Mic muted'
                              : 'Camera and microphone live'}
                      </span>
                    </div>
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
