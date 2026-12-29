package streama

import org.springframework.mock.web.MockHttpServletRequest
import org.springframework.mock.web.MockHttpServletResponse
import spock.lang.Specification

import javax.servlet.http.Cookie

class WatchPartySessionServiceSpec extends Specification {

  void "creates valid session and marks it used on touch"() {
    given:
      def service = new WatchPartySessionService()
      long t0 = 1_000_000L

    when:
      Map created = service.createSession(2L, t0)

    then:
      created.sessionId
      created.sessionId.length() >= 20
      created.videoId == 2L
      !created.everUsed
      service.isSessionValid(created.sessionId, 2L, t0 + 1_000L)
      !service.isSessionValid(created.sessionId, 99L, t0 + 1_000L)

    when:
      Map touched = service.hostTouchSession(created.sessionId, 2L, t0 + 5_000L)

    then:
      touched != null
      touched.everUsed
      !touched.guestClaimed
      touched.lastActivityAt == t0 + 5_000L
      service.activeSessionCount(t0 + 5_000L) == 1
  }

  void "automatically deletes unused watch party links after UNUSED_TTL_MS"() {
    given:
      def service = new WatchPartySessionService()
      long t0 = 2_000_000L
      Map created = service.createSession(5L, t0)
      long justBeforeExpiry = t0 + WatchPartySessionService.UNUSED_TTL_MS - 1L
      long atExpiry = t0 + WatchPartySessionService.UNUSED_TTL_MS

    expect:
      service.isSessionValid(created.sessionId, 5L, justBeforeExpiry)
      !service.isSessionValid(created.sessionId, 5L, atExpiry)
      service.hostTouchSession(created.sessionId, 5L, atExpiry + 1000L) == null
  }

  void "keeps active watch party alive while touched and deletes after idle timeout"() {
    given:
      def service = new WatchPartySessionService()
      long t0 = 3_000_000L
      Map created = service.createSession(7L, t0)
      long joinedAt = t0 + 60_000L

    when: "participant joins within unused window"
      Map joined = service.hostTouchSession(created.sessionId, 7L, joinedAt)

    then:
      joined != null
      joined.everUsed

    when: "still within idle TTL after join (even past initial unused TTL)"
      long later = joinedAt + WatchPartySessionService.UNUSED_TTL_MS + 60_000L
      Map heartbeat = service.hostTouchSession(created.sessionId, 7L, later)

    then:
      heartbeat != null

    when: "no activity happens for IDLE_TTL_MS after last heartbeat"
      long stale = later + WatchPartySessionService.IDLE_TTL_MS

    then:
      service.purgeExpiredSessions(stale) == 1
      !service.isSessionValid(created.sessionId, 7L, stale)
  }

  void "binds link to the first non-bot guest and blocks other devices"() {
    given:
      def service = new WatchPartySessionService()
      long t0 = 4_000_000L
      Map created = service.createSession(2L, t0)

    when: "host joins first"
      Map hostJoin = service.hostTouchSession(created.sessionId, 2L, t0 + 500L)

    then: "host does not consume the single-guest slot"
      hostJoin != null
      !hostJoin.guestClaimed

    when: "WhatsApp preview crawler fetches the link"
      def botReq = new MockHttpServletRequest('GET', "/watch/2")
      botReq.addHeader('User-Agent', 'WhatsApp/2.24.0 A')
      def botRes = new MockHttpServletResponse()
      Map botAuth = service.authorizeOrClaimGuest(botReq, botRes, created.sessionId, 2L, t0 + 1_000L)

    then: "bot is blocked without consuming the guest slot"
      !botAuth.allowed
      botAuth.reason == 'bot'

    when: "first invited partner opens the link"
      def guestReq = new MockHttpServletRequest('GET', "/watch/2")
      guestReq.addHeader('User-Agent', 'Mozilla/5.0 (Linux; Android 14) Chrome/120.0')
      guestReq.addHeader('X-Forwarded-Proto', 'https')
      def guestRes = new MockHttpServletResponse()
      Map firstGuest = service.authorizeOrClaimGuest(guestReq, guestRes, created.sessionId, 2L, t0 + 2_000L)
      String setCookieHeader = guestRes.getHeader('Set-Cookie')
      String cookiePair = setCookieHeader?.split(';')?.find { it.startsWith("${WatchPartySessionService.GUEST_COOKIE_NAME}=") }
      String cookieVal = cookiePair?.substring(WatchPartySessionService.GUEST_COOKIE_NAME.length() + 1)

    then: "first partner succeeds and receives HttpOnly SameSite cookie"
      firstGuest.allowed
      firstGuest.claimedNow
      firstGuest.session.guestClaimed
      setCookieHeader.contains('HttpOnly')
      setCookieHeader.contains('SameSite=Lax')
      setCookieHeader.contains('Secure')
      cookieVal

    when: "same invited partner refreshes or streams with their cookie"
      def sameGuestReq = new MockHttpServletRequest('GET', "/file/serve/1")
      sameGuestReq.setCookies(new Cookie(WatchPartySessionService.GUEST_COOKIE_NAME, cookieVal))
      Map sameGuestAuth = service.authorizeOrClaimGuest(sameGuestReq, new MockHttpServletResponse(), created.sessionId, 2L, t0 + 3_000L)

    then:
      sameGuestAuth.allowed
      !sameGuestAuth.claimedNow
      service.isAuthorizedGuestForSession(sameGuestReq, created.sessionId, t0 + 3_000L)
      service.isAuthorizedGuestForVideo(sameGuestReq, 2L, t0 + 3_000L)
      !service.isAuthorizedGuestForVideo(sameGuestReq, 999L, t0 + 3_000L)

    when: "a second stranger tries to open the same invite link without the claimed cookie"
      def strangerReq = new MockHttpServletRequest('GET', "/watch/2")
      strangerReq.addHeader('User-Agent', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)')
      Map strangerAuth = service.authorizeOrClaimGuest(strangerReq, new MockHttpServletResponse(), created.sessionId, 2L, t0 + 4_000L)

    then:
      !strangerAuth.allowed
      strangerAuth.status == 403
      strangerAuth.reason == 'claimed'
      !service.isAuthorizedGuestForSession(strangerReq, created.sessionId, t0 + 4_000L)
  }
}
