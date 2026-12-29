package streama

import grails.converters.JSON
import grails.plugin.springsecurity.annotation.Secured

@Secured(['permitAll'])
class AppController {

  def robots() {
    render(contentType: 'text/plain', encoding: 'UTF-8', text: "User-agent: *\nDisallow: /\n")
  }

  def index() {
    response.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive')
    render(contentType: 'text/html', encoding: 'UTF-8', text: """<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/>
  <meta name="robots" content="noindex, nofollow, noarchive"/>
  <meta name="theme-color" content="#07101f"/>
  <title>LoversStream — Mobile & Watch Party App</title>
  <link rel="manifest" href="${request.contextPath}/manifest.webmanifest"/>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100vh; font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: radial-gradient(ellipse at top, #13213c 0%, #07101f 68%);
      color: #f8fafc; display: flex; align-items: center; justify-content: center; padding: 20px;
    }
    .card {
      width: 100%; max-width: 440px; padding: 28px 24px; border-radius: 24px;
      background: rgba(15, 23, 42, 0.72); backdrop-filter: blur(22px); -webkit-backdrop-filter: blur(22px);
      border: 1px solid rgba(255, 255, 255, 0.12); box-shadow: 0 24px 60px rgba(0, 0, 0, 0.5);
    }
    .badge {
      display: inline-flex; align-items: center; gap: 6px; padding: 5px 12px; border-radius: 999px;
      background: rgba(255, 255, 255, 0.08); border: 1px solid rgba(255, 255, 255, 0.12);
      font-size: 12px; font-weight: 500; color: #cbd5e1; margin-bottom: 14px;
    }
    h1 { margin: 0 0 8px; font-size: 24px; font-weight: 700; letter-spacing: -0.02em; }
    p { margin: 0 0 18px; color: #94a3b8; font-size: 14px; line-height: 1.5; }
    .input-row { display: flex; flex-direction: column; gap: 10px; margin-bottom: 18px; }
    input {
      width: 100%; padding: 12px 14px; border-radius: 14px; outline: none;
      background: rgba(255, 255, 255, 0.06); border: 1px solid rgba(255, 255, 255, 0.14);
      color: #fff; font-size: 14px;
    }
    input:focus { border-color: rgba(255, 255, 255, 0.35); }
    .btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 8px;
      width: 100%; padding: 12px 18px; border-radius: 999px; border: none; cursor: pointer;
      font-size: 14px; font-weight: 600; text-decoration: none; transition: opacity .15s, transform .15s;
    }
    .btn:active { transform: scale(0.98); }
    .btn-white { background: #ffffff; color: #090d16; }
    .btn-glass {
      margin-top: 10px; background: rgba(255, 255, 255, 0.08);
      border: 1px solid rgba(255, 255, 255, 0.14); color: #f8fafc;
    }
    .steps {
      margin-top: 20px; padding-top: 16px; border-top: 1px solid rgba(255, 255, 255, 0.08);
      font-size: 12.5px; color: #94a3b8; line-height: 1.6;
    }
    .steps strong { color: #e2e8f0; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">Mobile Web App</div>
    <h1>Watch Together on Phone</h1>
    <p>Open any Watch Party link directly without logging in — or sign in only when you want to host a movie.</p>
    <div class="input-row">
      <input id="watchUrl" type="url" placeholder="Paste Watch Party link (/watch/2?sessionId=...)" />
      <button class="btn btn-white" onclick="openLink()">Open Watch Link (No Login)</button>
    </div>
    <a class="btn btn-glass" href="${request.contextPath}/">Host / Admin Sign In</a>
    <div class="steps">
      <strong>Install like a native Android app:</strong><br/>
      In Chrome on Android, tap <strong>⋮ Menu &rarr; Add to Home screen &rarr; Install</strong> for edge-to-edge full-screen cinema mode.
    </div>
  </div>
  <script>
    function openLink() {
      var val = (document.getElementById('watchUrl').value || '').trim();
      if (!val) return;
      if (/^https?:\\/\\//i.test(val) || val.charAt(0) === '/') {
        window.location.href = val;
      } else {
        window.location.href = '${request.contextPath}/watch/' + encodeURIComponent(val);
      }
    }
  </script>
</body>
</html>""")
  }

  def manifest() {
    def data = [
      name: 'LoversStream',
      short_name: 'LoversStream',
      description: 'Minimal private watch party cinema with lag-resilient sync, video call & chat',
      start_url: "${request.contextPath}/",
      scope: "${request.contextPath}/",
      display: 'standalone',
      orientation: 'any',
      background_color: '#07101f',
      theme_color: '#07101f',
      icons: [
        [src: "${request.contextPath}/assets/apple-touch-icon.png", sizes: '120x120', type: 'image/png'],
        [src: "${request.contextPath}/assets/apple-touch-icon-retina.png", sizes: '180x180', type: 'image/png']
      ]
    ]
    response.contentType = 'application/manifest+json;charset=UTF-8'
    render(data as JSON)
  }

  def download() {
    redirect(action: 'index')
  }
}
