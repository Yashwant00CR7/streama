'use strict';

angular.module('streama').directive('watchPartyOverlay', [
  'watchPartyService', '$timeout', '$rootScope', '$stateParams',
  function (watchPartyService, $timeout, $rootScope, $stateParams) {
    return {
      restrict: 'E',
      templateUrl: '/streama/watch-party-overlay.htm',
      scope: {},
      link: function ($scope, $elem) {
        $scope.wp = watchPartyService.getState();
        $scope.ui = {
          chatInput: '',
          copiedInvite: false,
          showEmojis: false
        };

        $scope.$watch(function () {
          return watchPartyService.getState();
        }, function (newState) {
          $scope.wp = newState;
        });

        function ensureRemoteVideoListeners(remoteVid) {
          if (!remoteVid || remoteVid.__wpBound) return;
          remoteVid.__wpBound = true;
          var checkFrames = function () {
            if (remoteVid.videoWidth > 0 || remoteVid.readyState >= 2) {
              watchPartyService.notifyRemoteVideoRendering(true);
            }
          };
          remoteVid.addEventListener('loadeddata', checkFrames);
          remoteVid.addEventListener('playing', checkFrames);
          remoteVid.addEventListener('resize', checkFrames);
          remoteVid.addEventListener('emptied', function () {
            watchPartyService.notifyRemoteVideoRendering(false);
          });
        }

        function tryPlayRemote(remoteVid) {
          if (!remoteVid || !remoteVid.play) return;
          var p = remoteVid.play();
          if (p && typeof p.then === 'function') {
            p.then(function () {
              if (!remoteVid.muted) {
                watchPartyService.setRemoteAudioBlocked(false);
              }
            }, function () {
              if (!remoteVid.muted) {
                remoteVid.muted = true;
                watchPartyService.setRemoteAudioBlocked(true);
                var mutedPlay = remoteVid.play();
                if (mutedPlay && typeof mutedPlay.catch === 'function') {
                  mutedPlay.catch(function () {});
                }
              }
            });
          }
        }

        function bindVideoStreams(streams) {
          if (!streams) return;
          $timeout(function () {
            var localVid = $elem[0].querySelector('.wp-local-video');
            var remoteVid = $elem[0].querySelector('.wp-remote-video');
            if (localVid) {
              if (streams.localStream) {
                if (localVid.srcObject !== streams.localStream) {
                  localVid.srcObject = streams.localStream;
                }
                if (localVid.paused && localVid.play) {
                  localVid.play().catch(function () {});
                }
              } else if (localVid.srcObject) {
                localVid.srcObject = null;
              }
            }
            if (remoteVid) {
              ensureRemoteVideoListeners(remoteVid);
              if (streams.remoteStream) {
                if (remoteVid.srcObject !== streams.remoteStream) {
                  remoteVid.srcObject = streams.remoteStream;
                }
                tryPlayRemote(remoteVid);
              } else if (remoteVid.srcObject) {
                remoteVid.srcObject = null;
              }
            }
          });
        }

        function unmuteRemoteOnGesture() {
          var remoteVid = $elem[0].querySelector('.wp-remote-video');
          if (remoteVid && remoteVid.muted && $scope.wp && $scope.wp.remoteAudioBlocked) {
            remoteVid.muted = false;
            tryPlayRemote(remoteVid);
          }
        }

        if (watchPartyService.getStreams) {
          bindVideoStreams(watchPartyService.getStreams());
        }

        $scope.$on('watchPartyStreams', function (e, streams) {
          bindVideoStreams(streams);
        });

        $scope.$watch(function () {
          return [$scope.wp && $scope.wp.active, $scope.wp && $scope.wp.callMinimized, $scope.wp && $scope.wp.hasRemoteVideo].join(':');
        }, function () {
          if (watchPartyService.getStreams) {
            bindVideoStreams(watchPartyService.getStreams());
          }
        });

        $scope.$watch('wp.messages.length', function () {
          $timeout(function () {
            var list = $elem[0].querySelector('.wp-chat-messages');
            if (list) {
              list.scrollTop = list.scrollHeight;
            }
          });
        });

        $scope.sendChat = function () {
          var text = $scope.ui.chatInput;
          if (!text || !text.trim()) return;
          $scope.ui.chatInput = '';
          $scope.ui.showEmojis = false;
          watchPartyService.sendChat(text);
        };

        $scope.sendReaction = function (emoji) {
          watchPartyService.sendChat(emoji);
          $scope.ui.showEmojis = false;
        };

        $scope.onChatKeydown = function (e) {
          e.stopPropagation();
          if (e.keyCode === 13 && !e.shiftKey) {
            e.preventDefault();
            $scope.sendChat();
          }
        };

        $scope.copyInviteLink = function () {
          var videoId = ($scope.wp && $scope.wp.videoId) || $stateParams.videoId;
          var sessionId = ($scope.wp && $scope.wp.sessionId) || $stateParams.sessionId;
          var url = ($rootScope.buildWatchUrl && videoId)
            ? $rootScope.buildWatchUrl(videoId, sessionId)
            : window.location.href;
          var markCopied = function () {
            $scope.$evalAsync(function () {
              $scope.ui.copiedInvite = true;
              $timeout(function () { $scope.ui.copiedInvite = false; }, 2200);
            });
          };
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(url).then(markCopied, function () {
              var input = document.createElement('input');
              input.value = url;
              document.body.appendChild(input);
              input.select();
              try { document.execCommand('copy'); } catch (e) {}
              document.body.removeChild(input);
              markCopied();
            });
          } else {
            var input = document.createElement('input');
            input.value = url;
            document.body.appendChild(input);
            input.select();
            try { document.execCommand('copy'); } catch (e) {}
            document.body.removeChild(input);
            markCopied();
          }
        };

        $scope.toggleAutoWait = function () {
          $scope.wp.autoWaitOnLag = !$scope.wp.autoWaitOnLag;
        };

        $scope.startCall = function () {
          unmuteRemoteOnGesture();
          watchPartyService.startCall();
        };
        $scope.unmuteRemoteAudio = function () {
          var remoteVid = $elem[0].querySelector('.wp-remote-video');
          if (remoteVid) {
            remoteVid.muted = false;
            tryPlayRemote(remoteVid);
          }
          watchPartyService.setRemoteAudioBlocked(false);
        };
        $scope.hangupCall = function () { watchPartyService.hangupCall(); };
        $scope.toggleMute = function () { unmuteRemoteOnGesture(); watchPartyService.toggleMute(); };
        $scope.toggleCamera = function () { unmuteRemoteOnGesture(); watchPartyService.toggleCamera(); };
        $scope.togglePanel = function () { watchPartyService.togglePanel(); };
        $scope.requestResync = function () { watchPartyService.requestResync(); };
        $scope.toggleMinimizeCall = function () { unmuteRemoteOnGesture(); $scope.wp.callMinimized = !$scope.wp.callMinimized; };
        $scope.toggleCallDock = function () { $scope.wp.callDocked = !$scope.wp.callDocked; };
      }
    };
  }
]);
