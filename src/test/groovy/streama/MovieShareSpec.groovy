package streama

import grails.test.mixin.Mock
import grails.test.mixin.TestFor
import spock.lang.Specification

@TestFor(FileController)
@Mock([File, MovieShare])
class MovieShareSpec extends Specification {
  void "shared video uses token mode and file even when URL parameters disagree"() {
    given:
    def video = new File(originalFilename: 'movie.mp4', extension: '.mp4', needsTranscoding: true)
    video.save(validate: false)
    params.token = MovieShare.issue(video.id, mode)
    params.id = '999'
    params.mode = mode == 'stream' ? 'download' : 'stream'
    request.method = 'GET'
    controller.uploadService = [getPath: { file -> assert file.id == video.id; 'movie.mp4' }]
    controller.ffmpegService = [isTranscodingAvailable: { false }]
    controller.fileService = [allowedVideoFormats: ['.mp4'], serveVideo: { req, res, raw, file -> null }]

    when:
    controller.sharedVideo()

    then:
    response.getHeader('Content-Disposition') == disposition + '; filename="movie.mp4"'
    response.getHeader('Cache-Control') == 'private, no-store'

    where:
    mode       | disposition
    'stream'   | 'inline'
    'download' | 'attachment'
  }

  void "expired and unknown tokens do not grant access"() {
    given:
    String token = MovieShare.issue(1L, 'stream')
    def share = MovieShare.resolve(token)
    share.expiresAt = new Date(0)
    share.save(flush: true)

    expect:
    !MovieShare.resolve(token)
    !MovieShare.resolve(token + 'x')
    !MovieShare.resolve(null)
  }
}
