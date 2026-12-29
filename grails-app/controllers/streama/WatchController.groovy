package streama

import grails.plugin.springsecurity.annotation.Secured

@Secured(['permitAll'])
class WatchController {

  WatchPartySessionService watchPartySessionService
  def springSecurityService

  def index() {
    response.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive')

    if (watchPartySessionService.isPreviewBot(request)) {
      render(status: 200, contentType: 'text/html', encoding: 'UTF-8', text: """<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="robots" content="noindex, nofollow, noarchive" />
  <title>Private Screening</title>
</head>
<body style="background:#060911;color:#94a3b8;font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;">
  <p>Private Watch Party Invite</p>
</body>
</html>""")
      return
    }

    Long videoId = params.long('id')
    if (!videoId) {
      redirect(uri: '/')
      return
    }

    String sessionId = params.sessionId?.toString()?.replaceAll(/[^a-zA-Z0-9_-]/, '')
    String currentTime = params.currentTime?.toString()?.replaceAll(/[^0-9.]/, '')
    boolean loggedInHost = springSecurityService?.isLoggedIn() ?: false

    if (!sessionId) {
      if (!loggedInHost) {
        renderBlockedPage(403, 'Private Invite Required',
          'Only the host or someone with an active invite link can watch here.')
        return
      }
    } else if (loggedInHost) {
      if (!watchPartySessionService.hostTouchSession(sessionId, videoId)) {
        renderBlockedPage(410, 'Watch Party Link Expired',
          'Older or unused Watch Party links are automatically deleted. Create a fresh invite link from your library.')
        return
      }
    } else {
      Map auth = watchPartySessionService.authorizeOrClaimGuest(request, response, sessionId, videoId)
      if (!auth.allowed) {
        String title = auth.reason == 'claimed' ? 'Private Invite Already Claimed' : 'Watch Party Link Expired'
        String detail = auth.reason == 'claimed'
          ? 'Only the single person who received this invite link can open it on their device. Ask the host for a fresh invite link if you switched browsers.'
          : 'Older or unused Watch Party links are automatically deleted. Ask your host to copy and share a fresh invite link.'
        renderBlockedPage((auth.status ?: 403) as int, title, detail)
        return
      }
    }

    render(view: '/index', model: [
      watchVideoId: videoId.toString(),
      watchSessionId: sessionId ?: null,
      watchCurrentTime: currentTime ?: null
    ])
  }

  private void renderBlockedPage(int statusCode, String title, String message) {
    render(status: statusCode, contentType: 'text/html', encoding: 'UTF-8', text: """<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="robots" content="noindex, nofollow, noarchive" />
  <title>${title.encodeAsHTML()}</title>
  <style>
    html,body{margin:0;height:100%;background:#060911;color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box;}
    .card{max-width:420px;width:100%;background:rgba(15,23,42,.82);border:1px solid rgba(255,255,255,.12);border-radius:18px;padding:28px 24px;text-align:center;box-shadow:0 24px 60px rgba(0,0,0,.6);}
    h1{margin:0 0 10px;font-size:20px;font-weight:600;color:#fff;}
    p{margin:0 0 22px;font-size:14px;line-height:1.55;color:#94a3b8;}
    a.btn{display:inline-block;padding:10px 20px;border-radius:999px;background:#38bdf8;color:#04101d;font-weight:600;font-size:14px;text-decoration:none;}
  </style>
</head>
<body>
  <div class="card">
    <h1>${title.encodeAsHTML()}</h1>
    <p>${message.encodeAsHTML()}</p>
    <a class="btn" href="/login/login">Host Login</a>
  </div>
</body>
</html>""")
  }
}
