'use strict';

angular.module('streama').directive('streamaVideoPlayer', [
  'uploadService', 'apiService', 'localStorageService', '$timeout', 'playerService', '$http', '$sce', 'modalService', '$interval', 'watchPartyService', '$rootScope',
  function (uploadService, apiService, localStorageService, $timeout, playerService, $http, $sce, modalService, $interval, watchPartyService, $rootScope) {

    return {
      restrict: 'AE',
      templateUrl: '/streama/streama-video-player.htm',
      scope: {
        options: '='
      },

      link: function ($scope, $elem, $attrs) {
        var video;
        var controlDisplayTimeout;
        var overlayTimeout;
        var volumeChangeTimeout;
        var currentTimeChangeTimeout;
        var isTimeScrubbingActive = false;
        var currEpisode = null;
        var skippingDuration = 20;  //Skipping duration for holding an arrow key to left or right.
        var longSkippingDuration = 60; //Skipping duration for holding ctrl + arrow key.
        var END_OF_VIDEO = 30;
        var skipIntro = true;         //Userflag intro should be skipped
        var minimizeOnOutro = true;   //Userflag skip to next episode on outro
        var videoSrc = $scope.options.videoSrc.toString();
        var transcodingPollInterval = null;
        var dynamicSubTrack = null;
        var lastTouchAt = 0;

        $scope.showControls = showControls;
        $scope.onMouseMove = onMouseMove;
        $scope.onMouseLeave = onMouseLeave;
        $scope.delayHideControls = delayHideControls;
        $scope.toggleLock = toggleLock;
        $scope.toggleSelectEpisodes = toggleSelectEpisodes;
        $scope.createNewPlayerSession = createNewPlayerSession;
        $scope.openPlaybackOptions = openPlaybackOptions;
        $scope.toggleTextTrack = toggleTextTrack;
        $scope.selectSubtitle = selectSubtitle;
        $scope.changeSubtitle = changeSubtitle;
        $scope.hideSubtitle = hideSubtitle;
        $scope.playerVolumeToggle = playerVolumeToggle;
        $scope.play = play;
        $scope.pause = pause;
        $scope.skip = skip;
        $scope.closeVideo = closeVideo;
        $scope.clickVideo = clickVideo;
        $scope.fullScreen = toggleFullScreen;
        $scope.getCustomSubtitleSize = getCustomSubtitleSize;
        $scope.next = $scope.options.onNext;
        $scope.wpState = watchPartyService.getState();
        $scope.controlsLocked = false;
        $scope.lockHintVisible = false;
        $scope.isLandscapeCinema = false;
        $scope.isTouchDevice = false;
        $scope.isInitialized = false;
        $scope.isNextVideoShowing = false;
        $scope.loading = true;
        $scope.initialPlay = false;
        $scope.isTranscoding = false;
        $scope.transcodingProgress = 0;

        if (!$scope.options.isExternalLink && $scope.options.selectedVideoFile && $scope.options.selectedVideoFile.needsTranscoding) {
          checkVideoAndInit();
        } else {
          initDirective();
          if (!$scope.options.isExternalLink && videoSrc) {
            $http.head(videoSrc).then(null, function (response) {
              if (response && response.status === 406) {
                $scope.options.onError('FILE_IN_FS_NOT_FOUND');
              }
            });
          }
        }

        function checkVideoAndInit() {
          $http.head(videoSrc)
            .then(function (response) {
              initDirective();
            }, function (response) {
              if (response.status === 406) {
                $scope.options.onError('FILE_IN_FS_NOT_FOUND');
              } else if (response.status === 202) {
                // Transcoding in progress - show transcoding UI and poll for completion
                handleTranscodingResponse(response.data);
              } else {
                initDirective();
              }
            });
        }

        function handleTranscodingResponse(data) {
          $scope.isTranscoding = true;
          $scope.transcodingProgress = (data && data.progress) ? Math.round(data.progress * 100) : 0;
          $scope.loading = false;

          // Start polling for transcoding status
          if (!transcodingPollInterval) {
            var fileId = $scope.options.selectedVideoFile.id;
            transcodingPollInterval = $interval(function () {
              apiService.file.transcodingStatus(fileId).then(function (response) {
                var status = response.data;
                $scope.transcodingProgress = status.progress ? Math.round(status.progress * 100) : 0;

                if (status.status === 'ready' || status.status === 'completed' || status.hasTranscodedAudio) {
                  // Transcoding complete - stop polling and init player
                  $interval.cancel(transcodingPollInterval);
                  transcodingPollInterval = null;
                  $scope.isTranscoding = false;
                  $scope.loading = true;
                  initDirective();
                } else if (status.status === 'failed') {
                  $interval.cancel(transcodingPollInterval);
                  transcodingPollInterval = null;
                  $scope.isTranscoding = false;
                  $scope.options.onError('TRANSCODING_FAILED');
                }
              }, function (error) {
                // On error, keep polling
                console.warn('Transcoding status check failed:', error);
              });
            }, 3000); // Poll every 3 seconds
          }
        }

        function initDirective() {
          $scope.isInitialized = true;

          $elem.addClass('nocursor');

          initMouseWheel();
          initMousetrap();
          initExternalTriggers();
          initIsMobile();
          initTouchGuard();
          initOrientationFullscreen();


          $scope.$on('$destroy', onDirectiveDestroy);
          $scope.$on('$stateChangeSuccess', onStateChangeSuccess);

          $timeout(function () {
            var $video = $elem.find('video');
            $video.bind("contextmenu", function () {
              return false;
            });
            video = $video[0];
            video.oncanplay = oncanplay;
            video.onloadeddata = function () { $scope.$evalAsync(function () { $scope.loading = false; }); };
            video.oncanplaythrough = function () { $scope.$evalAsync(function () { $scope.loading = false; }); };
            video.onseeked = function () { $scope.$evalAsync(function () { $scope.loading = false; }); };
            video.onwaiting = onwaiting;
            video.onplaying = onplaying;
            video.onerror = onerror;
            video.ontimeupdate = ontimeupdate;
            video.addEventListener('ended', onVideoEnded);
            watchPartyService.attachVideo(video, {
              playRemote: function (targetTime) {
                if (typeof targetTime === 'number' && Math.abs(video.currentTime - targetTime) > 0.6) {
                  video.currentTime = targetTime;
                }
                $scope.play({ currentPlayerTime: targetTime, remote: true });
              },
              pauseRemote: function (targetTime) {
                $scope.pause({ currentPlayerTime: targetTime, remote: true });
              },
              seekRemote: function (targetTime) {
                if (typeof targetTime === 'number') {
                  video.currentTime = targetTime;
                  $scope.currentTime = targetTime;
                }
              }
            });
            $scope.scrubberOptions = generateScrupperOoptions();
            $scope.volumeScrubberOptions = generateVolumeScrubberOptions();
            $scope.volumeLevel = localStorageService.get('volumeLevel') || 5;
            setVolume($scope.volumeLevel);
            $scope.options.subtitleDelay = parseFloat(localStorageService.get('subtitleDelay_' + $scope.options.videoId)) || 0;

            var selectedSubtitleLanguage = localStorageService.get('selectedSubtitleLanguage');

            if (selectedSubtitleLanguage) {
              var selectedSubtitle = _.find($scope.options.subtitles, {subtitleSrcLang: selectedSubtitleLanguage});
              changeSubtitle(selectedSubtitle, $scope.options.subtitleDelay);
            }
            var savedVideoFileLabel = localStorageService.get('selectedVideoFile');
            if (savedVideoFileLabel) {
              var selectedVideoFile = _.find($scope.options.videoFiles, {label: savedVideoFileLabel});
              changeVideoFile(selectedVideoFile);
            }
            //Autoloads sub#0 if the setting is true on Admin>Settings, and if the subtitle exists (by Norwelian)
            var sub_auto_load_value = false;
            apiService.settings.list().then(function(data){
                data['data'].forEach(function callback(currentValue, index, array) {
                    if(currentValue.name == "subtitle_auto_load")
                        sub_auto_load_value = currentValue.parsedValue;
                });
                if(sub_auto_load_value && $scope.options.subtitles && $scope.options.subtitles.length){
                    hideSubtitle();
                    changeSubtitle($scope.options.subtitles[0], $scope.options.subtitleDelay);
                }
            });

            $scope.options.subtitleSize = localStorageService.get('subtitleSize') || 'md';
            $scope.options.hasCustomSubtitleSize = localStorageService.get('hasCustomSubtitleSize') || false;
            $scope.options.customSubtitleSize = localStorageService.get('customSubtitleSize') || null;
          });
        }

        //$scope.controlsVisible = true;
        function isRecentTouch() {
          return (Date.now() - lastTouchAt) < 1000;
        }

        function onTouchStageInput(e) {
          if (e && e.type === 'pointerdown' && e.pointerType && e.pointerType !== 'touch' && e.pointerType !== 'pen') {
            return;
          }
          lastTouchAt = Date.now();
          if (!$scope.isTouchDevice) {
            $scope.$evalAsync(function () {
              $scope.isTouchDevice = true;
            });
          }
        }

        function initTouchGuard() {
          var hostEl = $elem[0];
          if (!hostEl) {
            return;
          }
          hostEl.addEventListener('touchstart', onTouchStageInput, { passive: true });
          hostEl.addEventListener('pointerdown', onTouchStageInput, { passive: true });
        }

        function onMouseMove() {
          if (isRecentTouch() || $scope.isMobile) {
            return;
          }
          showControls();
        }

        function onMouseLeave() {
          if (isRecentTouch() || $scope.isMobile) {
            return;
          }
          delayHideControls();
        }

        function showControls() {
          $elem.removeClass('nocursor');
          $timeout.cancel(controlDisplayTimeout);
          $timeout.cancel(overlayTimeout);
          $scope.controlsVisible = true;
          $scope.overlayVisible = false;

          var hideAfterMs = (isTouchViewport() || $scope.isTouchDevice) ? 3400 : 2400;
          controlDisplayTimeout = $timeout(function () {
            if ($scope.volumeOpen || isTimeScrubbingActive) {
              showControls();
              return;
            }
            $scope.controlsVisible = false;

            if (!$scope.playing && !$scope.wpState.active) {
              overlayTimeout = $timeout(function () {
                if (!$scope.playing && !$scope.wpState.active) {
                  $scope.overlayVisible = true;
                }
              }, 5000);
            } else {
              $elem.addClass('nocursor');
            }

          }, hideAfterMs);
        }

        function delayHideControls() {
          $timeout.cancel(controlDisplayTimeout);
          controlDisplayTimeout = $timeout(function () {
            if (!$scope.volumeOpen && !isTimeScrubbingActive && $scope.playing) {
              $scope.controlsVisible = false;
              $elem.addClass('nocursor');
            }
          }, 800);
        }

        function toggleLock(e) {
          if (e) e.stopPropagation();
          $scope.controlsLocked = !$scope.controlsLocked;
          if ($scope.controlsLocked) {
            $scope.controlsVisible = false;
            $scope.lockHintVisible = true;
            $timeout(function () { $scope.lockHintVisible = false; }, 1600);
          } else {
            $scope.lockHintVisible = false;
            showControls();
          }
        }

        function generateScrupperOoptions() {
          return {
            orientation: 'horizontal',
            min: 0,
            max: 255,
            range: 'min',
            change: function (e, slider) {
              angular.element('#playerDurationSlider .ui-slider-handle').blur();
            },
            start: function () {
              isTimeScrubbingActive = true;
            },
            stop: function (e, slider) {
              isTimeScrubbingActive = false;
              angular.element('#playerDurationSlider .ui-slider-handle').blur();
              video.currentTime = slider.value;
              $scope.currentTime = slider.value;
              $scope.options.onTimeChange(slider, $scope.videoDuration);

            }
          };
        }

        function generateVolumeScrubberOptions() {
          return {
            orientation: 'vertical',
            range: 'min',
            change: function (e, slider) {
              setVolume(slider.value);
              angular.element('#playerVolumeSlider .ui-slider-handle').blur();
            },
            slide: function (e, slider) {
              setVolume(slider.value);
              angular.element('#playerVolumeSlider .ui-slider-handle').blur();
            }
          };
        }

        function closeVideo() {

          //If full screen is enabled, it will be canceled.
          if ($scope.isFullScreen == true) {
            $scope.fullScreen();
          }

          $scope.options.onClose();
        }

        function clickVideo(e) {
          if (e && e.target && e.target.closest && e.target.closest('.fs-top-bar, .player-controls-wrapper, .fs-center-play, .fs-lock-pill, .wp-top-actions, .wp-call-dock, .wp-chat-float, .next-video-overlay')) {
            return;
          }
          if ($scope.controlsLocked) {
            $scope.lockHintVisible = !$scope.lockHintVisible;
            if ($scope.lockHintVisible) {
              $timeout(function () { $scope.lockHintVisible = false; }, 2200);
            }
            return;
          }
          if (isRecentTouch() || isTouchViewport() || $scope.isTouchDevice) {
            if ($scope.controlsVisible) {
              $timeout.cancel(controlDisplayTimeout);
              $scope.controlsVisible = false;
            } else {
              showControls();
            }
            return;
          }
          if ($rootScope.currentUser == null) {
            if ($scope.controlsVisible) {
              $timeout.cancel(controlDisplayTimeout);
              $scope.controlsVisible = false;
            } else {
              showControls();
            }
            return;
          }
          showControls();
          $scope.options.onVideoClick();
        }

        function getCustomSubtitleSize() {
          return $scope.options.hasCustomSubtitleSize ? $scope.options.customSubtitleSize : null;
        }

        function isTouchViewport() {
          return $scope.isMobile ||
            (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) ||
            Math.min(window.innerWidth || 9999, window.innerHeight || 9999) <= 600;
        }

        function isLandscapeViewport() {
          if (window.matchMedia) {
            return window.matchMedia('(orientation: landscape)').matches;
          }
          return (window.innerWidth || 0) > (window.innerHeight || 0);
        }

        function enterFullScreenSafe() {
          var target = $elem[0].querySelector('.video-wrapper-inner') || $elem[0] || document.documentElement;
          $scope.isFullScreen = true;
          try {
            var fn = target.requestFullscreen || target.webkitRequestFullscreen || target.webkitRequestFullScreen || target.mozRequestFullScreen || target.msRequestFullscreen;
            if (fn) {
              var res = fn.call(target);
              if (res && typeof res.catch === 'function') {
                res.catch(function () {});
              }
            }
          } catch (ignored) {}
        }

        function exitFullScreenSafe() {
          $scope.isFullScreen = false;
          try {
            var activeFs = document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement;
            if (!activeFs) return;
            var fn = document.exitFullscreen || document.webkitExitFullscreen || document.mozCancelFullScreen || document.msExitFullscreen;
            if (fn) {
              var res = fn.call(document);
              if (res && typeof res.catch === 'function') {
                res.catch(function () {});
              }
            }
          } catch (ignored) {}
        }

        function onOrientationOrResize() {
          if (!isTouchViewport()) {
            return;
          }
          var landscape = isLandscapeViewport();
          $scope.$evalAsync(function () {
            $scope.isLandscapeCinema = landscape;
          });
          if (landscape) {
            enterFullScreenSafe();
          } else {
            exitFullScreenSafe();
          }
        }

        function onFullscreenChange() {
          var activeFs = !!(document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement);
          $scope.$evalAsync(function () {
            $scope.isFullScreen = activeFs;
          });
        }

        function initOrientationFullscreen() {
          onOrientationOrResize();
          window.addEventListener('orientationchange', onOrientationOrResize);
          window.addEventListener('resize', onOrientationOrResize);
          document.addEventListener('fullscreenchange', onFullscreenChange);
          document.addEventListener('webkitfullscreenchange', onFullscreenChange);
          if (window.screen && window.screen.orientation && window.screen.orientation.addEventListener) {
            window.screen.orientation.addEventListener('change', onOrientationOrResize);
          }
        }

        function toggleFullScreen() {
          var activeFs = !!(document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement);
          if (!activeFs && !$scope.isFullScreen) {
            enterFullScreenSafe();
          } else {
            exitFullScreenSafe();
          }
        }

        function setVolume(value) {
          video.volume = value / 10;
          if ($scope.options.rememberVolumeSetting) {
            localStorageService.set('volumeLevel', $scope.volumeLevel);
          }
        }

        function playerVolumeToggle() {
          if ($scope.volumeLevel == 0) {
            $scope.volumeLevel = 5;
          } else {
            $scope.volumeLevel = 0;
          }
        }

        function initExternalTriggers() {
          $scope.$on('triggerVideoPlay', function (e, data) {
            $scope.play(data);
          });
          $scope.$on('triggerVideoPause', function (e, data) {
            $scope.pause(data);
          });
          $scope.$on('triggerVideoToggle', function (e, data) {
            if ($scope.playing) {
              $scope.pause(data);
            } else {
              $scope.play(data);
            }
          });
          $scope.$on('triggerVideoTimeChange', function (e, data) {
            video.currentTime = data.currentPlayerTime;
            $scope.currentTime = data.currentPlayerTime;
          });
        }

        function onStateChangeSuccess(e, toState) {
          if (toState.name != "player") {
            //If full screen is enabled, it will be canceled.
            if ($scope.isFullScreen = true) {
              $scope.fullScreen();
            }
          }
        }

        function onDirectiveDestroy() {

          //Disable these shortcut keys for other pages. They are re-initialized when the user opens the player again.
          Mousetrap.reset();

          // Cancel transcoding poll interval if active
          if (transcodingPollInterval) {
            $interval.cancel(transcodingPollInterval);
            transcodingPollInterval = null;
          }

          var hostEl = $elem[0];
          if (hostEl) {
            hostEl.removeEventListener('touchstart', onTouchStageInput);
            hostEl.removeEventListener('pointerdown', onTouchStageInput);
          }

          window.removeEventListener('orientationchange', onOrientationOrResize);
          window.removeEventListener('resize', onOrientationOrResize);
          document.removeEventListener('fullscreenchange', onFullscreenChange);
          document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
          if (window.screen && window.screen.orientation && window.screen.orientation.removeEventListener) {
            window.screen.orientation.removeEventListener('change', onOrientationOrResize);
          }

          console.log("destroy");
          if (video) {
            video.pause();
            video.src = '';
          }
          $elem.find('video').children('source').prop('src', '');
          $elem.find('video').remove().length = 0;
        }

        function ontimeupdate(event) {
          if (isTimeScrubbingActive) {
            return;
          }
          if ($scope.loading && !video.paused && video.readyState >= 3) {
            $scope.loading = false;
          }
          $scope.currentTime = video.currentTime;
          determineNextVideoShowing();
          $scope.$apply();

          if (skipIntro) {
            if (currEpisode == null) {
              currEpisode = playerService.getVideoOptions().currentEpisode;
            }
            if (currEpisode.intro_start < this.currentTime && this.currentTime < currEpisode.intro_end) {
              video.currentTime = currEpisode.intro_end;
            }
          }
        }

        function determineNextVideoShowing() {
          var videoOutroStart = $scope.options.outro_start;
          var nextVideoId = _.get($scope.options, 'nextVideo.id');
          if (videoOutroStart) {
            $scope.isNextVideoShowing = (nextVideoId && video.currentTime > videoOutroStart);
          } else {
            var remainingDurationSeconds = video.duration - video.currentTime;
			var endOfVideo = Math.min(Math.max(3, video.duration * 0.042), END_OF_VIDEO);
            $scope.isNextVideoShowing = (nextVideoId && remainingDurationSeconds < endOfVideo);
          }
        }

        function onVideoEnded() {
          if ($scope.options.showNextButton && $scope.options.isAutoplayNextActive) {
            $scope.options.onNext();
          }
        }

        function onerror() {
          if (!video.duration && !$scope.initialPlay) {
            $scope.options.onError();
          }
        }

        function onplaying() {
          $scope.$evalAsync(function () {
            $scope.loading = false;
            $scope.playing = true;
          });
          if ($scope.initialPlay) {
            watchPartyService.notifyBuffering(false);
          }
        }

        function oncanplay() {
          if (!$scope.initialPlay) {
            $scope.canplay = true;
            console.log('%c oncanplay', 'color: deeppink; font-weight: bold; text-shadow: 0 0 5px deeppink;');
            $scope.loading = false;
            $scope.videoDuration = video.duration;
            var desiredStart = parseFloat($scope.options.customStartingTime) || 0;
            if (video.duration && desiredStart >= (video.duration - 2)) {
              desiredStart = 0;
            }
            if (desiredStart > 0 && Math.abs(video.currentTime - desiredStart) > 0.5) {
              video.currentTime = desiredStart;
            }
            if ($scope.loading && !video.paused && video.readyState >= 3) {
            $scope.loading = false;
          }
          $scope.currentTime = video.currentTime;
            $scope.initialPlay = true;
            if ($scope.options.videoTrack && video.textTracks && video.textTracks[0]) {
              video.textTracks[0].mode = "hidden";
            }
            if (!$scope.isMobile) {
              $scope.play();
            } else {
              // Keep mobile initially paused without sending a phantom pause signal to the partner
              $scope.pause({ remote: true });
              $scope.controlsVisible = true;
            }
          } else {
            $scope.$evalAsync(function () { $scope.loading = false; });
          }
        }

        function onwaiting() {
          if (!video.paused) {
            $scope.$evalAsync(function () { $scope.loading = true; });
          }
          if ($scope.initialPlay) {
            watchPartyService.notifyBuffering(true);
          }
        }

        function toggleSelectEpisodes(episodes) {
          $scope.options.selectedEpisodes = episodes;
        }

        function pause(socketData) {
          video.pause();
          $scope.playing = false;
          $scope.loading = false;
          $scope.options.onPause(video, socketData);
        }

        function play(socketData) {
          $scope.playing = true;
          $scope.overlayVisible = false;
          if (!socketData && isTouchViewport() && isLandscapeViewport()) {
            $scope.isLandscapeCinema = true;
            enterFullScreenSafe();
          }
          var playPromise = video.play();
          if (playPromise && typeof playPromise.then === 'function') {
            playPromise.then(function () {
              $scope.options.onPlay(video, socketData);
            }, function () {
              // Browser autoplay policy blocked unmuted start before user gesture: reveal center Play button cleanly
              $scope.$evalAsync(function () {
                $scope.playing = false;
                $scope.loading = false;
                $scope.controlsVisible = true;
              });
            });
          } else {
            $scope.options.onPlay(video, socketData);
          }
        }

        function createNewPlayerSession() {
          $scope.options.onSocketSessionCreate();
        }

        //bei hidden wirklich alle verstecken, und bei showing nur den anzeigen, der auch wirklich angezeigt werden soll, nicht immer index 0
        function toggleTextTrack() {
          $scope.isTextTrackVisible = !$scope.isTextTrackVisible;

          if (dynamicSubTrack && dynamicSubTrack.cues && dynamicSubTrack.cues.length) {
            dynamicSubTrack.mode = $scope.isTextTrackVisible ? 'showing' : 'hidden';
            return;
          }
          if (!video.textTracks || !video.textTracks.length) {
            return;
          }
          if ($scope.isTextTrackVisible) {
            _.forEach(video.textTracks, function (value) {
              if ($scope.selectedLanguage) {
                if (value.language === $scope.selectedLanguage) {
                  value.mode = 'showing';
                }
              } else {
                video.textTracks[0].mode = 'showing';
              }
            });
          } else {
            _.forEach(video.textTracks, function (value) {
              value.mode = 'hidden';
            });
          }
        }

        function selectSubtitle() {
          $scope.multipleSubtitleBrowser = !$scope.multipleSubtitleBrowser;
        }

        function hideSubtitle() {
          _.forEach(video.textTracks, function (value) {
            value.mode = 'hidden';
          });
          if (dynamicSubTrack) {
            dynamicSubTrack.mode = 'hidden';
          }
          $scope.selectedSubtitleId = null;
          $scope.selectedLanguage = null;
        }

        function parseSubTimestamp(token) {
          if (!token) return 0;
          var parts = token.trim().replace(',', '.').split(':');
          if (parts.length === 3) {
            return (parseInt(parts[0], 10) || 0) * 3600 + (parseInt(parts[1], 10) || 0) * 60 + (parseFloat(parts[2]) || 0);
          }
          if (parts.length === 2) {
            return (parseInt(parts[0], 10) || 0) * 60 + (parseFloat(parts[1]) || 0);
          }
          return parseFloat(parts[0]) || 0;
        }

        function parseSubtitleCues(rawText) {
          if (!rawText) return [];
          var clean = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
          var blocks = clean.split(/\n{2,}/);
          var cues = [];
          var timeLineRegex = /^\s*((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{1,3})/;
          for (var i = 0; i < blocks.length; i++) {
            var lines = blocks[i].split('\n').filter(function (l) { return l.trim() !== ''; });
            if (!lines.length) continue;
            var timingIdx = -1;
            for (var j = 0; j < lines.length; j++) {
              if (timeLineRegex.test(lines[j])) {
                timingIdx = j;
                break;
              }
            }
            if (timingIdx === -1) continue;
            var match = lines[timingIdx].match(timeLineRegex);
            var startSec = parseSubTimestamp(match[1]);
            var endSec = parseSubTimestamp(match[2]);
            var cueText = lines.slice(timingIdx + 1).join('\n').trim();
            if (cueText && !isNaN(startSec) && !isNaN(endSec) && endSec > startSec) {
              cues.push({ start: startSec, end: endSec, text: cueText });
            }
          }
          return cues;
        }

        function renderDynamicSubtitleCues(subtitle, delaySeconds) {
          _.forEach(video.textTracks, function (t) {
            t.mode = 'hidden';
          });
          if (!dynamicSubTrack) {
            dynamicSubTrack = video.addTextTrack('subtitles', subtitle.subtitleLabel || subtitle.originalFilename || 'Subtitles', subtitle.subtitleSrcLang || 'en');
          }
          while (dynamicSubTrack.cues && dynamicSubTrack.cues.length) {
            dynamicSubTrack.removeCue(dynamicSubTrack.cues[0]);
          }
          var offset = parseFloat(delaySeconds) || 0;
          var cues = parseSubtitleCues(subtitle.rawText);
          var CueCtor = window.VTTCue || window.TextTrackCue;
          for (var i = 0; i < cues.length; i++) {
            var start = cues[i].start + offset;
            var end = cues[i].end + offset;
            if (end <= 0.05) continue;
            start = Math.max(0, start);
            if (end <= start) end = start + 0.1;
            try {
              dynamicSubTrack.addCue(new CueCtor(start, end, cues[i].text));
            } catch (ignored) {}
          }
          dynamicSubTrack.mode = 'showing';
          $scope.selectedLanguage = subtitle.subtitleSrcLang || 'en';
          $scope.selectedSubtitleId = subtitle.id;
          $scope.isTextTrackVisible = true;
          localStorageService.set('selectedSubtitleLanguage', $scope.selectedLanguage);
        }

        function changeSubtitle(subtitle, delaySeconds) {
          $scope.options.selectedSubtitle = subtitle || null;
          if (!subtitle) {
            hideSubtitle();
            return;
          }
          var delay = (typeof delaySeconds === 'number') ? delaySeconds : (parseFloat($scope.options.subtitleDelay) || 0);

          if (subtitle.rawText) {
            renderDynamicSubtitleCues(subtitle, delay);
            return;
          }

          if (subtitle.src) {
            $http.get(subtitle.src, { transformResponse: function (data) { return data; } }).then(function (resp) {
              if (resp && typeof resp.data === 'string' && resp.data.indexOf('-->') !== -1) {
                subtitle.rawText = resp.data;
                renderDynamicSubtitleCues(subtitle, delay);
              } else {
                _.forEach(video.textTracks, function (value) {
                  value.mode = (value.id === 'subtitle-' + subtitle.id) ? 'showing' : 'hidden';
                });
              }
            }, function () {
              _.forEach(video.textTracks, function (value) {
                value.mode = (value.id === 'subtitle-' + subtitle.id) ? 'showing' : 'hidden';
              });
            });
          }
        }

        function changeVideoFile(videoFile, videoTime) {
          if(!videoFile){
            return;
          }
          if(videoTime){
            $scope.options.customStartingTime = videoTime;
          }
          $scope.initialPlay = false;
          $scope.options.selectedVideoFile = videoFile;
          $scope.options.videoSrc = $sce.trustAsResourceUrl(videoFile.src || videoFile.externalLink);
          $scope.options.originalFilename = videoFile.originalFilename;
          $scope.options.videoType = videoFile.contentType;
          localStorageService.set('selectedVideoFile', videoFile.label);
        }

        //Changes the video player's volume. Takes the changing amount as a parameter.
        function changeVolume(amount) {
          $scope.volumeChanged = true;
          $timeout.cancel(volumeChangeTimeout);
          //console.log('%c event', 'color: deeppink; font-weight: bold; text-shadow: 0 0 5px deeppink;', event);
          $scope.volumeLevel += amount;
          //console.log('%c event', 'color: deeppink; font-weight: bold; text-shadow: 0 0 5px deeppink;', event.deltaY, $scope.volumeLevel);
          $scope.volumeLevel = $scope.volumeLevel.clamp(0, 10);
          $scope.$apply();

          volumeChangeTimeout = $timeout(function () {
            $scope.volumeChanged = false;
          }, 1500);
        }

        function initIsMobile() {
          $scope.isMobile = false; //initiate as false
          // device detection
          if (/(android|bb\d+|meego).+mobile|avantgo|bada\/|blackberry|blazer|compal|elaine|fennec|hiptop|iemobile|ip(hone|od)|ipad|iris|kindle|Android|Silk|lge |maemo|midp|mmp|netfront|opera m(ob|in)i|palm( os)?|phone|p(ixi|re)\/|plucker|pocket|psp|series(4|6)0|symbian|treo|up\.(browser|link)|vodafone|wap|windows (ce|phone)|xda|xiino/i.test(navigator.userAgent)
            || /1207|6310|6590|3gso|4thp|50[1-6]i|770s|802s|a wa|abac|ac(er|oo|s\-)|ai(ko|rn)|al(av|ca|co)|amoi|an(ex|ny|yw)|aptu|ar(ch|go)|as(te|us)|attw|au(di|\-m|r |s )|avan|be(ck|ll|nq)|bi(lb|rd)|bl(ac|az)|br(e|v)w|bumb|bw\-(n|u)|c55\/|capi|ccwa|cdm\-|cell|chtm|cldc|cmd\-|co(mp|nd)|craw|da(it|ll|ng)|dbte|dc\-s|devi|dica|dmob|do(c|p)o|ds(12|\-d)|el(49|ai)|em(l2|ul)|er(ic|k0)|esl8|ez([4-7]0|os|wa|ze)|fetc|fly(\-|_)|g1 u|g560|gene|gf\-5|g\-mo|go(\.w|od)|gr(ad|un)|haie|hcit|hd\-(m|p|t)|hei\-|hi(pt|ta)|hp( i|ip)|hs\-c|ht(c(\-| |_|a|g|p|s|t)|tp)|hu(aw|tc)|i\-(20|go|ma)|i230|iac( |\-|\/)|ibro|idea|ig01|ikom|im1k|inno|ipaq|iris|ja(t|v)a|jbro|jemu|jigs|kddi|keji|kgt( |\/)|klon|kpt |kwc\-|kyo(c|k)|le(no|xi)|lg( g|\/(k|l|u)|50|54|\-[a-w])|libw|lynx|m1\-w|m3ga|m50\/|ma(te|ui|xo)|mc(01|21|ca)|m\-cr|me(rc|ri)|mi(o8|oa|ts)|mmef|mo(01|02|bi|de|do|t(\-| |o|v)|zz)|mt(50|p1|v )|mwbp|mywa|n10[0-2]|n20[2-3]|n30(0|2)|n50(0|2|5)|n7(0(0|1)|10)|ne((c|m)\-|on|tf|wf|wg|wt)|nok(6|i)|nzph|o2im|op(ti|wv)|oran|owg1|p800|pan(a|d|t)|pdxg|pg(13|\-([1-8]|c))|phil|pire|pl(ay|uc)|pn\-2|po(ck|rt|se)|prox|psio|pt\-g|qa\-a|qc(07|12|21|32|60|\-[2-7]|i\-)|qtek|r380|r600|raks|rim9|ro(ve|zo)|s55\/|sa(ge|ma|mm|ms|ny|va)|sc(01|h\-|oo|p\-)|sdk\/|se(c(\-|0|1)|47|mc|nd|ri)|sgh\-|shar|sie(\-|m)|sk\-0|sl(45|id)|sm(al|ar|b3|it|t5)|so(ft|ny)|sp(01|h\-|v\-|v )|sy(01|mb)|t2(18|50)|t6(00|10|18)|ta(gt|lk)|tcl\-|tdg\-|tel(i|m)|tim\-|t\-mo|to(pl|sh)|ts(70|m\-|m3|m5)|tx\-9|up(\.b|g1|si)|utst|v400|v750|veri|vi(rg|te)|vk(40|5[0-3]|\-v)|vm40|voda|vulc|vx(52|53|60|61|70|80|81|83|85|98)|w3c(\-| )|webc|whit|wi(g |nc|nw)|wmlb|wonu|x700|yas\-|your|zeto|zte\-/i.test(navigator.userAgent.substr(0, 4))) {
            $scope.isMobile = true;
          }
          if (!$scope.isMobile && window.matchMedia && window.matchMedia('(pointer: coarse)').matches && Math.min(window.innerWidth || 9999, window.innerHeight || 9999) <= 900) {
            $scope.isMobile = true;
          }
          $scope.isTouchDevice = $scope.isMobile || ('ontouchstart' in window && (navigator.maxTouchPoints || 0) > 0);
        }

        //Shows the video's current time and duration on the upper right corner of the screen for a limited time.
        function skipActivated() {

          $scope.currentTimeChanged = true;
          $scope.options.onTimeChange(video.currentTime, $scope.videoDuration);
          $timeout.cancel(currentTimeChangeTimeout);

          currentTimeChangeTimeout = $timeout(function () {
            $scope.currentTimeChanged = false;
          }, 10000);
        }


        function initMouseWheel() {
          var isMouseWheelVolumeCtrlActive = true;
          jQuery($elem).mousewheel(function (event) {
            if (!isMouseWheelVolumeCtrlActive) {
              return;
            }
            if (event.deltaY > 0) {
              changeVolume(1);
            } else if (event.deltaY < 0) {
              changeVolume(-1);
            }
            $scope.showControls();
          });
          var episodeSelector = document.querySelector('#player-menu-episode-selector');
          if (episodeSelector) {
            episodeSelector.addEventListener('mouseenter', function (event) {
              isMouseWheelVolumeCtrlActive = false;
            });
            episodeSelector.addEventListener('mouseleave', function (event) {
              isMouseWheelVolumeCtrlActive = true;
            });
          }
        }

        function openPlaybackOptions() {
          var wasPlaying = $scope.playing;
          if (wasPlaying) {
            $scope.pause();
          }
          modalService.openPlaybackOptions($scope.options).then(function (response) {
            if (wasPlaying) {
              $scope.play();
            }
            if(!response){
              return;
            }

            $scope.options.hasCustomSubtitleSize = response.hasCustomSubtitleSize;
            $scope.options.customSubtitleSize = response.customSubtitleSize;
            $scope.options.subtitleSize = response.subtitleSize;
            $scope.options.subtitles = response.subtitles || $scope.options.subtitles;
            $scope.options.subtitleDelay = parseFloat(response.subtitleDelay) || 0;

            localStorageService.set('subtitleSize', response.subtitleSize);
            localStorageService.set('hasCustomSubtitleSize', response.hasCustomSubtitleSize);
            localStorageService.set('customSubtitleSize', response.customSubtitleSize);
            if ($scope.options.videoId) {
              localStorageService.set('subtitleDelay_' + $scope.options.videoId, $scope.options.subtitleDelay);
            }

            if(!_.isEqualBy(response.selectedVideoFile, $scope.options.selectedVideoFile, 'id')){
              changeVideoFile(response.selectedVideoFile, video.currentTime);
            }
            changeSubtitle(response.selectedSubtitle, $scope.options.subtitleDelay);
          });
        }

        function initMousetrap() {
          //Shortcuts:
          Mousetrap.bind('left', function (event) {
            event.preventDefault();
            skipActivated();
            $scope.$apply();
            video.currentTime -= skippingDuration;
          }, 'keyup');

          Mousetrap.bind('right', function (event) {
            event.preventDefault();
            skipActivated();
            $scope.$apply();
            video.currentTime += skippingDuration;
          }, 'keyup');

          Mousetrap.bind('ctrl+right', function (event) {
            event.preventDefault();
            skipActivated();
            $scope.$apply();
            video.currentTime += longSkippingDuration;
          }, 'keyup');

          Mousetrap.bind('ctrl+left', function (event) {
            event.preventDefault();
            skipActivated();
            $scope.$apply();
            video.currentTime -= longSkippingDuration;
          }, 'keyup');

          Mousetrap.bind('alt+enter', function (event) {
            event.preventDefault();
            $scope.fullScreen();
          });

          Mousetrap.bind(['backspace', 'del'], function (event) {
            event.preventDefault();
            $scope.closeVideo();
          });

          Mousetrap.bind('s', function (event) {
            event.preventDefault();
            $scope.toggleTextTrack();
          });

          Mousetrap.bind('up', function (event) {
            event.preventDefault();
            changeVolume(1);
          });

          Mousetrap.bind('down', function (event) {
            event.preventDefault();
            changeVolume(-1);
          });

          Mousetrap.bind('m', function (event) {
            event.preventDefault();
            $scope.playerVolumeToggle();
            $scope.showControls();
          });

          Mousetrap.bind('e', function (event) {
            event.preventDefault();
            $scope.toggleSelectEpisodes();
            $scope.showControls();
          });

          Mousetrap.bind('space', function () {
            if ($scope.playing) {
              $scope.pause();
            } else {
              $scope.play();
            }
            $scope.$apply();
          });
        }

        function skip(direction, seconds) {
          skipActivated();

          if(direction === 'rewind'){
            video.currentTime -= seconds;
          }
          if(direction === 'fastForward'){
            video.currentTime += seconds;
          }
        }


      }
    }
  }]);
