package streama

import javax.annotation.PostConstruct
import javax.annotation.PreDestroy
import javax.servlet.http.Cookie
import javax.servlet.http.HttpServletRequest
import javax.servlet.http.HttpServletResponse
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.regex.Pattern

class WatchPartySessionService {

  static final long UNUSED_TTL_MS = 10L * 60L * 1000L
  static final long IDLE_TTL_MS = 30L * 60L * 1000L
  static final long SWEEP_INTERVAL_SECONDS = 60L
  static final String GUEST_COOKIE_NAME = 'LS_GUEST_ACCESS'
  private static final int GUEST_COOKIE_MAX_AGE_SECONDS = (int) (IDLE_TTL_MS / 1000L)
  private static final SecureRandom SECURE_RANDOM = new SecureRandom()
  private static final Pattern PREVIEW_BOT_PATTERN = Pattern.compile(
    /(?i).*(whatsapp|telegrambot|facebookexternalhit|facebot|twitterbot|discordbot|slackbot|linkedinbot|applebot|googlebot|bingbot|vkshare|skypeuripreview).*/
  )

  private final ConcurrentHashMap<String, WatchPartySessionEntry> sessions = new ConcurrentHashMap<>()
  private ScheduledExecutorService cleanupExecutor

  static class WatchPartySessionEntry {
    String sessionId
    Long videoId
    long createdAt
    long lastActivityAt
    boolean everUsed
    String claimedGuestToken
  }

  @PostConstruct
  void startCleanupScheduler() {
    if (cleanupExecutor != null && !cleanupExecutor.isShutdown()) {
      return
    }
    cleanupExecutor = Executors.newSingleThreadScheduledExecutor({ Runnable r ->
      Thread t = new Thread(r, 'watch-party-session-cleaner')
      t.daemon = true
      return t
    } as java.util.concurrent.ThreadFactory)
    cleanupExecutor.scheduleWithFixedDelay({
      try {
        purgeExpiredSessions()
      } catch (Throwable ignored) {
      }
    }, SWEEP_INTERVAL_SECONDS, SWEEP_INTERVAL_SECONDS, TimeUnit.SECONDS)
  }

  @PreDestroy
  void stopCleanupScheduler() {
    if (cleanupExecutor != null) {
      cleanupExecutor.shutdownNow()
      cleanupExecutor = null
    }
  }

  private static String generateRandomToken(int byteCount = 18) {
    byte[] bytes = new byte[byteCount]
    SECURE_RANDOM.nextBytes(bytes)
    return Base64.urlEncoder.withoutPadding().encodeToString(bytes)
  }

  private static boolean constantTimeEquals(String a, String b) {
    if (!a || !b) {
      return false
    }
    return MessageDigest.isEqual(
      a.getBytes(StandardCharsets.UTF_8),
      b.getBytes(StandardCharsets.UTF_8)
    )
  }

  boolean isPreviewBot(HttpServletRequest request) {
    if (!request) {
      return false
    }
    String ua = request.getHeader('User-Agent')
    if (ua && PREVIEW_BOT_PATTERN.matcher(ua).matches()) {
      return true
    }
    return 'HEAD'.equalsIgnoreCase(request.method)
  }

  Map createSession(Long videoId, long nowMs = System.currentTimeMillis()) {
    purgeExpiredSessions(nowMs)
    String sessionId = generateRandomToken(18)
    WatchPartySessionEntry entry = new WatchPartySessionEntry(
      sessionId: sessionId,
      videoId: videoId,
      createdAt: nowMs,
      lastActivityAt: nowMs,
      everUsed: false,
      claimedGuestToken: null
    )
    sessions.put(sessionId, entry)
    return toMap(entry, nowMs)
  }

  boolean isSessionValid(String sessionId, Long videoId = null, long nowMs = System.currentTimeMillis()) {
    if (!sessionId) {
      return false
    }
    purgeExpiredSessions(nowMs)
    WatchPartySessionEntry entry = sessions.get(sessionId)
    if (!entry) {
      return false
    }
    if (videoId != null && entry.videoId != null && entry.videoId != videoId) {
      return false
    }
    if (isExpired(entry, nowMs)) {
      sessions.remove(sessionId)
      return false
    }
    return true
  }

  /**
   * Used by the authenticated host (who never consumes the single-guest slot).
   */
  Map hostTouchSession(String sessionId, Long videoId = null, long nowMs = System.currentTimeMillis()) {
    if (!sessionId) {
      return null
    }
    purgeExpiredSessions(nowMs)
    WatchPartySessionEntry entry = sessions.get(sessionId)
    if (!entry) {
      return null
    }
    if (videoId != null && entry.videoId != null && entry.videoId != videoId) {
      return null
    }
    if (isExpired(entry, nowMs)) {
      sessions.remove(sessionId)
      return null
    }
    entry.everUsed = true
    entry.lastActivityAt = nowMs
    return toMap(entry, nowMs)
  }

  Map touchSession(String sessionId, Long videoId = null, long nowMs = System.currentTimeMillis()) {
    return hostTouchSession(sessionId, videoId, nowMs)
  }

  /**
   * Authorizes an unauthenticated invite recipient. The very first non-bot browser to open a
   * session claims an HttpOnly cookie bound exclusively to that session; subsequent browsers
   * without that cookie receive 403 Forbidden.
   */
  Map authorizeOrClaimGuest(HttpServletRequest request, HttpServletResponse response,
                            String sessionId, Long videoId = null, long nowMs = System.currentTimeMillis()) {
    if (!sessionId) {
      return [allowed: false, status: 403, reason: 'missing', message: 'A valid invite link from the host is required.']
    }
    purgeExpiredSessions(nowMs)
    WatchPartySessionEntry entry = sessions.get(sessionId)
    if (!entry || (videoId != null && entry.videoId != null && entry.videoId != videoId) || isExpired(entry, nowMs)) {
      if (entry && isExpired(entry, nowMs)) {
        sessions.remove(sessionId)
      }
      return [
        allowed: false,
        status : 410,
        reason : 'expired',
        message: 'This Watch Party link has expired or was automatically deleted.'
      ]
    }

    if (isPreviewBot(request)) {
      return [allowed: false, status: 403, reason: 'bot', message: 'Private screening link.']
    }

    Map parsedCookie = parseGuestCookie(request)
    if (entry.claimedGuestToken == null) {
      String guestToken = generateRandomToken(24)
      entry.claimedGuestToken = guestToken
      entry.everUsed = true
      entry.lastActivityAt = nowMs
      if (response != null) {
        writeGuestCookie(request, response, sessionId, guestToken)
      }
      return [allowed: true, status: 200, claimedNow: true, session: toMap(entry, nowMs)]
    }

    if (parsedCookie && parsedCookie.sessionId == entry.sessionId &&
        constantTimeEquals(parsedCookie.guestToken, entry.claimedGuestToken)) {
      entry.everUsed = true
      entry.lastActivityAt = nowMs
      return [allowed: true, status: 200, claimedNow: false, session: toMap(entry, nowMs)]
    }

    return [
      allowed: false,
      status : 403,
      reason : 'claimed',
      message: 'This private invite link is already claimed by another device. Only the person who received it can use it.'
    ]
  }

  WatchPartySessionEntry getAuthorizedEntryForRequest(HttpServletRequest request, long nowMs = System.currentTimeMillis()) {
    if (!request) {
      return null
    }
    Map parsedCookie = parseGuestCookie(request)
    if (!parsedCookie) {
      return null
    }
    purgeExpiredSessions(nowMs)
    WatchPartySessionEntry entry = sessions.get(parsedCookie.sessionId)
    if (!entry || isExpired(entry, nowMs) || !entry.claimedGuestToken) {
      if (entry && isExpired(entry, nowMs)) {
        sessions.remove(parsedCookie.sessionId)
      }
      return null
    }
    if (!constantTimeEquals(parsedCookie.guestToken, entry.claimedGuestToken)) {
      return null
    }
    entry.lastActivityAt = nowMs
    return entry
  }

  boolean isAuthorizedGuestForSession(HttpServletRequest request, String sessionId, long nowMs = System.currentTimeMillis()) {
    if (!sessionId) {
      return false
    }
    WatchPartySessionEntry entry = getAuthorizedEntryForRequest(request, nowMs)
    return entry != null && entry.sessionId == sessionId
  }

  boolean isAuthorizedGuestForVideo(HttpServletRequest request, Long videoId, long nowMs = System.currentTimeMillis()) {
    if (videoId == null) {
      return false
    }
    WatchPartySessionEntry entry = getAuthorizedEntryForRequest(request, nowMs)
    return entry != null && entry.videoId == videoId
  }

  boolean isAuthorizedGuestForFile(HttpServletRequest request, File file, long nowMs = System.currentTimeMillis()) {
    if (!file) {
      return false
    }
    WatchPartySessionEntry entry = getAuthorizedEntryForRequest(request, nowMs)
    if (!entry || entry.videoId == null) {
      return false
    }
    Video video = Video.get(entry.videoId)
    if (!video || video.deleted) {
      return false
    }
    return video.files?.any { it.id == file.id } ?: false
  }

  boolean deleteSession(String sessionId) {
    if (!sessionId) {
      return false
    }
    return sessions.remove(sessionId) != null
  }

  int purgeExpiredSessions(long nowMs = System.currentTimeMillis()) {
    int removed = 0
    sessions.entrySet().removeIf { Map.Entry<String, WatchPartySessionEntry> item ->
      boolean expired = isExpired(item.value, nowMs)
      if (expired) {
        removed++
      }
      return expired
    }
    return removed
  }

  int activeSessionCount(long nowMs = System.currentTimeMillis()) {
    purgeExpiredSessions(nowMs)
    return sessions.size()
  }

  private static Map parseGuestCookie(HttpServletRequest request) {
    Cookie[] cookies = request?.cookies
    if (!cookies) {
      return null
    }
    Cookie match = cookies.find { it.name == GUEST_COOKIE_NAME }
    String raw = match?.value
    if (!raw) {
      return null
    }
    int dotIdx = raw.indexOf('.')
    if (dotIdx <= 0 || dotIdx >= raw.length() - 1) {
      return null
    }
    return [
      sessionId : raw.substring(0, dotIdx),
      guestToken: raw.substring(dotIdx + 1)
    ]
  }

  private static void writeGuestCookie(HttpServletRequest request, HttpServletResponse response,
                                       String sessionId, String guestToken) {
    boolean secure = request?.isSecure() ||
      'https'.equalsIgnoreCase(request?.getHeader('X-Forwarded-Proto'))
    String header = "${GUEST_COOKIE_NAME}=${sessionId}.${guestToken}; Path=/; Max-Age=${GUEST_COOKIE_MAX_AGE_SECONDS}; HttpOnly; SameSite=Lax"
    if (secure) {
      header += '; Secure'
    }
    response.addHeader('Set-Cookie', header)
  }

  private static boolean isExpired(WatchPartySessionEntry entry, long nowMs) {
    if (entry == null) {
      return true
    }
    if (!entry.everUsed) {
      return (nowMs - entry.createdAt) >= UNUSED_TTL_MS
    }
    return (nowMs - entry.lastActivityAt) >= IDLE_TTL_MS
  }

  private static Map toMap(WatchPartySessionEntry entry, long nowMs) {
    long ttlMs = entry.everUsed ? IDLE_TTL_MS : UNUSED_TTL_MS
    long baseline = entry.everUsed ? entry.lastActivityAt : entry.createdAt
    long expiresAt = baseline + ttlMs
    return [
      sessionId     : entry.sessionId,
      videoId       : entry.videoId,
      createdAt     : entry.createdAt,
      lastActivityAt: entry.lastActivityAt,
      everUsed      : entry.everUsed,
      guestClaimed  : entry.claimedGuestToken != null,
      expiresAt     : expiresAt,
      unusedTtlMs   : UNUSED_TTL_MS,
      idleTtlMs     : IDLE_TTL_MS,
      remainingMs   : Math.max(0L, expiresAt - nowMs)
    ]
  }
}
