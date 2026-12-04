import type { Socket } from 'socket.io-client';

export type MediaErrorKind = 'permission' | 'device' | 'busy' | 'unavailable';

export interface LocalMediaResult {
  stream: MediaStream | null;
  hasAudio: boolean;
  hasVideo: boolean;
  notice: string;
  mediaError: string;
}

export type PeerMediaState =
  | 'idle'
  | 'acquiring'
  | 'waiting-peer'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'failed'
  | 'unavailable';

export interface IcePathInfo {
  pathLabel: string;
  viaTurn: boolean;
}

export function classifyMediaError(
  error: unknown,
  callType: 'AUDIO' | 'VIDEO',
): { kind: MediaErrorKind; message: string } {
  const name =
    error && typeof error === 'object' && 'name' in error
      ? String((error as { name?: unknown }).name ?? '')
      : '';

  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return {
      kind: 'permission',
      message:
        callType === 'VIDEO'
          ? 'Camera or microphone permission was denied. Allow access in your browser site settings, then click Retry media.'
          : 'Microphone permission was denied. Allow microphone access in your browser site settings, then click Retry media.',
    };
  }

  if (
    name === 'NotFoundError' ||
    name === 'DevicesNotFoundError' ||
    name === 'OverconstrainedError'
  ) {
    return {
      kind: 'device',
      message:
        callType === 'VIDEO'
          ? 'No camera or microphone was detected on this device. Connect a device and click Retry media.'
          : 'No microphone was detected on this device. Connect a microphone and click Retry media.',
    };
  }

  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return {
      kind: 'busy',
      message:
        'Your camera or microphone is in use by another application. Close it, then click Retry media.',
    };
  }

  return {
    kind: 'unavailable',
    message:
      'Camera or microphone capture is unavailable (HTTPS and browser permissions are required). Connected in receive-only mode.',
  };
}

export async function acquireLocalMedia(
  callType: 'AUDIO' | 'VIDEO',
): Promise<LocalMediaResult> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.mediaDevices?.getUserMedia
  ) {
    return {
      stream: null,
      hasAudio: false,
      hasVideo: false,
      notice: '',
      mediaError:
        'Camera or microphone capture is unavailable in this browser. Connected in receive-only mode.',
    };
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: callType === 'VIDEO',
    });
    return {
      stream,
      hasAudio: stream.getAudioTracks().length > 0,
      hasVideo: stream.getVideoTracks().length > 0,
      notice: '',
      mediaError: '',
    };
  } catch (error) {
    const classified = classifyMediaError(error, callType);
    if (callType === 'VIDEO' && classified.kind === 'device') {
      try {
        const audioOnly = await navigator.mediaDevices.getUserMedia({
          audio: true,
          video: false,
        });
        return {
          stream: audioOnly,
          hasAudio: audioOnly.getAudioTracks().length > 0,
          hasVideo: false,
          notice: 'No camera was detected; joined with microphone only.',
          mediaError: '',
        };
      } catch (audioError) {
        const audioClassified = classifyMediaError(audioError, 'AUDIO');
        return {
          stream: null,
          hasAudio: false,
          hasVideo: false,
          notice: '',
          mediaError: audioClassified.message,
        };
      }
    }

    return {
      stream: null,
      hasAudio: false,
      hasVideo: false,
      notice: '',
      mediaError: classified.message,
    };
  }
}

interface StatRecord {
  id: string;
  type: string;
  state?: string;
  nominated?: boolean;
  localCandidateId?: string;
  remoteCandidateId?: string;
  selectedCandidatePairId?: string;
  candidateType?: string;
}

export async function inspectIcePath(
  pc: RTCPeerConnection,
): Promise<IcePathInfo | null> {
  if (typeof pc.getStats !== 'function') return null;
  try {
    const stats = await pc.getStats();
    let selectedPairId: string | undefined;
    const candidatePairs: StatRecord[] = [];
    const candidates = new Map<string, StatRecord>();

    stats.forEach((entry: unknown) => {
      if (!entry || typeof entry !== 'object') return;
      const report = entry as StatRecord;
      if (report.type === 'transport' && report.selectedCandidatePairId) {
        selectedPairId = report.selectedCandidatePairId;
      } else if (report.type === 'candidate-pair') {
        candidatePairs.push(report);
      } else if (
        report.type === 'local-candidate' ||
        report.type === 'remote-candidate'
      ) {
        candidates.set(report.id, report);
      }
    });

    const pair =
      (selectedPairId
        ? candidatePairs.find((item) => item.id === selectedPairId)
        : undefined) ??
      candidatePairs.find(
        (item) => item.nominated && item.state === 'succeeded',
      );
    if (!pair) return null;

    const localType = pair.localCandidateId
      ? candidates.get(pair.localCandidateId)?.candidateType
      : undefined;
    const remoteType = pair.remoteCandidateId
      ? candidates.get(pair.remoteCandidateId)?.candidateType
      : undefined;

    if (localType === 'relay' || remoteType === 'relay') {
      return { pathLabel: 'TURN relay', viaTurn: true };
    }
    if (
      localType === 'srflx' ||
      localType === 'prflx' ||
      remoteType === 'srflx' ||
      remoteType === 'prflx'
    ) {
      return { pathLabel: 'Direct NAT (STUN)', viaTurn: false };
    }
    if (localType || remoteType) {
      return { pathLabel: 'Direct local network', viaTurn: false };
    }
    return null;
  } catch {
    return null;
  }
}

export function mapPeerConnectionState(
  connectionState: RTCPeerConnectionState | undefined,
  iceState: RTCIceConnectionState | undefined,
  current: PeerMediaState,
): PeerMediaState {
  if (
    connectionState === 'connected' ||
    iceState === 'connected' ||
    iceState === 'completed'
  ) {
    return 'connected';
  }
  if (connectionState === 'failed' || iceState === 'failed') {
    return 'failed';
  }
  if (connectionState === 'disconnected' || iceState === 'disconnected') {
    return 'reconnecting';
  }
  if (connectionState === 'connecting' || iceState === 'checking') {
    return 'connecting';
  }
  return current;
}

export function peerMediaStateLabel(state: PeerMediaState): string {
  switch (state) {
    case 'idle':
      return 'Not joined';
    case 'acquiring':
      return 'Checking camera and microphone…';
    case 'waiting-peer':
      return 'Waiting for participant to join media';
    case 'connecting':
      return 'Connecting audio and video…';
    case 'connected':
      return 'Media connected';
    case 'reconnecting':
      return 'Connection interrupted — reconnecting…';
    case 'failed':
      return 'Media connection failed';
    case 'unavailable':
      return 'WebRTC unavailable in this browser';
  }
}

export function createPeerInstanceId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `peer-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function waitForSocketConnected(
  socket: Socket,
  timeoutMs = 6000,
): Promise<void> {
  if (socket.connected) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('connect', onConnect);
      socket.off('connect_error', onError);
      reject(new Error('Signaling server connection timed out. Please retry.'));
    }, timeoutMs);

    function onConnect() {
      clearTimeout(timer);
      socket.off('connect_error', onError);
      resolve();
    }

    function onError() {
      // Wait for Socket.IO retry until timeoutMs, or let caller handle timeout.
    }

    socket.on('connect', onConnect);
    socket.on('connect_error', onError);
  });
}

export function emitJoinCallRoom(
  socket: Socket,
  callId: string,
  timeoutMs = 5000,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('exception', onException);
      reject(new Error('Joining call signaling room timed out. Please retry.'));
    }, timeoutMs);

    function onException(payload: unknown) {
      clearTimeout(timer);
      socket.off('exception', onException);
      const message =
        payload && typeof payload === 'object' && 'message' in payload
          ? String((payload as { message?: unknown }).message)
          : 'Unable to join call signaling room.';
      reject(new Error(message));
    }

    socket.once('exception', onException);
    socket.emit('joinCall', { callId }, (ack: unknown) => {
      clearTimeout(timer);
      socket.off('exception', onException);
      if (ack && typeof ack === 'object' && 'error' in ack) {
        reject(new Error('Unable to join call signaling room.'));
        return;
      }
      resolve();
    });
  });
}
