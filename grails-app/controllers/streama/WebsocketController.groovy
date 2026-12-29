package streama

import grails.converters.JSON
import org.springframework.messaging.simp.SimpMessagingTemplate

import static org.springframework.http.HttpStatus.BAD_REQUEST
import static org.springframework.http.HttpStatus.FORBIDDEN
import static org.springframework.http.HttpStatus.GONE
import static org.springframework.http.HttpStatus.OK
import static org.springframework.http.HttpStatus.UNAUTHORIZED

class WebsocketController {

  SimpMessagingTemplate brokerMessagingTemplate
  WatchPartySessionService watchPartySessionService
  def springSecurityService

  def createSession() {
    if (!springSecurityService?.isLoggedIn()) {
      render status: UNAUTHORIZED
      return
    }

    def payload = request.JSON
    Long videoId = null
    def rawVideoId = payload?.videoId ?: params.videoId
    if (rawVideoId != null) {
      try {
        videoId = Long.valueOf(rawVideoId.toString())
      } catch (NumberFormatException ignored) {
        render status: BAD_REQUEST
        return
      }
    }

    Map session = watchPartySessionService.createSession(videoId)
    render session as JSON
  }

  def validateSession() {
    String socketSessionId = params.sessionId ?: params.socketSessionId
    if (!socketSessionId) {
      render status: BAD_REQUEST
      return
    }

    Long videoId = params.long('videoId')
    if (springSecurityService?.isLoggedIn()) {
      Map session = watchPartySessionService.hostTouchSession(socketSessionId, videoId)
      if (!session) {
        response.status = GONE.value()
        render([
          valid  : false,
          expired: true,
          message: 'This Watch Party link has expired or was automatically deleted.'
        ] as JSON)
        return
      }
      Map result = new LinkedHashMap(session)
      result.valid = true
      render result as JSON
      return
    }

    Map guestAuth = watchPartySessionService.authorizeOrClaimGuest(request, response, socketSessionId, videoId)
    if (!guestAuth.allowed) {
      response.status = (guestAuth.status ?: FORBIDDEN.value()) as int
      render([
        valid  : false,
        expired: guestAuth.reason == 'expired',
        claimed: guestAuth.reason == 'claimed',
        message: guestAuth.message
      ] as JSON)
      return
    }

    Map result = new LinkedHashMap(guestAuth.session as Map)
    result.valid = true
    render result as JSON
  }

  def triggerPlayerAction() {
    String socketSessionId = params.socketSessionId
    if (!socketSessionId) {
      render status: BAD_REQUEST
      return
    }

    if (springSecurityService?.isLoggedIn()) {
      if (!watchPartySessionService.hostTouchSession(socketSessionId)) {
        response.status = GONE.value()
        render([valid: false, expired: true] as JSON)
        return
      }
    } else if (!watchPartySessionService.isAuthorizedGuestForSession(request, socketSessionId)) {
      response.status = watchPartySessionService.isSessionValid(socketSessionId) ? FORBIDDEN.value() : GONE.value()
      render([valid: false, expired: response.status == GONE.value()] as JSON)
      return
    }

    brokerMessagingTemplate.convertAndSend "/topic/playerSession/" + socketSessionId, params

    render status: OK
  }

  /**
   * Returns ICE (STUN + optional admin-configured TURN) servers only to the logged-in host
   * or an authorized Watch Party guest for the active session.
   */
  def iceServers() {
    String socketSessionId = params.socketSessionId ?: params.sessionId
    boolean isHost = springSecurityService?.isLoggedIn() ?: false
    boolean isAuthorizedGuest = socketSessionId && watchPartySessionService.isAuthorizedGuestForSession(request, socketSessionId)
    if (!isHost && !isAuthorizedGuest) {
      render status: UNAUTHORIZED
      return
    }

    List<Map> servers = [
      [urls: 'stun:stun.l.google.com:19302'],
      [urls: 'stun:stun1.l.google.com:19302'],
      [urls: 'stun:stun2.l.google.com:19302'],
      [urls: 'stun:stun.cloudflare.com:3478']
    ]

    boolean hasTurn = false
    String rawTurnUrl = (Settings.findByName('webrtc_turn_url')?.value ?: System.getenv('STREAMA_TURN_URL') ?: '').trim()
    String turnUser = (Settings.findByName('webrtc_turn_username')?.value ?: System.getenv('STREAMA_TURN_USERNAME') ?: '').trim()
    String turnCred = (Settings.findByName('webrtc_turn_credential')?.value ?: System.getenv('STREAMA_TURN_CREDENTIAL') ?: '').trim()

    if (rawTurnUrl) {
      List<String> urls = rawTurnUrl.split(/[\s,]+/).collect { it.trim() }.findAll { it }
      if (urls) {
        Map entry = [urls: urls.size() == 1 ? urls[0] : urls]
        if (turnUser) entry.username = turnUser
        if (turnCred) entry.credential = turnCred
        servers.add(entry)
        hasTurn = urls.any { it.toLowerCase().startsWith('turn:') || it.toLowerCase().startsWith('turns:') }
      }
    }

    def configured = grailsApplication?.config?.streama?.webrtc?.iceServers
    if (configured instanceof Collection) {
      configured.each { item ->
        if (item instanceof Map && item.urls) {
          servers.add(new LinkedHashMap(item as Map))
          String u = item.urls.toString().toLowerCase()
          if (u.contains('turn:') || u.contains('turns:')) {
            hasTurn = true
          }
        }
      }
    }

    render([iceServers: servers, hasTurn: hasTurn] as JSON)
  }

  /**
   * Broadcasts Watch Party JSON payloads (playback sync heartbeats, buffer-wait signals,
   * live chat messages, presence, and WebRTC SDP/ICE signaling) to /topic/playerSession/{id}.
   */
  def watchPartySignal() {
    def payload = request.JSON
    String socketSessionId = payload?.socketSessionId
    if (!socketSessionId) {
      render status: BAD_REQUEST
      return
    }

    if (springSecurityService?.isLoggedIn()) {
      if (!watchPartySessionService.hostTouchSession(socketSessionId)) {
        response.status = GONE.value()
        render([valid: false, expired: true] as JSON)
        return
      }
    } else if (!watchPartySessionService.isAuthorizedGuestForSession(request, socketSessionId)) {
      response.status = watchPartySessionService.isSessionValid(socketSessionId) ? FORBIDDEN.value() : GONE.value()
      render([valid: false, expired: response.status == GONE.value()] as JSON)
      return
    }

    Map message = new LinkedHashMap(payload as Map)
    message.serverTime = System.currentTimeMillis()
    brokerMessagingTemplate.convertAndSend "/topic/playerSession/" + socketSessionId, message

    render status: OK
  }

}
