//= wrapped

angular.module('streama')
  .controller('playbackOptionsModalCtrl', playbackOptionsModalCtrl);

function playbackOptionsModalCtrl($uibModalInstance, dialogOptions, apiService, uploadService, $rootScope, $scope) {
  var vm = this;
  vm.playerOptions = _.clone(dialogOptions.playerOptions);
  vm.playerOptions.subtitles = angular.copy(vm.playerOptions.subtitles || []);
  if (typeof vm.playerOptions.subtitleDelay !== 'number' || isNaN(vm.playerOptions.subtitleDelay)) {
    vm.playerOptions.subtitleDelay = 0;
  }

  vm.subtitleUploadStatus = {};
  vm.isUploadingSubtitle = false;
  vm.selectVideoFile = selectVideoFile;
  vm.changeSubtitleSize = changeSubtitleSize;
  vm.isVideoFileSelected = isVideoFileSelected;
  vm.selectSubtitle = selectSubtitle;
  vm.isSubtitleSelected = isSubtitleSelected;
  vm.nudgeSubtitleDelay = nudgeSubtitleDelay;
  vm.resetSubtitleDelay = resetSubtitleDelay;
  vm.uploadSubtitleFiles = uploadSubtitleFiles;
  vm.submit = submit;
  vm.close = function () {
    $uibModalInstance.dismiss('cancel');
  };

  function selectSubtitle(track) {
    vm.playerOptions.selectedSubtitle = track || null;
  }

  function isSubtitleSelected(track) {
    var currentId = _.get(vm.playerOptions, 'selectedSubtitle.id');
    var trackId = _.get(track, 'id');
    if (!track) {
      return !currentId;
    }
    return currentId === trackId;
  }

  function selectVideoFile(track) {
    vm.playerOptions.selectedVideoFile = track;
  }

  function isVideoFileSelected(track) {
    return (_.get(vm.playerOptions, 'selectedVideoFile.id') === _.get(track, 'id'));
  }

  function changeSubtitleSize(size) {
    vm.playerOptions.subtitleSize = size;
  }

  function nudgeSubtitleDelay(delta) {
    var base = parseFloat(vm.playerOptions.subtitleDelay) || 0;
    vm.playerOptions.subtitleDelay = Math.round((base + delta) * 10) / 10;
  }

  function resetSubtitleDelay() {
    vm.playerOptions.subtitleDelay = 0;
  }

  function uploadSubtitleFiles(files) {
    if (!files || !files.length) {
      return;
    }
    var file = files[0];
    if (!/\.(srt|vtt)$/i.test(file.name || '')) {
      alertify.error('Please pick a .srt or .vtt subtitle file.');
      return;
    }

    var reader = new FileReader();
    reader.onload = function (evt) {
      var rawText = evt.target && evt.target.result ? evt.target.result : '';
      var localTrack = {
        id: 'local-sub-' + Date.now(),
        originalFilename: file.name,
        subtitleLabel: file.name.replace(/\.(srt|vtt)$/i, ''),
        subtitleSrcLang: 'en',
        rawText: rawText,
        isLocalTrack: true
      };

      // If logged-in Host/Content Manager, also persist the subtitle on the movie for partner!
      if ($rootScope.currentUser && $rootScope.currentUser.isContentManager && vm.playerOptions.videoId) {
        vm.isUploadingSubtitle = true;
        uploadService.doUpload(vm.subtitleUploadStatus, 'video/uploadFile.json?id=' + vm.playerOptions.videoId, function (savedFile) {
          $scope.$evalAsync(function () {
            vm.isUploadingSubtitle = false;
            vm.subtitleUploadStatus.percentage = null;
            if (savedFile && !savedFile.error) {
              savedFile.rawText = rawText;
              savedFile.subtitleLabel = savedFile.subtitleLabel || savedFile.originalFilename;
              vm.playerOptions.subtitles.push(savedFile);
              vm.playerOptions.selectedSubtitle = savedFile;
              alertify.success('Subtitle uploaded & selected!');
            } else {
              vm.playerOptions.subtitles.push(localTrack);
              vm.playerOptions.selectedSubtitle = localTrack;
            }
          });
        }, function () {
          $scope.$evalAsync(function () {
            vm.isUploadingSubtitle = false;
            vm.subtitleUploadStatus.percentage = null;
            vm.playerOptions.subtitles.push(localTrack);
            vm.playerOptions.selectedSubtitle = localTrack;
          });
        }, [file]);
      } else {
        $scope.$evalAsync(function () {
          vm.playerOptions.subtitles.push(localTrack);
          vm.playerOptions.selectedSubtitle = localTrack;
          alertify.success('Subtitle loaded!');
        });
      }
    };
    reader.readAsText(file, 'UTF-8');
  }

  function submit() {
    var parsedDelay = parseFloat(vm.playerOptions.subtitleDelay);
    vm.playerOptions.subtitleDelay = isNaN(parsedDelay) ? 0 : Math.round(parsedDelay * 100) / 100;
    $uibModalInstance.close(vm.playerOptions);
  }
}
