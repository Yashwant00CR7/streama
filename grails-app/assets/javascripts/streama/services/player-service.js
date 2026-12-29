'use strict';

angular.module('streama').factory('playerService',
  function ($stateParams, $sce, $state, $rootScope, socketService, apiService, $interval, $filter, contextPath, $uibModal, watchPartyService) {

    var videoData = null;
    var videoOptions;
    var defaultVideoOptions = {
      customStartingTime: 0,
      videoId: null,
      rememberVolumeSetting: true,
      videoMetaTitle: '',
      videoMetaSubtitle: '',
      videoMetaDescription: '',
      videoSrc: '',
      videoType: '',
      videoTrack: '',
      subtitleSize: 'md',
      subtitleDelay: 0,
      videoOverlayEnabled: true,
      showEpisodeBrowser: false,
      showNextButton: false,
      showSocketSession: true,
      showDownloadButton: false,
      isAutoplayNextActive: false,
      episodeList: [],
      selectedEpisodes: [],
      currentEpisode: {},
      nextVideo: {},
      outro_start: null,
      subtitles: [],
      videoFiles: [],
      onSocketSessionCreate: angular.noop,
      onTimeChange: angular.noop,
      onError: angular.noop,
      onPlay: angular.noop,
      onPause: angular.noop,
      onClose: angular.noop,
      onNext: angular.noop,
      onVideoClick: angular.noop,
      onEditVideo: angular.noop
    };

    return {
      getVideoOptions: function()
      {
        return videoOptions;
      },
      setVideoOptions: function (video, settings) {
        videoOptions = angular.copy(defaultVideoOptions);
        videoData = video;
        videoOptions.videoId = video.id;
        videoOptions.videoSrc = $sce.trustAsResourceUrl(video.defaultVideoFile.src || video.defaultVideoFile.externalLink);
        videoOptions.originalFilename = video.defaultVideoFile.originalFilename;
        videoOptions.videoType = video.defaultVideoFile.contentType;
        videoOptions.selectedVideoFile = video.defaultVideoFile;
        videoOptions.showDownloadButton = $rootScope.isDownloadButtonVisible;

        if(video.videoFiles && video.videoFiles.length){
          videoOptions.videoFiles = video.videoFiles;
        }

        if(video.subtitles && video.subtitles.length){
          videoOptions.subtitles = video.subtitles;
        }

        videoOptions.isExternalLink = video.files[0].externalLink;
        videoOptions.videoMetaTitle = (video.show ? video.show.name : video.title);
        videoOptions.videoMetaSubtitle = (video.show ? video.episodeString + ' - ' + video.name : (video.release_date ? video.release_date.substring(0, 4) : ''));
        videoOptions.videoMetaDescription = video.overview;

        videoOptions.nextVideo = videoData.nextEpisode || videoData.nextVideo;
        videoOptions.isAutoplayNextActive = !!videoData.nextEpisode;
        videoOptions.outro_start = videoData.outro_start;

        if(videoOptions.nextVideo){
          videoOptions.showNextButton = true;
        }

        if(videoData.show){
          videoOptions.showEpisodeBrowser = true;

          apiService.tvShow.episodesForTvShow(videoData.show.id).then(function (response) {
            var episodes = response.data;
            videoOptions.episodeList = _.groupBy(episodes, 'season_number');
            videoOptions.selectedEpisodes = videoOptions.episodeList[videoData.season_number];
            videoOptions.currentEpisode = {
              episode: videoData.episode_number,
              season: videoData.season_number,
              intro_start: videoData.intro_start,
              intro_end: videoData.intro_end
            };
          });
        }

        if($stateParams.currentTime){
          videoOptions.customStartingTime = $stateParams.currentTime;
        }
        else if(video.viewedStatus){
          videoOptions.customStartingTime = video.viewedStatus.currentPlayTime;
        }else{
          videoOptions.customStartingTime = 0;
        }

        videoOptions.onPlay = this.onVideoPlay.bind(videoOptions);
        videoOptions.onPause = this.onVideoPause.bind(videoOptions);
        videoOptions.onError = this.onVideoError.bind(videoOptions);
        videoOptions.onTimeChange = this.onVideoTimeChange.bind(videoOptions);
        videoOptions.onClose = this.onVideoClose.bind(videoOptions);
        videoOptions.onNext = this.onNext.bind(videoOptions);
        videoOptions.onVideoClick = this.onVideoClick.bind(videoOptions);
        videoOptions.onSocketSessionCreate = this.onSocketSessionCreate.bind(videoOptions);
        videoOptions.onEditVideo = this.onEditVideo.bind(videoData, videoOptions);

        return videoOptions;
      },

      viewingStatusSaveInterval: null,

      onVideoPlay: function (videoElement, socketData) {
        var that = this;
        console.log('%c onVideoPlay', 'color: deeppink; font-weight: bold; text-shadow: 0 0 5px deeppink;');

        that.viewingStatusSaveInterval = $interval(function() {
          if (!$rootScope.currentUser) {
            return;
          }
          var params = {videoId: videoData.id, currentTime: videoElement.currentTime, runtime: videoElement.duration};

          if(params.runtime && params.videoId){
            apiService.viewingStatus.save(params);
          }
        }, 5000);


        if($stateParams.sessionId && !socketData){
          watchPartyService.sendPlay(videoElement.currentTime);
        }
      },

      onVideoPause: function (videoElement, socketData) {
        console.log('%c onVideoPause', 'color: deeppink; font-weight: bold; text-shadow: 0 0 5px deeppink;', socketData);
        var that = this;
        $interval.cancel(that.viewingStatusSaveInterval);

        if($stateParams.sessionId && socketData){
          if(Math.abs(videoElement.currentTime - socketData.currentPlayerTime) > 1.5){
            videoElement.currentTime = socketData.currentPlayerTime;
          }
        }


        if($stateParams.sessionId && !socketData){
          watchPartyService.sendPause(videoElement.currentTime);
        }
      },

      onVideoClose: function () {
        console.log('%c onVideoClose', 'color: deeppink; font-weight: bold; text-shadow: 0 0 5px deeppink;');
        if ($rootScope.currentUser) {
          $state.go('dash', {});
        } else {
          window.location.href = '/login/auth';
        }
      },


      onVideoError: function (errorCode) {
        if ($state.current.name !== 'player') {
          return;
        }
        console.log('onVideoError');
        errorCode = errorCode || 'CODEC_PROBLEM';
        var modalInstance = $uibModal.open({
        templateUrl: '/streama/modal--error-report.htm',
        controller: 'modalErrorReportCtrl',
        controllerAs: 'vm',
        size: 'lg',
        backdrop: 'static',
        resolve: {
          errorCode: function () {
            return errorCode;
          },
          videoData: function () {
            return videoData;
          }
        }

      });

      modalInstance.result.then(function (data) {
        // (callback || angular.noop)(data);
      });
    },

      // onVideoError: function (errorCode) {
      //   var that = this;
		//   		errorCode = errorCode || 'CODEC_PROBLEM';
      //   console.log('%c onVideoError', 'color: deeppink; font-weight: bold; text-shadow: 0 0 5px deeppink;');
      //
      //
      //   if($state.current.name == 'player'){
      //     alertify.alert($filter('translate')('MESSAGES.' + errorCode), function () {
      //       if($rootScope.currentUser.authorities.length){
      //         if(videoData.show){
      //           $state.go('admin.show', {showId: videoData.show.id});
      //         }else{
      //           $state.go('admin.movie', {movieId: videoData.id});
      //         }
      //       }else{
      //         $state.go('dash', {});
      //       }
      //
      //     });
      //   }
      // },

      onVideoTimeChange: function (slider, duration) {
        if ($rootScope.currentUser && slider && typeof slider.value === 'number') {
          var params = {videoId: videoData.id, currentTime: slider.value, runtime: duration};
          apiService.viewingStatus.save(params);
        }

        var seekTime = (slider && typeof slider.value === 'number') ? slider.value : slider;
        if($stateParams.sessionId && typeof seekTime === 'number'){
          watchPartyService.sendSeek(seekTime);
        }
      },

      onSocketSessionCreate: function () {
        var videoId = (videoData && videoData.id) || $stateParams.videoId;
        apiService.websocket.createSession(videoId).then(function (resp) {
          var sessionId = resp && resp.data && resp.data.sessionId;
          if (!sessionId) {
            return;
          }
          $stateParams.sessionId = sessionId;
          $state.go($state.current, $stateParams, {reload: true});
        });
      },

      onEditVideo: function () {
        if(videoData.show){
          $state.go('admin.show', {showId: videoData.show.id, episodeId: videoData.id, season: videoData.season_number});
        }else{
          $state.go('admin.movie', {movieId: videoData.id});
        }
      },

      handleMissingFileError: function (video) {
        var hasError = false;

        if(!video.files || !video.files.length){
          hasError = true;
          alertify.alert($filter('translate')('MESSAGES.FILE_MISSING'), function () {
            if($rootScope.currentUser && $rootScope.currentUser.authorities && $rootScope.currentUser.authorities.length){
              if(video.show){
                $state.go('admin.show', {showId: video.show.id});
              }else{
                $state.go('admin.movie', {movieId: video.id});
              }
            }else if ($rootScope.currentUser){
              $state.go('dash', {});
            }
          });
        }

        return hasError;
      },

      handleWrongBasepathError: function (video) {
        var hasError = false;
        var videoSource = video.files[0].src;
        var externalLink = video.files[0].externalLink;
        var basePath = location.origin + contextPath;

        if(videoSource && videoSource.indexOf(basePath) == -1 && !externalLink){
          hasError = true;
          alertify.alert($filter('translate')('MESSAGES.WRONG_BASEPATH', {basePath: basePath}), function () {
            if($rootScope.currentUser && _.find($rootScope.currentUser.authorities, {authority: "ROLE_ADMIN"})){
              $state.go('settings.settings');
            }else if ($rootScope.currentUser){
              $state.go('dash', {});
            }

          });
        }
        return hasError;
      },

      registerSocketListener: function () {
        if($stateParams.sessionId){
          watchPartyService.init($stateParams.sessionId, function (localStream, remoteStream) {
            $rootScope.$broadcast('watchPartyStreams', { localStream: localStream, remoteStream: remoteStream });
          });
          socketService.registerPlayerSessonListener($stateParams.sessionId, function () {
            watchPartyService.onSocketConnected();
          });
        }
      },

      destroyPlayer: function () {
        console.log('%c $stateChangeSuccess', 'color: deeppink; font-weight: bold; text-shadow: 0 0 5px deeppink;');
        var that = this;
        $interval.cancel(that.viewingStatusSaveInterval);
        watchPartyService.destroy();
        socketService.unsubscribe();
      },

      handleSocketEvent: function (data) {
        if(data.browserSocketUUID != socketService.browserSocketUUID){
          console.log('%c handleSocketEvent', 'color: deeppink; font-weight: bold; text-shadow: 0 0 5px deeppink;');
          switch (data.playerAction){
            case 'play':
              $rootScope.$broadcast('triggerVideoPlay', data);
              break;
            case 'pause':
              $rootScope.$broadcast('triggerVideoPause', data);
              break;
            case 'timeChange':
              $rootScope.$broadcast('triggerVideoTimeChange', data);
              break;
          }
        }
      },


      onNext: function () {
        if(typeof videoData.nextEpisode !== 'undefined'){
          $state.go('player', {videoId: videoData.nextEpisode.id});
        }else if(typeof  videoData.nextVideo !== 'undefined'){
          $state.go('player', {videoId: videoData.nextVideo.id});
        }
      },


      onVideoClick: function () {
        if($rootScope.currentUser && $rootScope.currentUser.pauseVideoOnClick){
          $rootScope.$broadcast('triggerVideoToggle');
        }
      }
    };
});
