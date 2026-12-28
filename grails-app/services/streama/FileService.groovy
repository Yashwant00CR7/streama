package streama

import grails.converters.JSON
import org.apache.commons.codec.digest.DigestUtils

import static javax.servlet.http.HttpServletResponse.SC_NOT_ACCEPTABLE
import grails.transaction.Transactional

import static org.springframework.http.HttpStatus.*

@Transactional
class FileService {

  def allowedVideoFormats = ['.mp4', '.mkv', '.webm', '.ogg', '.m4v']
  def allowedSubtitleFormats = ['.srt', '.vtt']

  def serveVideo(request, response, java.io.File rawFile, File file) {
    def rangeHeader = request.getHeader("Range")
    long fileLength = rawFile.length()
    long rangeStart = 0
    long rangeEnd = fileLength - 1
    if (rangeHeader) {
      def range = rangeHeader =~ /^bytes=(\d{0,18})-(\d{0,18})$/
      if (!range.matches() || (!range[0][1] && !range[0][2])) {
        rangeHeader = null // Ignore unsupported or malformed ranges.
      } else {
        if (range[0][1]) {
          rangeStart = range[0][1].toLong()
          if (range[0][2]) rangeEnd = Math.min(rangeEnd, range[0][2].toLong())
        } else {
          rangeStart = Math.max(0L, fileLength - range[0][2].toLong())
        }
        if (rangeStart > rangeEnd) {
          response.setHeader('Content-Range', "bytes */$fileLength")
          response.setStatus(416)
          return
        }
      }
    }
    long contentLength = rangeEnd + 1 - rangeStart
    String sha256Hex = file.sha256Hex ?: DigestUtils.sha256Hex(rawFile.absolutePath)
    //add html5 video headers
    response.addHeader("Accept-Ranges", "bytes")
    response.addHeader("Connection", "Keep-Alive")
    response.addHeader("Keep-Alive", "timeout=5, max=100")
    response.addHeader("Content-Length", contentLength.toString())
    response.addHeader("Last-Modified", (file.lastUpdated).format("EEE, dd MMM yyyy hh:MM:ss 'GMT'"))
    if (!response.containsHeader("Cache-Control")) response.addHeader("Cache-Control", 'public,max-age=3600,public')
    response.addHeader("Etag", "\"${sha256Hex}\"")
    String contentType = getContentTypeForFile(rawFile.name)
    response.setHeader("Content-Type", contentType)


    if(rangeHeader){
      response.addHeader("Content-Range", "bytes $rangeStart-$rangeEnd/$fileLength")
      response.setStatus(PARTIAL_CONTENT.value())
    }


    if (request.method == "HEAD") return
    FileInputStream fis

    //Read and write bytes of file incrementally into the outputstream
    try{
      fis = new FileInputStream(rawFile) //391694394
    }catch(e){
      response.setStatus(PRECONDITION_FAILED.value())
      return [error: true, message: e.message]
    }
    byte[] buffer = new byte[65536]  // 64KB buffer for high bitrate streams

    try{
      fis.channel.position(rangeStart)
      while (contentLength > 0){
        int read = fis.read(buffer, 0, (int) Math.min(contentLength, (long) buffer.length))

        if (read == -1){
          break
        }
        response.outputStream.write(buffer, 0, read)
        contentLength -= read
      }
    }catch(Exception e){
//      log.error('caught exception for video playback. ' + e.message)
//      e.printStackTrace()
//      e.getCause().printStackTrace()
    }finally{
//      response.outputStream.flush()
      fis.close()
    }
  }


  def Map fullyRemoveFile(File file){
    if(!file){
      return ResultHelper.generateErrorResult(SC_NOT_ACCEPTABLE, 'file', 'No valid file selected.')
    }
    if(file.localFile){
      return ResultHelper.generateErrorResult(SC_NOT_ACCEPTABLE, 'local', 'cant delete file associated with the File-Browser.')
    }
    if(file.externalLink){
      return ResultHelper.generateErrorResult(SC_NOT_ACCEPTABLE, 'external', 'cant delete file associated with an external Link.')
    }
    if(file.associatedVideosInclDeleted){
      file.associatedVideosInclDeleted.each{ video ->
        video.removeFromFiles(file)
        video.save(flush: true, failOnError: true)
      }
    }

    if(file.isInUse){
      def tvShowByPoster = TvShow.findByPoster_image(file)
      if(tvShowByPoster){
        tvShowByPoster.poster_image = null
        tvShowByPoster.save(flush: true, failOnError: true)
      }

      def tvShowByBackdrop = TvShow.findByPoster_image(file)
      if(tvShowByBackdrop){
        tvShowByBackdrop.backdrop_image = null
        tvShowByBackdrop.save(flush: true, failOnError: true)
      }
    }

    if(file.imagePath && file.fileExists){
      java.io.File rawFile = new java.io.File(file.imagePath)
      rawFile.delete()
    }

    file.delete(flush: true)


    return ResultHelper.generateOkResult()
  }

  private String getContentTypeForFile(String fileName) {
    String ext = fileName?.toLowerCase()?.tokenize('.')?.last()
    switch (ext) {
      case 'mp4':
      case 'm4v':
        return 'video/mp4'
      case 'mkv':
        return 'video/x-matroska'
      case 'webm':
        return 'video/webm'
      case 'ogg':
        return 'video/ogg'
      default:
        return 'video/mp4'
    }
  }
}
