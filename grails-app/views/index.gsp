<%@ page import="streama.Settings" %>
<!doctype html>
<html lang="en" class="no-js" ng-app="streama">
<head>
    <meta http-equiv="Content-Type" content="text/html; charset=UTF-8"/>
    <meta http-equiv="X-UA-Compatible" content="IE=edge"/>
    <title>${Settings.findByName('title').value}</title>
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/>
    <meta name="robots" content="noindex, nofollow, noarchive"/>
    <meta name="theme-color" content="#07101f"/>
    <meta name="mobile-web-app-capable" content="yes"/>
    <meta name="apple-mobile-web-app-capable" content="yes"/>
    <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent"/>
    <link rel="manifest" href="${request.contextPath}/manifest.webmanifest"/>
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
    <style type="text/css">
        [ng\:cloak], [ng-cloak], [data-ng-cloak], [x-ng-cloak], .ng-cloak, .x-ng-cloak {
            display: none !important;
        }
    </style>

    <link href="https://cdn.quilljs.com/1.3.6/quill.snow.css" rel="stylesheet">
    <link rel="stylesheet" href="//cdn.quilljs.com/1.3.6/quill.bubble.css">
    <asset:stylesheet src="vendor.css"/>
    <asset:stylesheet src="application.css"/>
    <g:linkRelIconSetting setting="${Settings.findByName('favicon').value}"></g:linkRelIconSetting>

    <script type="text/javascript">
        window.contextPath = "${request.contextPath}";
        <g:if test="${watchVideoId}">
        (function() {
            var hashUrl = '/#!/player/' + encodeURIComponent("${watchVideoId?.encodeAsJavaScript()}");
            var queryParts = [];
            <g:if test="${watchSessionId}">
            queryParts.push('sessionId=' + encodeURIComponent("${watchSessionId?.encodeAsJavaScript()}"));
            </g:if>
            <g:if test="${watchCurrentTime}">
            queryParts.push('currentTime=' + encodeURIComponent("${watchCurrentTime?.encodeAsJavaScript()}"));
            </g:if>
            if (queryParts.length) {
                hashUrl += '?' + queryParts.join('&');
            }
            var targetUrl = (window.contextPath || '') + hashUrl;
            if (window.history && window.history.replaceState) {
                window.history.replaceState(null, '', targetUrl);
            } else {
                window.location.replace(targetUrl);
            }
        })();
        </g:if>
    </script>
</head>

<body class="ng-cloak" style="background:#07101f;color:#f8fafc;">
  <div class="page-container" ng-class="{'is-child': $root.currentProfile.isChild}">
    <g:if test="${sec.username() == 'anonymous'}">
      <g:render template="/templates/header_anonymous"></g:render>
    </g:if>
    <g:else>
      <g:render template="/templates/header"></g:render>
    </g:else>

    <div class="content ng-cloak">
        <ui-view/>
    </div>

    <div class="page-container-push"></div>
  </div>

  <g:render template="/templates/footer"></g:render>

    <script src="https://cdn.quilljs.com/1.3.6/quill.js"></script>
    <asset:javascript src="vendor.js" />
    <asset:javascript src="streama/streama.js" />

    <g:googleAnalytics/>
</body>
</html>
