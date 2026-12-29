'use strict';

angular.module('streama').factory('watchPartyService',
  function ($rootScope, $stateParams, $interval, $timeout, $q, apiService, socketService) {

    var DEFAULT_ICE_SERVERS = [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun2.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' }
    ];

    var activeIceServers = DEFAULT_ICE_SERVERS.slice();
    var hasTurnServer = false;
    var iceServersPromise = null;

    var videoEl = null;
    var remoteControls = null;
    var heartbeatInterval = null;
    var partnerBufferTimeout = null;
    var localBufferDebounce = null;
    var iceCheckTimeout = null;
    var sentBufferWait = false;
    var lastLocalControlAt = 0;
    var pausedMismatchCount = 0;
    var toastTimeout = null;
    var peerConnection = null;
    var localStream = null;
    var remoteStream = null;
    var pendingIceCandidates = [];
    var signalUnsubscribe = null;
    var onStreamsUpdated = null;
    var msgSeq = 0;
    var seenMsgIds = {};
    var seenMsgOrder = [];
    var makingOffer = false;
    var ignoreOffer = false;
    var iceRestartAttempted = false;
    var remoteHasRenderedFrame = false;
    var sdpRecoveryAttempted = false;
    var pcGeneration = 0;
    var offerSeq = 0;
    var activeOfferId = null;
    var pendingOutgoingSignals = [];
    var signalingQueue = Promise.resolve();

    var state = createInitialState();

    function createInitialState() {
      return {
        active: false,
        sessionId: null,
        videoId: null,
        panelOpen: false,
        liveToast: null,
        callMinimized: false,
        callDocked: true,
        partnerConnected: false,
        partnerName: 'Partner',
        partnerUUID: null,
        syncStatus: 'waiting',
        driftMs: 0,
        autoWaitOnLag: true,
        partnerBuffering: false,
        localBuffering: false,
        messages: [],
        unreadCount: 0,
        callState: 'idle',
        incomingCall: false,
        callError: '',
        micMuted: false,
        camOff: false,
        partnerCamOff: false,
        partnerMicMuted: false,
        hasLocalVideo: false,
        hasRemoteVideo: false,
        hasRemoteAudio: false,
        remoteAudioBlocked: false
      };
    }

    function getDisplayName() {
      return ($rootScope.currentProfile && $rootScope.currentProfile.profileName) ||
        ($rootScope.currentUser && ($rootScope.currentUser.fullName || $rootScope.currentUser.username)) ||
        'Lover';
    }

    function dispatchSignal(type, payload) {
      if (!state.sessionId || !socketService.browserSocketUUID) {
        return;
      }
      var msgId = socketService.browserSocketUUID + ':' + (++msgSeq) + ':' + Date.now();
      apiService.websocket.sendSignal({
        socketSessionId: state.sessionId,
        msgId: msgId,
        type: type,
        browserSocketUUID: socketService.browserSocketUUID,
        senderName: getDisplayName(),
        sentAt: Date.now(),
        payload: payload || {}
      }).then(angular.noop, function (err) {
        if (err && err.status === 410 && state.active) {
          $rootScope.$broadcast('watchPartyExpired');
        }
      });
    }

    function sendSignal(type, payload) {
      if (!state.sessionId) {
        return;
      }
      if (!socketService.browserSocketUUID || !socketService.connected) {
        if (state.active && pendingOutgoingSignals.length < 40) {
          pendingOutgoingSignals.push({ type: type, payload: payload || {} });
        }
        return;
      }
      dispatchSignal(type, payload);
    }

    function flushPendingOutgoingSignals() {
      if (!state.active || !state.sessionId || !socketService.browserSocketUUID || !socketService.connected) {
        return;
      }
      var queued = pendingOutgoingSignals.splice(0, pendingOutgoingSignals.length);
      queued.forEach(function (item) {
        dispatchSignal(item.type, item.payload);
      });
    }

    function addSystemMessage(text) {
      state.messages.push({
        id: Date.now() + '-' + Math.random(),
        isSystem: true,
        text: text,
        time: new Date()
      });
    }

    function getBufferedAhead(el) {
      if (!el || !el.buffered || el.buffered.length === 0) {
        return 0;
      }
      var t = el.currentTime;
      for (var i = 0; i < el.buffered.length; i++) {
        if (el.buffered.start(i) <= t && el.buffered.end(i) >= t) {
          return el.buffered.end(i) - t;
        }
      }
      return 0;
    }

    function init(sessionId, streamCallback) {
      destroy();
      if (!sessionId) {
        return;
      }

      angular.copy(createInitialState(), state);
      state.active = true;
      state.sessionId = sessionId;
      state.videoId = $stateParams.videoId;
      state.panelOpen = false;
      onStreamsUpdated = streamCallback || angular.noop;

      signalUnsubscribe = $rootScope.$on('watchPartySignal', function (e, msg) {
        handleSignal(msg);
      });

      iceServersPromise = apiService.websocket.getIceServers(sessionId).then(function (resp) {
        var data = resp && resp.data;
        if (data && angular.isArray(data.iceServers) && data.iceServers.length) {
          activeIceServers = data.iceServers;
          hasTurnServer = !!data.hasTurn;
        }
        return activeIceServers;
      }, function () {
        activeIceServers = DEFAULT_ICE_SERVERS.slice();
        hasTurnServer = false;
        return activeIceServers;
      });

      addSystemMessage('Watch Party ready. Share the invite link with your partner!');
      showLiveToast(null, 'Watch Party active · Share invite link in top-right');

      // If socket is already connected, announce presence immediately
      if (socketService.connected) {
        sendSignal('presence', {
          currentTime: videoEl ? videoEl.currentTime : 0,
          paused: videoEl ? videoEl.paused : true
        });
      }
    }

    function onSocketConnected() {
      if (!state.active) {
        return;
      }
      flushPendingOutgoingSignals();
      sendSignal('presence', {
        currentTime: videoEl ? videoEl.currentTime : 0,
        paused: videoEl ? videoEl.paused : true
      });
    }

    function attachVideo(el, controls) {
      videoEl = el;
      remoteControls = controls;

      if (heartbeatInterval) {
        $interval.cancel(heartbeatInterval);
      }
      if (!state.active) {
        return;
      }

      heartbeatInterval = $interval(function () {
        if (!videoEl || !state.active || !state.partnerConnected || state.localBuffering || state.partnerBuffering) {
          return;
        }
        sendSignal('sync_heartbeat', {
          currentTime: videoEl.currentTime,
          paused: videoEl.paused,
          playbackRate: videoEl.playbackRate,
          bufferedAhead: getBufferedAhead(videoEl)
        });
      }, 2000);
    }

    function sendPlay(currentTime) {
      if (!state.active) return;
      lastLocalControlAt = Date.now();
      pausedMismatchCount = 0;
      state.localBuffering = false;
      if (localBufferDebounce) {
        $timeout.cancel(localBufferDebounce);
        localBufferDebounce = null;
      }
      sendSignal('play', { currentTime: currentTime });
    }

    function sendPause(currentTime) {
      if (!state.active) return;
      lastLocalControlAt = Date.now();
      pausedMismatchCount = 0;
      sendSignal('pause', { currentTime: currentTime });
    }

    function sendSeek(currentTime) {
      if (!state.active) return;
      lastLocalControlAt = Date.now();
      sendSignal('seek', { currentTime: currentTime });
    }

    function notifyBuffering(isBuffering) {
      if (!state.active || !videoEl) return;
      state.localBuffering = isBuffering;
      if (isBuffering) {
        state.syncStatus = 'buffering';
        if (localBufferDebounce) {
          $timeout.cancel(localBufferDebounce);
        }
        // Debounce 1.2s so transient mobile range handoffs never trigger partner pause loops
        localBufferDebounce = $timeout(function () {
          localBufferDebounce = null;
          if (state.active && videoEl && state.localBuffering && !videoEl.paused && state.autoWaitOnLag && state.partnerConnected) {
            sentBufferWait = true;
            sendSignal('buffer_wait', { currentTime: videoEl.currentTime });
          }
        }, 1200);
      } else {
        if (localBufferDebounce) {
          $timeout.cancel(localBufferDebounce);
          localBufferDebounce = null;
        }
        if (sentBufferWait && state.partnerConnected) {
          sentBufferWait = false;
          sendSignal('buffer_ready', { currentTime: videoEl.currentTime });
        }
        state.syncStatus = 'synced';
      }
    }

    function requestResync() {
      if (!state.active || !videoEl) return;
      sendSignal('sync_request', { currentTime: videoEl.currentTime });
    }

    function sendChat(text) {
      if (!state.active || !text || !text.trim()) return;
      var trimmed = text.trim();
      state.messages.push({
        id: Date.now() + '-' + Math.random(),
        senderName: getDisplayName(),
        isSelf: true,
        text: trimmed,
        time: new Date()
      });
      sendSignal('chat', { text: trimmed });
    }

    function showLiveToast(senderName, text) {
      if (toastTimeout) {
        $timeout.cancel(toastTimeout);
      }
      state.liveToast = { senderName: senderName, text: text };
      toastTimeout = $timeout(function () {
        state.liveToast = null;
        toastTimeout = null;
      }, 3800);
    }

    function clearPartnerBufferTimeout() {
      if (partnerBufferTimeout) {
        $timeout.cancel(partnerBufferTimeout);
        partnerBufferTimeout = null;
      }
    }

    function clearIceCheckTimeout() {
      if (iceCheckTimeout) {
        $timeout.cancel(iceCheckTimeout);
        iceCheckTimeout = null;
      }
    }

    function markMsgSeen(msgId) {
      if (!msgId) return false;
      if (seenMsgIds[msgId]) return true;
      seenMsgIds[msgId] = true;
      seenMsgOrder.push(msgId);
      if (seenMsgOrder.length > 300) {
        delete seenMsgIds[seenMsgOrder.shift()];
      }
      return false;
    }

    function handleSignal(msg) {
      if (!msg || msg.browserSocketUUID === socketService.browserSocketUUID) {
        return;
      }
      if (markMsgSeen(msg.msgId)) {
        return;
      }

      $rootScope.$evalAsync(function () {
        var payload = msg.payload || {};
        if (!state.partnerUUID && msg.browserSocketUUID) {
          state.partnerUUID = msg.browserSocketUUID;
        }

        switch (msg.type) {
          case 'presence':
            var prevPartnerUUID = state.partnerUUID;
            state.partnerConnected = true;
            state.partnerName = msg.senderName || 'Partner';
            state.partnerUUID = msg.browserSocketUUID;
            state.syncStatus = 'synced';
            if (prevPartnerUUID && prevPartnerUUID !== msg.browserSocketUUID) {
              closePeerOnly();
            }
            addSystemMessage(state.partnerName + ' joined the Watch Party.');
            showLiveToast(null, state.partnerName + ' joined');
            sendSignal('presence_ack', {
              currentTime: videoEl ? videoEl.currentTime : 0,
              paused: videoEl ? videoEl.paused : true
            });
            if (localStream && prevPartnerUUID && prevPartnerUUID !== msg.browserSocketUUID) {
              renegotiateWithActiveLocalStream();
            }
            break;

          case 'presence_ack':
            if (!state.partnerConnected) {
              addSystemMessage((msg.senderName || 'Partner') + ' is here!');
            }
            state.partnerConnected = true;
            state.partnerName = msg.senderName || 'Partner';
            state.partnerUUID = msg.browserSocketUUID;
            state.syncStatus = 'synced';
            if (videoEl && remoteControls && typeof payload.currentTime === 'number') {
              if (Math.abs(payload.currentTime - videoEl.currentTime) > 1.5) {
                remoteControls.seekRemote(payload.currentTime);
              }
              if (payload.paused && !videoEl.paused && (Date.now() - lastLocalControlAt > 2000)) {
                remoteControls.pauseRemote(payload.currentTime);
              } else if (!payload.paused && videoEl.paused) {
                remoteControls.playRemote(payload.currentTime);
              }
            }
            break;

          case 'sync_request':
            if (videoEl) {
              sendSignal('sync_heartbeat', {
                currentTime: videoEl.currentTime,
                paused: videoEl.paused,
                playbackRate: videoEl.playbackRate,
                bufferedAhead: getBufferedAhead(videoEl)
              });
            }
            break;

          case 'play':
            clearPartnerBufferTimeout();
            pausedMismatchCount = 0;
            state.partnerBuffering = false;
            state.syncStatus = 'synced';
            if (remoteControls) {
              remoteControls.playRemote(payload.currentTime);
            }
            break;

          case 'pause':
            pausedMismatchCount = 0;
            if (remoteControls) {
              remoteControls.pauseRemote(payload.currentTime);
            }
            break;

          case 'seek':
            if (remoteControls && typeof payload.currentTime === 'number') {
              remoteControls.seekRemote(payload.currentTime);
            }
            break;

          case 'buffer_wait':
            if (state.autoWaitOnLag && videoEl && remoteControls && !videoEl.paused) {
              state.partnerBuffering = true;
              state.syncStatus = 'waiting_partner';
              remoteControls.pauseRemote(payload.currentTime);
              clearPartnerBufferTimeout();
              partnerBufferTimeout = $timeout(function () {
                state.partnerBuffering = false;
                state.syncStatus = 'synced';
              }, 12000);
            }
            break;

          case 'buffer_ready':
            if (toastTimeout) {
              $timeout.cancel(toastTimeout);
              toastTimeout = null;
            }
            clearPartnerBufferTimeout();
            if (state.partnerBuffering) {
              state.partnerBuffering = false;
              state.syncStatus = 'synced';
              if (remoteControls && videoEl) {
                if (typeof payload.currentTime === 'number' && Math.abs(payload.currentTime - videoEl.currentTime) > 0.5) {
                  remoteControls.seekRemote(payload.currentTime);
                }
                remoteControls.playRemote(payload.currentTime);
              }
            }
            break;

          case 'sync_heartbeat':
            handleHeartbeat(msg);
            break;

          case 'chat':
            state.messages.push({
              id: msg.msgId || (Date.now() + '-' + Math.random()),
              senderName: msg.senderName || 'Partner',
              isSelf: false,
              text: payload.text || '',
              time: new Date()
            });
            if (!state.panelOpen) {
              state.unreadCount += 1;
              showLiveToast(msg.senderName || 'Partner', payload.text || '');
            }
            break;

          case 'rtc_offer':
            handleRtcOffer(payload, msg.browserSocketUUID);
            break;

          case 'rtc_answer':
            handleRtcAnswer(payload);
            break;

          case 'rtc_ice':
            handleRtcIce(payload);
            break;

          case 'rtc_media_state':
            state.partnerCamOff = !!payload.camOff;
            state.partnerMicMuted = !!payload.micMuted;
            updateRemoteMediaFlags();
            break;

          case 'rtc_hangup':
            closePeerOnly();
            addSystemMessage((msg.senderName || 'Partner') + ' left the video call.');
            break;
        }
      });
    }

    function handleHeartbeat(msg) {
      if (!videoEl || !remoteControls || state.partnerBuffering || state.localBuffering) {
        return;
      }
      var payload = msg.payload || {};
      if (typeof payload.currentTime !== 'number') {
        return;
      }

      // Rough one-way transit compensation clamped safely
      var transitSec = 0;
      if (!payload.paused && msg.sentAt) {
        var rawDelta = (Date.now() - msg.sentAt) / 1000;
        if (rawDelta > 0 && rawDelta < 1.5) {
          transitSec = rawDelta * 0.5;
        }
      }

      var targetTime = payload.currentTime + transitSec;
      var driftSec = targetTime - videoEl.currentTime;
      state.driftMs = Math.round(driftSec * 1000);

      // Avoid play/pause ping-pong right after a local Play/Pause/Seek or transient mismatch
      if (Date.now() - lastLocalControlAt > 3200) {
        if (payload.paused !== videoEl.paused && !state.partnerBuffering) {
          pausedMismatchCount += 1;
          if (pausedMismatchCount >= 2) {
            pausedMismatchCount = 0;
            if (payload.paused && !videoEl.paused) {
              remoteControls.pauseRemote(payload.currentTime);
              return;
            }
            if (!payload.paused && videoEl.paused) {
              remoteControls.playRemote(targetTime);
            }
          }
        } else {
          pausedMismatchCount = 0;
        }
      }

      if (videoEl.paused) {
        return;
      }

      var absDrift = Math.abs(driftSec);
      if (absDrift < 0.55) {
        if (videoEl.playbackRate !== 1.0) {
          videoEl.playbackRate = 1.0;
        }
        state.syncStatus = 'synced';
      } else if (absDrift <= 2.5) {
        // Gentle speed nudge instead of jarring seek
        videoEl.playbackRate = driftSec > 0 ? 1.04 : 0.96;
        state.syncStatus = 'catching_up';
      } else {
        videoEl.playbackRate = 1.0;
        remoteControls.seekRemote(targetTime);
        state.syncStatus = 'catching_up';
      }
    }

    // --- WebRTC Video Call (low-bandwidth QoS so movie stream stays smooth) ---

    function enqueueSignaling(fn) {
      signalingQueue = signalingQueue.then(fn, fn).catch(function (err) {
        console.warn('WebRTC signaling step error:', err);
      });
      return signalingQueue;
    }

    function getIceConfigPromise() {
      if (!iceServersPromise) {
        return Promise.resolve(activeIceServers);
      }
      return new Promise(function (resolve) {
        var settled = false;
        var fallbackTimer = setTimeout(function () {
          if (!settled) {
            settled = true;
            resolve(activeIceServers);
          }
        }, 1200);
        iceServersPromise.then(function (servers) {
          if (!settled) {
            settled = true;
            clearTimeout(fallbackTimer);
            resolve(servers || activeIceServers);
          }
        }, function () {
          if (!settled) {
            settled = true;
            clearTimeout(fallbackTimer);
            resolve(activeIceServers);
          }
        });
      });
    }

    function isIceConnected(pc) {
      if (!pc) return false;
      var cs = pc.connectionState;
      var ics = pc.iceConnectionState;
      return cs === 'connected' || ics === 'connected' || ics === 'completed';
    }

    function updateRemoteMediaFlags() {
      var pc = peerConnection;
      if (!pc || !remoteStream) {
        state.hasRemoteVideo = false;
        state.hasRemoteAudio = false;
        return;
      }
      var videoTracks = remoteStream.getVideoTracks ? remoteStream.getVideoTracks() : [];
      var audioTracks = remoteStream.getAudioTracks ? remoteStream.getAudioTracks() : [];
      var hasLiveVideoTrack = videoTracks.some(function (t) {
        return t.readyState === 'live' && !t.muted;
      });
      state.hasRemoteAudio = audioTracks.some(function (t) {
        return t.readyState === 'live';
      });
      var mediaReady = isIceConnected(pc) || remoteHasRenderedFrame;
      state.hasRemoteVideo = !!(hasLiveVideoTrack && mediaReady && !state.partnerCamOff);
    }

    function notifyRemoteVideoRendering(hasFrames) {
      $rootScope.$evalAsync(function () {
        remoteHasRenderedFrame = !!hasFrames;
        updateRemoteMediaFlags();
      });
    }

    function setRemoteAudioBlocked(blocked) {
      $rootScope.$evalAsync(function () {
        state.remoteAudioBlocked = !!blocked;
      });
    }

    function scheduleIceStallWatchdog(pc) {
      clearIceCheckTimeout();
      iceCheckTimeout = $timeout(function () {
        iceCheckTimeout = null;
        if (!peerConnection || peerConnection !== pc || isIceConnected(pc)) {
          return;
        }
        if (!iceRestartAttempted && localStream) {
          iceRestartAttempted = true;
          enqueueSignaling(function () {
            if (peerConnection === pc && pc.signalingState === 'stable') {
              return createAndSendOffer(pc, { iceRestart: true });
            }
          });
          scheduleIceStallWatchdog(pc);
        } else {
          state.hasRemoteVideo = false;
          state.callState = 'error';
          state.callError = hasTurnServer
            ? 'Could not connect video call. Tap Retry.'
            : 'Direct P2P video blocked by router/mobile NAT. Tap Retry or configure TURN in Settings.';
        }
      }, 10000);
    }

    function handleConnectionStateUpdate(pc) {
      if (pc !== peerConnection) return;
      var cs = pc.connectionState;
      var ics = pc.iceConnectionState;

      if (cs === 'connected' || ics === 'connected' || ics === 'completed') {
        clearIceCheckTimeout();
        iceRestartAttempted = false;
        sdpRecoveryAttempted = false;
        state.callError = '';
        state.callState = 'connected';
        updateRemoteMediaFlags();
        if (onStreamsUpdated) {
          onStreamsUpdated(localStream, remoteStream);
        }
      } else if (ics === 'checking' || cs === 'connecting') {
        if (!iceCheckTimeout) {
          scheduleIceStallWatchdog(pc);
        }
      } else if (cs === 'failed' || ics === 'failed') {
        clearIceCheckTimeout();
        if (!iceRestartAttempted && localStream) {
          iceRestartAttempted = true;
          enqueueSignaling(function () {
            if (peerConnection === pc && pc.signalingState === 'stable') {
              return createAndSendOffer(pc, { iceRestart: true });
            }
          });
          scheduleIceStallWatchdog(pc);
        } else {
          state.hasRemoteVideo = false;
          state.callState = 'error';
          state.callError = hasTurnServer
            ? 'Video call disconnected. Tap Retry.'
            : 'Video blocked by NAT/firewall. Tap Retry or add a TURN server in Settings.';
        }
      } else if (cs === 'disconnected' || ics === 'disconnected') {
        if (!iceCheckTimeout) {
          scheduleIceStallWatchdog(pc);
        }
      }
    }

    function ensurePeerConnection() {
      if (peerConnection) {
        return peerConnection;
      }

      var pc = new RTCPeerConnection({
        iceServers: activeIceServers,
        iceCandidatePoolSize: 4
      });
      pc._wpGen = ++pcGeneration;
      remoteStream = new MediaStream();
      remoteHasRenderedFrame = false;
      iceRestartAttempted = false;
      activeOfferId = null;

      pc.onicecandidate = function (event) {
        if (event.candidate) {
          sendSignal('rtc_ice', { candidate: event.candidate });
        }
      };

      pc.ontrack = function (event) {
        if (!remoteStream) {
          remoteStream = new MediaStream();
        }
        var incomingTrack = event.track;
        if (incomingTrack) {
          var existing = remoteStream.getTracks().some(function (t) { return t.id === incomingTrack.id; });
          if (!existing) {
            // Remove stale ended tracks of the same kind before adding replacement track
            remoteStream.getTracks().forEach(function (oldTrack) {
              if (oldTrack.kind === incomingTrack.kind && oldTrack.readyState === 'ended') {
                try { remoteStream.removeTrack(oldTrack); } catch (e) {}
              }
            });
            remoteStream.addTrack(incomingTrack);
          }

          var refresh = function () {
            $rootScope.$evalAsync(function () {
              updateRemoteMediaFlags();
              if (onStreamsUpdated) {
                onStreamsUpdated(localStream, remoteStream);
              }
            });
          };
          incomingTrack.onunmute = refresh;
          incomingTrack.onmute = refresh;
          incomingTrack.onended = refresh;
        }

        $rootScope.$evalAsync(function () {
          if (!localStream && !isIceConnected(pc)) {
            state.callState = 'incoming';
          }
          updateRemoteMediaFlags();
          if (onStreamsUpdated) {
            onStreamsUpdated(localStream, remoteStream);
          }
        });
      };

      pc.oniceconnectionstatechange = function () {
        $rootScope.$evalAsync(function () {
          handleConnectionStateUpdate(pc);
        });
      };

      pc.onconnectionstatechange = function () {
        $rootScope.$evalAsync(function () {
          handleConnectionStateUpdate(pc);
        });
      };

      peerConnection = pc;
      return pc;
    }

    function applyBitrateCap(pc) {
      try {
        pc.getSenders().forEach(function (sender) {
          if (!sender.track || !sender.getParameters || !sender.setParameters) return;
          var params = sender.getParameters();
          if (!params.encodings || !params.encodings.length) {
            params.encodings = [{}];
          }
          if (sender.track.kind === 'video') {
            params.encodings[0].maxBitrate = 350000;
            params.encodings[0].maxFramerate = 24;
          } else if (sender.track.kind === 'audio') {
            params.encodings[0].maxBitrate = 48000;
          }
          sender.setParameters(params).catch(function () {});
        });
      } catch (e) {}
    }

    function requestCameraAndMic() {
      var preferred = {
        video: {
          facingMode: 'user',
          width: { ideal: 480, max: 640 },
          height: { ideal: 360, max: 480 },
          frameRate: { ideal: 20, max: 24 }
        },
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      };
      return navigator.mediaDevices.getUserMedia(preferred).catch(function (err) {
        if (err && (err.name === 'OverconstrainedError' || err.name === 'ConstraintNotSatisfiedError')) {
          return navigator.mediaDevices.getUserMedia({ video: true, audio: true });
        }
        if (err && (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError')) {
          return navigator.mediaDevices.getUserMedia({ video: true, audio: false }).catch(function () {
            return navigator.mediaDevices.getUserMedia({ video: false, audio: true });
          });
        }
        return Promise.reject(err);
      });
    }

    function attachLocalTracksToPeer(pc, stream) {
      var existingSenders = pc.getSenders ? pc.getSenders() : [];
      var transceivers = pc.getTransceivers ? pc.getTransceivers() : [];
      var tasks = [];

      stream.getTracks().forEach(function (track) {
        var matchingSender = existingSenders.find(function (s) {
          return s.track && s.track.kind === track.kind;
        });
        if (!matchingSender && transceivers.length) {
          var tx = transceivers.find(function (t) {
            if (t.stopped) return false;
            var rKind = t.receiver && t.receiver.track && t.receiver.track.kind;
            var sKind = t.sender && t.sender.track && t.sender.track.kind;
            return (sKind === track.kind || rKind === track.kind) && t.sender;
          });
          if (tx) {
            try { tx.direction = 'sendrecv'; } catch (e) {}
            matchingSender = tx.sender;
          }
        }
        if (matchingSender && matchingSender.replaceTrack) {
          var p = matchingSender.replaceTrack(track).then(function () {
            if (matchingSender.setStreams) {
              try { matchingSender.setStreams(stream); } catch (e) {}
            }
          }).catch(function () {
            pc.addTrack(track, stream);
          });
          tasks.push(p);
        } else {
          pc.addTrack(track, stream);
        }
      });

      return Promise.all(tasks);
    }

    function createAndSendOffer(pc, options) {
      if (!pc || pc !== peerConnection) {
        return Promise.resolve();
      }
      var offerId = (pc._wpGen || pcGeneration) + ':' + (++offerSeq);
      activeOfferId = offerId;
      makingOffer = true;
      var clearMakingOffer = function () { makingOffer = false; };
      return pc.createOffer(options || {}).then(function (offer) {
        if (pc !== peerConnection) return;
        return pc.setLocalDescription(offer);
      }).then(function () {
        if (pc !== peerConnection || !pc.localDescription) return;
        sendSignal('rtc_offer', { sdp: pc.localDescription, offerId: offerId });
      }).then(clearMakingOffer, function (err) {
        clearMakingOffer();
        if (activeOfferId === offerId) {
          activeOfferId = null;
        }
        return Promise.reject(err);
      });
    }

    function recoverPeerAfterSdpError() {
      if (sdpRecoveryAttempted || !state.active) {
        return;
      }
      sdpRecoveryAttempted = true;
      closePeerOnly();
      if (localStream) {
        $rootScope.$evalAsync(function () {
          state.callState = 'calling';
        });
        renegotiateWithActiveLocalStream();
      }
    }

    function renegotiateWithActiveLocalStream() {
      if (!localStream || !state.active) return;
      getIceConfigPromise().then(function () {
        return enqueueSignaling(function () {
          if (!localStream || !state.active) return;
          var pc = ensurePeerConnection();
          return attachLocalTracksToPeer(pc, localStream).then(function () {
            applyBitrateCap(pc);
            sendSignal('rtc_media_state', { camOff: state.camOff, micMuted: state.micMuted });
            if (pc.signalingState === 'stable') {
              return createAndSendOffer(pc);
            }
          });
        });
      });
    }

    function startCall() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        state.callState = 'error';
        state.callError = 'Camera/Mic requires HTTPS or localhost.';
        return;
      }

      if (state.callState === 'error' && peerConnection) {
        closePeerOnly();
      }

      state.callError = '';
      state.callState = 'requesting';

      var hasLiveLocal = localStream && localStream.getTracks().some(function (t) { return t.readyState === 'live'; });
      var mediaPromise = hasLiveLocal ? Promise.resolve(localStream) : requestCameraAndMic();

      Promise.all([getIceConfigPromise(), mediaPromise]).then(function (results) {
        var stream = results[1];
        if (!state.active) {
          if (!hasLiveLocal && stream) {
            stream.getTracks().forEach(function (t) { t.stop(); });
          }
          return;
        }

        $rootScope.$evalAsync(function () {
          var hasVideoTrack = stream.getVideoTracks().length > 0;
          localStream = stream;
          state.hasLocalVideo = hasVideoTrack;
          state.micMuted = false;
          state.camOff = !hasVideoTrack;
          state.incomingCall = false;
          state.callState = isIceConnected(peerConnection) ? 'connected' : 'calling';

          var pc = ensurePeerConnection();
          if (onStreamsUpdated) {
            onStreamsUpdated(localStream, remoteStream);
          }
          scheduleIceStallWatchdog(pc);

          enqueueSignaling(function () {
            if (!state.active || pc !== peerConnection) return;
            return attachLocalTracksToPeer(pc, stream).then(function () {
              applyBitrateCap(pc);
              sendSignal('rtc_media_state', { camOff: state.camOff, micMuted: state.micMuted });
              if (pc.signalingState === 'stable') {
                return createAndSendOffer(pc);
              }
            }).catch(function (err) {
              $rootScope.$evalAsync(function () {
                state.callState = 'error';
                state.callError = (err && err.message) || 'Could not start call.';
              });
            });
          });
        });
      }).catch(function (err) {
        $rootScope.$evalAsync(function () {
          state.callState = 'error';
          state.callError = (err && err.message) || 'Camera/microphone permission denied.';
        });
      });
    }

    function handleRtcOffer(payload, senderUUID) {
      if (!payload || !payload.sdp) return;
      getIceConfigPromise().then(function () {
        return enqueueSignaling(function () {
          if (!state.active) return;
          var pc = ensurePeerConnection();

          var partnerId = state.partnerUUID || senderUUID || '';
          var myId = socketService.browserSocketUUID || '';
          var isPolite = myId < partnerId;
          var offerCollision = makingOffer || pc.signalingState !== 'stable';

          ignoreOffer = !isPolite && offerCollision;
          if (ignoreOffer) {
            return;
          }

          $rootScope.$evalAsync(function () {
            state.incomingCall = !localStream;
            if (!localStream && !isIceConnected(pc)) {
              state.callState = 'incoming';
            }
          });

          var prepPromise = (pc.signalingState !== 'stable')
            ? pc.setLocalDescription({ type: 'rollback' }).then(function () {
                pendingIceCandidates = [];
                activeOfferId = null;
              }, function () {})
            : Promise.resolve();

          return prepPromise.then(function () {
            return pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
          }).then(function () {
            flushPendingIce(pc);
            if (localStream) {
              return attachLocalTracksToPeer(pc, localStream).then(function () {
                applyBitrateCap(pc);
                sendSignal('rtc_media_state', { camOff: state.camOff, micMuted: state.micMuted });
              });
            }
          }).then(function () {
            return pc.createAnswer();
          }).then(function (answer) {
            return pc.setLocalDescription(answer);
          }).then(function () {
            sendSignal('rtc_answer', { sdp: pc.localDescription, offerId: payload.offerId || null });
          }).catch(function (err) {
            console.warn('WebRTC offer handling failed:', err);
            recoverPeerAfterSdpError();
          });
        });
      });
    }

    function handleRtcAnswer(payload) {
      if (!payload || !payload.sdp) return;
      enqueueSignaling(function () {
        if (!peerConnection || peerConnection.signalingState !== 'have-local-offer') {
          return;
        }
        if (payload.offerId && activeOfferId && payload.offerId !== activeOfferId) {
          return;
        }
        ignoreOffer = false;
        return peerConnection.setRemoteDescription(new RTCSessionDescription(payload.sdp)).then(function () {
          activeOfferId = null;
          sdpRecoveryAttempted = false;
          flushPendingIce(peerConnection);
        }).catch(function (err) {
          console.warn('WebRTC answer failed:', err);
          recoverPeerAfterSdpError();
        });
      });
    }

    function handleRtcIce(payload) {
      if (!payload || !payload.candidate) return;
      var candidate = new RTCIceCandidate(payload.candidate);
      if (peerConnection && peerConnection.remoteDescription) {
        peerConnection.addIceCandidate(candidate).catch(function () {});
      } else {
        pendingIceCandidates.push(candidate);
      }
    }

    function flushPendingIce(pc) {
      while (pendingIceCandidates.length) {
        var c = pendingIceCandidates.shift();
        pc.addIceCandidate(c).catch(function () {});
      }
    }

    function toggleMute() {
      if (!localStream) return;
      state.micMuted = !state.micMuted;
      localStream.getAudioTracks().forEach(function (t) {
        t.enabled = !state.micMuted;
      });
      sendSignal('rtc_media_state', { camOff: state.camOff, micMuted: state.micMuted });
    }

    function toggleCamera() {
      if (!localStream) return;
      state.camOff = !state.camOff;
      localStream.getVideoTracks().forEach(function (t) {
        t.enabled = !state.camOff;
      });
      sendSignal('rtc_media_state', { camOff: state.camOff, micMuted: state.micMuted });
    }

    function closePeerOnly() {
      clearIceCheckTimeout();
      makingOffer = false;
      ignoreOffer = false;
      iceRestartAttempted = false;
      activeOfferId = null;
      remoteHasRenderedFrame = false;
      pendingOutgoingSignals = pendingOutgoingSignals.filter(function (item) {
        return item.type !== 'rtc_offer' && item.type !== 'rtc_answer' && item.type !== 'rtc_ice' && item.type !== 'rtc_media_state';
      });
      if (peerConnection) {
        try { peerConnection.close(); } catch (e) {}
        peerConnection = null;
      }
      remoteStream = null;
      pendingIceCandidates = [];
      state.hasRemoteVideo = false;
      state.hasRemoteAudio = false;
      state.remoteAudioBlocked = false;
      state.partnerCamOff = false;
      state.partnerMicMuted = false;
      state.incomingCall = false;
      if (!localStream) {
        state.callState = 'idle';
      }
      if (onStreamsUpdated) {
        onStreamsUpdated(localStream, null);
      }
    }

    function hangupCall() {
      sdpRecoveryAttempted = false;
      if (localStream) {
        localStream.getTracks().forEach(function (t) { t.stop(); });
        localStream = null;
      }
      state.hasLocalVideo = false;
      state.micMuted = false;
      state.camOff = false;
      closePeerOnly();
      state.callState = 'idle';
      state.callError = '';
      sendSignal('rtc_hangup', {});
    }

    function togglePanel() {
      state.panelOpen = !state.panelOpen;
      if (state.panelOpen) {
        state.unreadCount = 0;
      }
    }

    function destroy() {
      if (heartbeatInterval) {
        $interval.cancel(heartbeatInterval);
        heartbeatInterval = null;
      }
      if (toastTimeout) {
        $timeout.cancel(toastTimeout);
        toastTimeout = null;
      }
      if (localBufferDebounce) {
        $timeout.cancel(localBufferDebounce);
        localBufferDebounce = null;
      }
      clearIceCheckTimeout();
      sentBufferWait = false;
      pausedMismatchCount = 0;
      msgSeq = 0;
      seenMsgIds = {};
      seenMsgOrder = [];
      makingOffer = false;
      ignoreOffer = false;
      iceRestartAttempted = false;
      sdpRecoveryAttempted = false;
      activeOfferId = null;
      pendingOutgoingSignals = [];
      remoteHasRenderedFrame = false;
      signalingQueue = Promise.resolve();
      iceServersPromise = null;
      clearPartnerBufferTimeout();
      if (signalUnsubscribe) {
        signalUnsubscribe();
        signalUnsubscribe = null;
      }
      if (localStream) {
        localStream.getTracks().forEach(function (t) { t.stop(); });
        localStream = null;
      }
      if (peerConnection) {
        try { peerConnection.close(); } catch (e) {}
        peerConnection = null;
      }
      videoEl = null;
      remoteControls = null;
      remoteStream = null;
      pendingIceCandidates = [];
      onStreamsUpdated = null;
      angular.copy(createInitialState(), state);
    }

    return {
      getState: function () { return state; },
      getStreams: function () { return { localStream: localStream, remoteStream: remoteStream }; },
      init: init,
      onSocketConnected: onSocketConnected,
      attachVideo: attachVideo,
      sendPlay: sendPlay,
      sendPause: sendPause,
      sendSeek: sendSeek,
      notifyBuffering: notifyBuffering,
      requestResync: requestResync,
      sendChat: sendChat,
      startCall: startCall,
      hangupCall: hangupCall,
      toggleMute: toggleMute,
      toggleCamera: toggleCamera,
      togglePanel: togglePanel,
      notifyRemoteVideoRendering: notifyRemoteVideoRendering,
      setRemoteAudioBlocked: setRemoteAudioBlocked,
      destroy: destroy
    };
  });
