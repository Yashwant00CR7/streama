'use strict';

angular.module('streama').controller('playerCtrl', [
	'$scope', 'apiService', '$stateParams', 'playerService', '$rootScope', '$state',
	function ($scope, apiService, $stateParams, playerService, $rootScope, $state) {

		$scope.sessionExpired = false;
		$scope.sessionExpiredTitle = 'Watch Party Link Expired';
		$scope.sessionExpiredMessage = '';

		var isDestroyed = false;
		var socketRegistered = false;

		$scope.goToLibrary = function () {
			if ($rootScope.currentUser) {
				$state.go('admin.videos');
			} else {
				window.location.assign('/login/login');
			}
		};

		function initPlayer() {
			apiService.video.get($stateParams.videoId).then(function (response) {
				if (isDestroyed) {
					return;
				}
				$scope.video = response.data;

				var missingFileError = playerService.handleMissingFileError($scope.video);

				if(!missingFileError){
					$scope.videoOptions = playerService.setVideoOptions($scope.video, $rootScope.settings);
				}

				if (!socketRegistered) {
					socketRegistered = true;
					playerService.registerSocketListener();
				}
			}, function (err) {
				if (isDestroyed) {
					return;
				}
				if (err && (err.status === 401 || err.status === 403)) {
					$scope.sessionExpired = true;
					$scope.sessionExpiredTitle = 'Private Invite Only';
					$scope.sessionExpiredMessage = 'Only the host or the invited viewer with a valid link can watch here.';
				}
			});
		}

		var hasHostUser = !!($rootScope.currentUser && $rootScope.currentUser.username);
		if ($stateParams.sessionId) {
			apiService.websocket.validateSession($stateParams.sessionId, $stateParams.videoId).then(function () {
				if (isDestroyed) {
					return;
				}
				initPlayer();
			}, function (err) {
				if (isDestroyed) {
					return;
				}
				$scope.sessionExpired = true;
				var isClaimed = err && (err.status === 403 || (err.data && err.data.claimed));
				$scope.sessionExpiredTitle = isClaimed ? 'Private Invite Already Claimed' : 'Watch Party Link Expired';
				$scope.sessionExpiredMessage = (err && err.data && err.data.message) ||
					'This Watch Party link has expired or was automatically deleted because it was unused.';
			});
		} else if (!hasHostUser) {
			$scope.sessionExpired = true;
			$scope.sessionExpiredTitle = 'Private Invite Only';
			$scope.sessionExpiredMessage = 'Only the host or someone with an active invite link from the host can watch here.';
		} else {
			initPlayer();
		}

		$scope.$on('watchPartyExpired', function () {
			playerService.destroyPlayer();
			$scope.videoOptions = null;
			$scope.sessionExpired = true;
			$scope.sessionExpiredMessage = 'This Watch Party session expired after inactivity and was automatically removed.';
		});

		var offStateChange = $rootScope.$on('$stateChangeStart', function(e, toState){
			if(toState.name != 'player'){
				playerService.destroyPlayer();
			}
		});

		$scope.$on('$destroy', function () {
			isDestroyed = true;
			if (offStateChange) {
				offStateChange();
				offStateChange = null;
			}
			playerService.destroyPlayer();
		});

		$scope.$on('playerSession', function (e, data) {
			playerService.handleSocketEvent(data);
		});
	}]);
