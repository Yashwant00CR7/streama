angular.module('streama')
  .run(function ($window, $rootScope, $state, localStorageService, apiService, modalService,
                 userService, profileService, $translate) {

	$rootScope.baseData = {};
	$rootScope.isCurrentState = isCurrentState;
	$rootScope.searchMedia = searchMedia;
	$rootScope.getSetting = getSetting;
	$rootScope.selectFromSearch = selectFromSearch;
	$rootScope.toggleGenreMenu = toggleGenreMenu;
	$rootScope.changeGenre = changeGenre;
	$rootScope.changeDashType = changeDashType;
	$rootScope.isDashType = isDashType;
	$rootScope.loginUser = loginUser;
	$rootScope.startWatchParty = startWatchParty;
	$rootScope.buildWatchUrl = buildWatchUrl;
	$rootScope.copyWatchLink = copyWatchLink;


	$rootScope.$on('streama.profiles.onChange', loadAndInitProfiles);
	$rootScope.$on('$stateChangeSuccess', onStateChangeSuccess);

	init();

	function init() {
		apiService.currentUser().then(onCurrentUserLoaded, function () {
			$rootScope.currentUser = null;
			apiService.settings.list().then(function (response) {
				$rootScope.settings = response.data;
			});
		});
	}

	function onCurrentUserLoaded(response) {
		var data = response && response.data ? response.data : null;
		userService.setCurrentUser(data);
		if (data && data.username) {
			loadAndInitProfiles();
		}

		apiService.settings.list().then(function (response) {
			$rootScope.settings = response.data;
			var dlSetting = getSetting('player_showDownloadButton');
			var dlAllSetting = getSetting('player_downloadForAllUsers');
			$rootScope.isDownloadButtonVisible = !!(dlSetting && dlSetting.parsedValue &&
				(($rootScope.currentUser && $rootScope.currentUser.isTrustedUser) || (dlAllSetting && dlAllSetting.parsedValue)));
		});
	}

	function getSetting(name) {
		return _.find($rootScope.settings, {name: name}) || _.find($rootScope.settings, {settingsKey: name});
	}

	function searchMedia(query) {
		return apiService.dash.searchMedia(query).then(function (data) {
			return data.data.movies.concat(data.data.shows);
		});
	}

	function selectFromSearch(item) {
		modalService.mediaDetailModal({mediaId: item.id, mediaType: item.mediaType});
	}

	function toggleGenreMenu(close) {
		if(close){
			$rootScope.genreMenuOpen = false;
		}else{
			$rootScope.genreMenuOpen = !$rootScope.genreMenuOpen;
		}
	}

	function isCurrentState(stateName) {
		return ($state.current.name == stateName);
	}

	function changeGenre(genre) {
		$rootScope.toggleGenreMenu(true);
		$state.go('dash', {genreId: (genre ? genre.id : null)});
		$rootScope.$broadcast('changedGenre', genre);
	}

	function changeDashType(dashType) {
    $state.go('dash', {dashType: dashType}, {reload: true});
  }

  function isDashType(dashType) {
    return _.get($state.params, 'dashType') === dashType;
  }

	function loginUser() {
		$window.location.assign('/login/login');
	}

	function startWatchParty(videoId) {
		apiService.websocket.createSession(videoId).then(function (resp) {
			var sessionId = resp && resp.data && resp.data.sessionId;
			if (!sessionId) {
				alertify.error('Could not start Watch Party link.');
				return;
			}
			$state.go('player', { videoId: videoId, sessionId: sessionId });
		}, function () {
			alertify.error('Could not start Watch Party link.');
		});
	}

	function buildWatchUrl(videoId, sessionId) {
		var base = window.location.origin + (window.contextPath || '');
		var url = base + '/watch/' + videoId;
		if (sessionId) {
			url += '?sessionId=' + encodeURIComponent(sessionId);
		}
		return url;
	}

	function fallbackCopyText(text) {
		var input = document.createElement('input');
		input.value = text;
		input.style.position = 'fixed';
		input.style.opacity = '0';
		document.body.appendChild(input);
		input.focus();
		input.select();
		var copied = false;
		try {
			copied = document.execCommand('copy');
		} catch (e) {
			copied = false;
		}
		document.body.removeChild(input);
		return copied;
	}

	function copyWatchLink(videoId) {
		return apiService.websocket.createSession(videoId).then(function (resp) {
			var sessionId = resp && resp.data && resp.data.sessionId;
			if (!sessionId) {
				alertify.error('Could not generate Watch Party link.');
				return null;
			}
			var url = buildWatchUrl(videoId, sessionId);
			if (navigator.clipboard && navigator.clipboard.writeText) {
				navigator.clipboard.writeText(url).then(function () {
					alertify.success('Watch Party link copied (auto-deletes in 10m if unused)');
				}, function () {
					if (fallbackCopyText(url)) {
						alertify.success('Watch Party link copied (auto-deletes in 10m if unused)');
					} else {
						alertify.alert('Copy this direct link (auto-deletes in 10m if unused):', url);
					}
				});
			} else if (fallbackCopyText(url)) {
				alertify.success('Watch Party link copied (auto-deletes in 10m if unused)');
			} else {
				alertify.alert('Copy this direct link (auto-deletes in 10m if unused):', url);
			}
			return sessionId;
		}, function () {
			alertify.error('Could not generate Watch Party link.');
			return null;
		});
	}

	function onStateChangeSuccess(e, toState) {
		$rootScope.toggleGenreMenu(true);
		if(toState.name == "player"){
			localStorageService.set('originUrl', location.href);
		}
	}


	function loadAndInitProfiles() {
    profileService.getUserProfiles().then(
      function(data) {
        var savedProfile = profileService.getCurrentProfile();
        $rootScope.usersProfiles = data.data;
        if(!savedProfile && $rootScope.usersProfiles && $rootScope.usersProfiles.length){
          savedProfile = $rootScope.usersProfiles[0];
          localStorageService.set('currentProfile', savedProfile);
        }
        $rootScope.currentProfile = savedProfile;
        $translate.use(_.get($rootScope, 'currentProfile.profileLanguage') || _.get($rootScope, 'currentUser.language') || 'en')
      });
    $rootScope.setCurrentSubProfile = profileService.setCurrentProfile;
  }
});
