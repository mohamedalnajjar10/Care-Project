'use client';

import {
  ConnectionState,
  Room,
  RoomEvent,
  Track,
  type LocalTrack,
  type RemoteTrack,
} from 'livekit-client';
import { classifyMediaError, type PeerMediaState } from './webrtc';

export interface LiveKitTracksSnapshot {
  localVideoTrack: LocalTrack | null;
  remoteVideoTrack: RemoteTrack | null;
  remoteScreenTrack: RemoteTrack | null;
  remoteAudioTrack: RemoteTrack | null;
  hasLocalAudio: boolean;
  hasLocalVideo: boolean;
  muted: boolean;
  cameraOff: boolean;
  screenSharing: boolean;
  hasRemoteParticipant: boolean;
  hasRemoteMedia: boolean;
}

export interface LiveKitRoomCallbacks {
  onPeerState: (state: PeerMediaState) => void;
  onTracksChange: (snapshot: LiveKitTracksSnapshot) => void;
  onMediaNotice: (notice: string) => void;
  onMediaError: (error: string) => void;
}

export class LiveKitCallController {
  private room: Room | null = null;
  private disposed = false;

  constructor(private readonly callbacks: LiveKitRoomCallbacks) {}

  async connect(options: {
    url: string;
    token: string;
    callType: 'AUDIO' | 'VIDEO';
  }): Promise<void> {
    this.disconnect();
    this.disposed = false;

    const room = new Room({
      adaptiveStream: true,
      dynacast: true,
    });
    this.room = room;

    const syncSnapshot = () => {
      if (this.disposed || this.room !== room) return;
      const local = room.localParticipant;
      const localCamPub = local.getTrackPublication(Track.Source.Camera);
      const localMicPub = local.getTrackPublication(Track.Source.Microphone);
      const localScreenPub = local.getTrackPublication(
        Track.Source.ScreenShare,
      );

      let remoteVideoTrack: RemoteTrack | null = null;
      let remoteScreenTrack: RemoteTrack | null = null;
      let remoteAudioTrack: RemoteTrack | null = null;

      for (const participant of room.remoteParticipants.values()) {
        for (const pub of participant.trackPublications.values()) {
          if (!pub.isSubscribed || !pub.track || pub.isMuted) continue;
          if (pub.source === Track.Source.ScreenShare) {
            remoteScreenTrack = pub.track;
          } else if (pub.source === Track.Source.Camera) {
            remoteVideoTrack = pub.track;
          } else if (
            pub.kind === Track.Kind.Video &&
            !remoteVideoTrack
          ) {
            remoteVideoTrack = pub.track;
          } else if (pub.kind === Track.Kind.Audio && !remoteAudioTrack) {
            remoteAudioTrack = pub.track;
          }
        }
      }

      const hasRemoteParticipant = room.remoteParticipants.size > 0;
      const hasRemoteMedia = Boolean(
        remoteVideoTrack || remoteScreenTrack || remoteAudioTrack,
      );

      this.callbacks.onTracksChange({
        localVideoTrack:
          localCamPub?.track && !localCamPub.isMuted
            ? localCamPub.track
            : null,
        remoteVideoTrack,
        remoteScreenTrack,
        remoteAudioTrack,
        hasLocalAudio: Boolean(localMicPub?.track),
        hasLocalVideo: Boolean(localCamPub?.track),
        muted: Boolean(localMicPub?.isMuted),
        cameraOff: !localCamPub?.track || Boolean(localCamPub.isMuted),
        screenSharing: Boolean(localScreenPub?.track && !localScreenPub.isMuted),
        hasRemoteParticipant,
        hasRemoteMedia,
      });

      if (room.state === ConnectionState.Connected) {
        this.callbacks.onPeerState(
          hasRemoteParticipant ? 'connected' : 'waiting-peer',
        );
      }
    };

    room
      .on(RoomEvent.ConnectionStateChanged, (state) => {
        if (this.disposed || this.room !== room) return;
        if (state === ConnectionState.Connecting) {
          this.callbacks.onPeerState('connecting');
        } else if (state === ConnectionState.Reconnecting) {
          this.callbacks.onPeerState('reconnecting');
        } else if (state === ConnectionState.Connected) {
          syncSnapshot();
        } else if (state === ConnectionState.Disconnected) {
          this.callbacks.onPeerState('idle');
        }
      })
      .on(RoomEvent.ParticipantConnected, () => {
        this.callbacks.onMediaNotice('');
        syncSnapshot();
      })
      .on(RoomEvent.ParticipantDisconnected, () => {
        this.callbacks.onMediaNotice(
          'Participant left the call — waiting for them to rejoin.',
        );
        syncSnapshot();
      })
      .on(RoomEvent.TrackSubscribed, syncSnapshot)
      .on(RoomEvent.TrackUnsubscribed, syncSnapshot)
      .on(RoomEvent.TrackMuted, syncSnapshot)
      .on(RoomEvent.TrackUnmuted, syncSnapshot)
      .on(RoomEvent.LocalTrackPublished, syncSnapshot)
      .on(RoomEvent.LocalTrackUnpublished, syncSnapshot);

    this.callbacks.onPeerState('connecting');
    await room.connect(options.url, options.token);
    if (this.disposed || this.room !== room) {
      await room.disconnect();
      return;
    }

    // Publish local audio/video with graceful fallback to audio-only or receive-only
    this.callbacks.onMediaError('');
    this.callbacks.onMediaNotice('');
    try {
      await room.localParticipant.setMicrophoneEnabled(true);
    } catch (error) {
      this.callbacks.onMediaError(classifyMediaError(error, 'AUDIO').message);
    }

    if (options.callType === 'VIDEO') {
      try {
        await room.localParticipant.setCameraEnabled(true);
      } catch (error) {
        const classified = classifyMediaError(error, 'VIDEO');
        if (classified.kind === 'device') {
          this.callbacks.onMediaNotice(
            'No camera was detected; joined with microphone only.',
          );
        } else {
          this.callbacks.onMediaError(classified.message);
        }
      }
    }

    syncSnapshot();
  }

  async setMicrophoneEnabled(enabled: boolean): Promise<void> {
    if (!this.room || this.disposed) return;
    await this.room.localParticipant.setMicrophoneEnabled(enabled);
  }

  async setCameraEnabled(enabled: boolean): Promise<void> {
    if (!this.room || this.disposed) return;
    await this.room.localParticipant.setCameraEnabled(enabled);
  }

  async setScreenShareEnabled(enabled: boolean): Promise<void> {
    if (!this.room || this.disposed) return;
    await this.room.localParticipant.setScreenShareEnabled(enabled);
  }

  disconnect(): void {
    this.disposed = true;
    const active = this.room;
    this.room = null;
    if (active) {
      active.removeAllListeners();
      void active.disconnect();
    }
  }
}
