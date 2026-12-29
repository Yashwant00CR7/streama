package streama

import org.apache.commons.codec.digest.DigestUtils

class MovieShare {
  String tokenHash
  Long videoFileId
  String mode
  Date expiresAt

  static constraints = {
    tokenHash unique: true
    mode inList: ['stream', 'download']
  }

  static String issue(Long fileId, String mode) {
    String token = UUID.randomUUID().toString()
    new MovieShare(tokenHash: DigestUtils.sha256Hex(token), videoFileId: fileId,
      mode: mode, expiresAt: new Date(System.currentTimeMillis() + 86400000L))
      .save(failOnError: true, flush: true)
    token
  }

  static MovieShare resolve(String token) {
    if (!token) return null
    def share = MovieShare.findByTokenHash(DigestUtils.sha256Hex(token))
    share?.expiresAt?.after(new Date()) ? share : null
  }
}
