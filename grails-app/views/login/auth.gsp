<%@ page import="grails.converters.JSON" %>
<%@ page import="streama.Settings" %>
<!doctype html>
<html lang="en" class="no-js">
<head>
	<meta http-equiv="Content-Type" content="text/html; charset=UTF-8"/>
	<meta http-equiv="X-UA-Compatible" content="IE=edge"/>
	<title>${Settings.findByName('title').value}</title>
	<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/>
	<meta name="robots" content="noindex, nofollow, noarchive"/>
	<meta name="theme-color" content="#07101f"/>
	<meta name="mobile-web-app-capable" content="yes"/>
	<link rel="manifest" href="${request.contextPath}/manifest.webmanifest"/>
	<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">

	<style type="text/css">
	[ng\:cloak], [ng-cloak], [data-ng-cloak], [x-ng-cloak], .ng-cloak, .x-ng-cloak {
		display: none !important;
	}
	</style>

	<asset:stylesheet src="vendor.css"/>
	<asset:stylesheet src="application.css"/>

  <g:linkRelIconSetting setting="${Settings.findByName('favicon').value}"></g:linkRelIconSetting>

	<script type="text/javascript">
		window.contextPath = "${request.contextPath}";
	</script>
</head>

<body style="background:#07101f;color:#f8fafc;">
	<div class="page-container login-page wp-login-page">
    <div id='login' ng-app="streama.auth" class="ng-cloak wp-login-card" ng-controller="authController">
      <g:imgSetting class="auth-logo"  setting="${Settings.findByName('logo').value}" alt="${streama.Settings.findByName('title').value} Logo"></g:imgSetting>
      <p class="wp-login-subtitle">Host sign in to upload &amp; manage movies.<br/>Direct Watch Party links play with zero login.</p>
			<div class='inner'>

      <g:if test='${flash.message}'>
			  <div class='login_message'>${flash.message}</div>
			</g:if>

        <form action='${postUrl}' method='POST' id='loginForm' class='cssform form-horizontal' autocomplete='off'>

          <div class="form-group">
            <div class="col-lg-12">
              <input type="text" name="username" class="form-control" placeholder="{{'LOGIN.USERNAME' | translate}}">
            </div>
          </div>

          <div class="form-group">
            <div class="col-lg-12">
              <input type="password" name='password' class="form-control" placeholder="{{'LOGIN.PASSWORD' | translate}}">
            </div>
          </div>
          <div class="wp-login-actions">
            <g:if test="${streama.Settings.findBySettingsKey('First Time Login Info')?.value == 'true'}">
              <span class="wp-first-time-hint">{{'LOGIN.FIRST_TIME_HINT' | translate}}</span>
            </g:if>
            <input style="display: none;" type='checkbox' name='remember_me' id='remember_me' checked='checked'/>

            <button class="btn btn-primary wp-login-submit">{{'LOGIN.SUBMIT' | translate}}</button>
          </div>
        </form>
        <div class="forgot-password-link" style="margin-top: 16px; text-align: center;">
          <a href="${request.contextPath}/app" style="color: #94a3b8; font-size: 13px;">Have a direct watch link? Open on Phone &rarr;</a>
        </div>
      </div>
    </div>
    <div class="page-container-push"></div>
  </div>

  <g:render template="/templates/footer"></g:render>


	<asset:javascript src="vendor.js" />
	<asset:javascript src="/streama/streama.translations.js" />

  <script type='text/javascript'>
    <!--
    (function() {
      document.forms['loginForm'].elements['username'].focus();
    })();

    angular.module('streama.auth', ['streama.translations', 'LocalStorageModule']);

    angular.module('streama.auth').controller('authController', function ($translate, localStorageService) {
      localStorageService.remove('currentProfile');
      var sessionExpired = ${params.sessionExpired?"true":"false"};
      if(sessionExpired){
        alertify.log($translate.instant('LOGIN.SESSION_EXPIRED'));
      }
    })
    // -->
  </script>


  <g:googleAnalytics/>

</body>
</html>
