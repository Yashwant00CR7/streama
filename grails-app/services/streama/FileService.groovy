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

  private static final long MAX_STREAM_CHUNK_BYTES = 2L * 1024L * 1024L // 2 MB chunk window for responsive seeking & tunnel streaming

  def serveVideo(request, response, java.io.File rawFile, File file) {
    long fileLength = rawFile.length()
    if (fileLength <= 0L) {
      response.setStatus(OK.value())
      response.contentType = getContentTypeForFile(rawFile.name)
      response.setHeader("Content-Length", "0")
      return null
    }

    String rangeHeader = request.getHeader("Range")
    long rangeStart = 0L
    long rangeEnd = Math.min(fileLength - 1L, MAX_STREAM_CHUNK_BYTES - 1L)
    boolean hasRange = false

    if (rangeHeader) {
      def range = rangeHeader =~ /^bytes=(\d{0,18})-(\d{0,18})$/
      if (range.matches() && (range[0][1] || range[0][2])) {
        hasRange = true
        String startPart = range[0][1]
        String endPart = range[0][2]
        if (!startPart && endPart) {
          long suffixLen = endPart.toLong()
          rangeStart = Math.max(0L, fileLength - suffixLen)
          rangeEnd = fileLength - 1L
        } else {
          rangeStart = startPart ? startPart.toLong() : 0L
          if (endPart) {
            rangeEnd = Math.min(fileLength - 1L, endPart.toLong())
          } else {
            rangeEnd = Math.min(fileLength - 1L, rangeStart + MAX_STREAM_CHUNK_BYTES - 1L)
          }
        }
      } else {
        rangeEnd = fileLength - 1L
      }
    } else {
      rangeEnd = fileLength - 1L
    }

    if (rangeStart < 0L || rangeStart >= fileLength || rangeEnd < rangeStart) {
      response.setStatus(REQUESTED_RANGE_NOT_SATISFIABLE.value())
      response.setHeader("Content-Range", "bytes */${fileLength}")
      return null
    }

    long contentLength = (rangeEnd - rangeStart) + 1L
    String sha256Hex = file.sha256Hex ?: DigestUtils.sha256Hex(rawFile.absolutePath)
    def gmtFormat = new java.text.SimpleDateFormat("EEE, dd MMM yyyy HH:mm:ss 'GMT'", Locale.US)
    gmtFormat.timeZone = TimeZone.getTimeZone("GMT")
    Date modifiedDate = file.lastUpdated ?: new Date(rawFile.lastModified())

    response.setHeader("Accept-Ranges", "bytes")
    response.setHeader("Connection", "Keep-Alive")
    response.setHeader("Keep-Alive", "timeout=5, max=100")
    response.setHeader("Content-Length", contentLength.toString())
    response.setHeader("Last-Modified", gmtFormat.format(modifiedDate))
    if (!response.containsHeader("Cache-Control")) {
      response.setHeader("Cache-Control", 'public, max-age=3600')
    }
    response.setHeader("ETag", "\"${sha256Hex}\"")
    String contentType = getContentTypeForFile(rawFile.name)
    response.contentType = contentType

    if (hasRange) {
      response.setHeader("Content-Range", "bytes ${rangeStart}-${rangeEnd}/${fileLength}")
      response.setStatus(PARTIAL_CONTENT.value())
    } else {
      response.setStatus(OK.value())
    }

    if (request.method == "HEAD") {
      return null
    }

    java.io.RandomAccessFile raf
    try {
      raf = new java.io.RandomAccessFile(rawFile, "r")
      raf.seek(rangeStart)
    } catch (e) {
      if (raf) try { raf.close() } catch (ignored) {}
      response.setStatus(PRECONDITION_FAILED.value())
      return [error: true, message: e.message]
    }

    byte[] buffer = new byte[65536]
    long remaining = contentLength
    try {
      def out = response.outputStream
      while (remaining > 0L) {
        int maxToRead = (int) Math.min((long) buffer.length, remaining)
        int read = raf.read(buffer, 0, maxToRead)
        if (read == -1) {
          break
        }
        out.write(buffer, 0, read)
        remaining -= read
      }
      out.flush()
    } catch (Exception ignored) {
      // Client aborted range request (seek or tab close)
    } finally {
      try { raf.close() } catch (ignored) {}
    }
    return null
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

  String getContentTypeForFile(String fileName) {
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
