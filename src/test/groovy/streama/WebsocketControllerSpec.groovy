package streama

import grails.test.mixin.Mock
import grails.test.mixin.TestFor
import spock.lang.Specification

import javax.servlet.http.Cookie

@TestFor(WebsocketController)
@Mock(Settings)
class WebsocketControllerSpec extends Specification {

  void "iceServers requires logged-in host or authorized session guest"() {
    given:
      def sessionService = new WatchPartySessionService()
      controller.watchPartySessionService = sessionService
      controller.springSecurityService = [isLoggedIn: { -> false }]

    when: "unauthenticated caller without session cookie requests ICE servers"
      controller.iceServers()

    then:
      response.status == 401
  }

  void "iceServers returns STUN defaults and admin-configured TURN servers to authorized guest"() {
    given:
      new Settings(settingsKey: 'Watch Party TURN URL', name: 'webrtc_turn_url', value: 'turn:relay.example.com:80, turns:relay.example.com:443').save(flush: true, failOnError: true)
      new Settings(settingsKey: 'Watch Party TURN Username', name: 'webrtc_turn_username', value: 'turn-user').save(flush: true, failOnError: true)
      new Settings(settingsKey: 'Watch Party TURN Password', name: 'webrtc_turn_credential', value: 'turn-pass').save(flush: true, failOnError: true)

      def sessionService = new WatchPartySessionService()
      long now = System.currentTimeMillis()
      Map created = sessionService.createSession(1L, now)
      Map guestAuth = sessionService.authorizeOrClaimGuest(request, response, created.sessionId, 1L, now + 100L)
      String setCookie = response.getHeader('Set-Cookie')
      String cookieVal = setCookie.split(';')[0].substring("${WatchPartySessionService.GUEST_COOKIE_NAME}=".length())

      response.reset()
      request.setCookies(new Cookie(WatchPartySessionService.GUEST_COOKIE_NAME, cookieVal))
      params.socketSessionId = created.sessionId

      controller.watchPartySessionService = sessionService
      controller.springSecurityService = [isLoggedIn: { -> false }]

    when:
      controller.iceServers()

    then:
      guestAuth.allowed
      response.status == 200
      response.json.hasTurn == true
      response.json.iceServers.size() == 5
      response.json.iceServers[4].urls == ['turn:relay.example.com:80', 'turns:relay.example.com:443']
      response.json.iceServers[4].username == 'turn-user'
      response.json.iceServers[4].credential == 'turn-pass'
  }
}
