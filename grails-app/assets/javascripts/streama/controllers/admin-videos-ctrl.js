angular.module('streama').controller('adminVideosCtrl', [
  '$scope', 'apiService', 'modalService', '$state', 'uploadService', '$rootScope', 'localStorageService',
  function ($scope, apiService, modalService, $state, uploadService, $rootScope, localStorageService) {

    $scope.loading = true;
    $scope.uploadStatus = {};
    $scope.directTitle = '';
    $scope.localBrowserOpen = false;
    $scope.localFiles = [];
    $scope.localFilesLoading = false;
    $scope.addingLocalPath = null;
    $scope.refreshingThumbId = null;
    var localPathLast = localStorageService.get('localFileLastPath') || '';
    $scope.localDir = localPathLast ? localPathLast.split('/').filter(Boolean) : [];

    var seekSteps = [0.26, 0.48, 0.7, 0.14];
    var seekCounters = {};

    loadVideos();

    function loadVideos() {
      apiService.genericVideo.list().then(function (response) {
        $scope.videos = (response.data || []).sort(function (a, b) {
          return (b.id || 0) - (a.id || 0);
        });
        $scope.loading = false;
      });
    }

    $scope.uploadDirect = function (files) {
      if (!files || !files.length) {
        return;
      }
      var endpoint = 'video/uploadDirect.json';
      if ($scope.directTitle && $scope.directTitle.trim()) {
        endpoint += '?title=' + encodeURIComponent($scope.directTitle.trim());
      }
      $scope.uploadStatus.busy = true;
      $scope.uploadStatus.percentage = 1;
      uploadService.doUpload($scope.uploadStatus, endpoint, function (videoData) {
        $scope.uploadStatus.busy = false;
        $scope.uploadStatus.percentage = null;
        $scope.directTitle = '';
        if (videoData && !videoData.error) {
          $scope.videos = $scope.videos || [];
          $scope.videos.unshift(videoData);
          alertify.success('Movie uploaded & thumbnail extracted!');
        }
      }, function () {
        $scope.uploadStatus.busy = false;
        $scope.uploadStatus.percentage = null;
      }, files);
    };

    $scope.toggleLocalBrowser = function () {
      $scope.localBrowserOpen = !$scope.localBrowserOpen;
      if ($scope.localBrowserOpen) {
        $scope.loadLocalFiles($scope.localDir.join('/'));
      }
    };

    $scope.loadLocalFiles = function (path) {
      $scope.localFilesLoading = true;
      apiService.file.localFiles(path || '').then(function (response) {
        localStorageService.set('localFileLastPath', path || '');
        $scope.localFiles = response.data || [];
        $scope.localFilesLoading = false;
      }, function (err) {
        $scope.localFilesLoading = false;
        var msg = (err && err.data && err.data.message) || 'Could not browse Local Video Files folder.';
        alertify.error(msg);
      });
    };

    $scope.openLocalDirectory = function (dir) {
      $scope.localDir.push(dir.name);
      $scope.loadLocalFiles($scope.localDir.join('/'));
    };

    $scope.backLocalDirectory = function () {
      $scope.localDir.pop();
      $scope.loadLocalFiles($scope.localDir.join('/'));
    };

    $scope.isVideoFilename = function (name) {
      return /\.(mp4|mkv|webm|ogg|m4v)$/i.test(name || '');
    };

    $scope.addLocalDirect = function (fileItem) {
      if (!fileItem || fileItem.directory || $scope.addingLocalPath) {
        return;
      }
      $scope.addingLocalPath = fileItem.path;
      apiService.video.addLocalDirect({
        localFile: fileItem.path,
        title: ($scope.directTitle && $scope.directTitle.trim()) ? $scope.directTitle.trim() : null
      }).then(function (response) {
        $scope.addingLocalPath = null;
        $scope.directTitle = '';
        if (response.data) {
          $scope.videos = $scope.videos || [];
          $scope.videos.unshift(response.data);
          alertify.success('Added "' + response.data.title + '" with video thumbnail!');
        }
      }, function (err) {
        $scope.addingLocalPath = null;
        alertify.error((err && err.data && err.data.message) || 'Failed to add local video.');
      });
    };

    $scope.refreshThumbnail = function (video, $event) {
      if ($event) {
        $event.stopPropagation();
        $event.preventDefault();
      }
      if (!video || !video.id || $scope.refreshingThumbId === video.id) {
        return;
      }
      var idx = seekCounters[video.id] || 0;
      seekCounters[video.id] = idx + 1;
      var frac = seekSteps[idx % seekSteps.length];
      $scope.refreshingThumbId = video.id;

      apiService.video.generateThumbnail(video.id, frac).then(function (response) {
        $scope.refreshingThumbId = null;
        if (response.data && response.data.poster_image_src) {
          video.poster_image_src = response.data.poster_image_src + '?t=' + Date.now();
          alertify.success('New video frame thumbnail captured!');
        }
      }, function () {
        $scope.refreshingThumbId = null;
        alertify.error('Could not capture frame from video.');
      });
    };

    $scope.openGenericVideoModal = function () {
      modalService.genericVideoModal(null, function (data) {
        $state.go('admin.video', {videoId: data.id});
      });
    };
  }
]);
