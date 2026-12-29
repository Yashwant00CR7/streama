<%@ page import="streama.Settings" %>
<sec:ifLoggedIn>
<header class="main navbar-fixed-top wp-minimal-header" ng-if="!isCurrentState('player')">
  <div class="wp-glass-nav">
    <div class="wp-header-left">
      <a class="logo" ui-sref="dash">
        <g:imgSetting setting="${Settings.findByName('logo').value}" alt="${streama.Settings.findByName('title').value} Logo"></g:imgSetting>
        <div class="spinner" ng-show="baseData.loading">
          <div class="bounce1"></div>
          <div class="bounce2"></div>
          <div class="bounce3"></div>
        </div>
      </a>
    </div>

    <div class="wp-header-right">
      <a class="wp-nav-pill hidden-xs" ui-sref="dash" ng-class="{active: isCurrentState('dash')}">
        <span>Movies</span>
      </a>

      <sec:ifAnyGranted roles="ROLE_CONTENT_MANAGER">
        <a class="wp-nav-pill primary" ui-sref="admin.videos" ng-class="{active: isCurrentState('admin.videos') || isCurrentState('admin.video')}">
          <span>+ Host</span>
        </a>
      </sec:ifAnyGranted>

      <a class="wp-nav-pill" href="${request.contextPath}/app" title="Phone Web App">
        <i class="ion-iphone"></i> <span class="hidden-xs">Mobile</span>
      </a>

      <sec:ifAnyGranted roles="ROLE_ADMIN">
        <a class="wp-nav-pill" ui-sref="settings.settings" ng-class="{active: isCurrentState('settings.settings') || isCurrentState('settings.users')}">
          <i class="ion-gear-b"></i> <span class="hidden-xs">Settings</span>
        </a>
      </sec:ifAnyGranted>

      <div class="btn-group" uib-dropdown is-open="status.isopen">
        <button id="single-button" type="button" class="btn btn-sm header-btn profile-select-dropdown wp-user-pill"
                uib-dropdown-toggle>
          <div class="avatar-in-header" ng-style="{'background-color': '#'+($root.currentProfile.avatarColor || 'e84393')}">
            <img src="/assets/streama-profile-smiley.png" alt="">
          </div>
          <p class="hidden-xs">{{$root.currentUser.fullName || $root.currentUser.username}}</p>
          <span class="caret"></span>
        </button>
        <ul class="dropdown-menu dropdown-menu-right" uib-dropdown-menu role="menu" aria-labelledby="single-button">
          <li role="menuitem"><a ui-sref="userSettings">{{'PROFILE_SETTINGS' | translate}}</a></li>
          <li class="divider"></li>
          <li><g:link uri="/logoff">{{'LOGOUT' | translate}}</g:link></li>
        </ul>
      </div>
    </div>
  </div>
</header>
</sec:ifLoggedIn>
