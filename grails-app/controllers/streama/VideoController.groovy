package streama

import grails.converters.JSON

import java.nio.file.Files
import java.nio.file.Paths

import static org.springframework.http.HttpStatus.*
import grails.transaction.Transactional

@Transactional(readOnly = true)
class VideoController {

  static responseFormats = ['json', 'xml']
  static allowedMethods = [save: "POST", delete: "DELETE"]

  def thetvdbService
  def uploadService
  def springSecurityService
  def fileService
  def videoService
  def userActivityService
  def transcodingService
  def watchPartySessionService


  def index() {
    respond Video.findAllByDeletedNotEqual(true), [status: OK]
  }

  def dash() {
    User currentUser = springSecurityService.currentUser
    def result = [:]

    def tvShows = TvShow.findAllByDeletedNotEqual(true)

    def continueWatching = ViewingStatus.withCriteria {
      eq("user", currentUser)
      video {
        isNotEmpty("files")
        ne("deleted", true)
      }
      eq("completed", false)
      order("lastUpdated", "desc")
    }
    def movies = Movie.findAllByDeletedNotEqual(true).findAll { Movie movie ->
      return (!continueWatching.find { it.video.id == movie.id } && movie.files)
    }

    result.tvShowsForDash = tvShows.findAll { tvShow ->
      return (!(continueWatching.find {
        (it.video instanceof Episode) && it.video.show?.id == tvShow?.id
      }) && tvShow.hasFiles)
    }

    JSON.use('dashMovies') {
      result.movies = JSON.parse((movies as JSON).toString())
    }

    JSON.use('dashViewingStatus') {
      result.continueWatching = JSON.parse((continueWatching as JSON).toString())
    }

    respond result
  }

  @Transactional
  def save() {

    def data = request.JSON
    Video videoInstance

    if (data == null) {
      render status: NOT_FOUND
      return
    }
    if (!data.id) {
      if (data.image) {
        data.image = thetvdbService.BASE_PATH_GRAPHICS + data.image
      }
      videoInstance = new Video()
    } else {
      videoInstance = Video.get(data.id)
    }

    videoInstance.properties = data

    videoInstance.validate()
    if (videoInstance.hasErrors()) {
      render status: NOT_ACCEPTABLE
      return
    }

    videoInstance.save flush: true
    respond videoInstance, [status: CREATED]
  }

  def show(Video videoInstance) {
    if (!videoInstance || videoInstance.deleted) {
      render status: NOT_FOUND
      return
    }

    if (!springSecurityService?.isLoggedIn() &&
        !watchPartySessionService?.isAuthorizedGuestForVideo(request, videoInstance.id)) {
      render status: UNAUTHORIZED
      return
    }

    if (springSecurityService.isLoggedIn()) {
      userActivityService.createActivityEntry(request, 'video', videoInstance)
    }

    JSON.use('player') {
      render(videoInstance as JSON)
    }
  }


  @Transactional
  def delete(Video videoInstance) {

    if (videoInstance == null) {
      render status: NOT_FOUND
      return
    }
    videoService.deleteVideoAndAssociations(videoInstance)
    render status: NO_CONTENT
  }

  @Transactional
  def uploadFile(Video videoInstance) {

    if (videoInstance == null) {
      render status: NOT_FOUND
      return
    }

    def file = uploadService.upload(request)

    if (file != null) {
      file.isDefault = videoService.haveSetByDefault(videoInstance, file)
      videoInstance.addToFiles(file)
      videoInstance.save flush: true, failOnError: true

      // Probe audio codec if this is a video file
      if (fileService.allowedVideoFormats.contains(file.extension)) {
        videoService.probeFileAudioCodec(file)
        videoService.generatePosterThumbnail(videoInstance, file, false)
      }

      respond file
    } else {
      render status: 415
    }


  }

  @Transactional
  def removeFile() {

    Video video = Video.get(params.getInt('videoId'))
    File file = File.get(params.getInt('fileId'))

    if (!video || !file) {
      render status: NOT_FOUND
      return
    }

    video.removeFromFiles(file)
    if (!videoService.isFirstSubtitle(video, file)) {
      def subtitle = video.getSubtitles().min { it.id }
      subtitle?.isDefault = true
    }
    video.save flush: true, failOnError: true

    fileService.fullyRemoveFile(file)

    respond status: OK

  }

  @Transactional
  def addFile() {
    Video video = Video.get(params.getInt('videoId'))
    File file = File.get(params.getInt('fileId'))

    if (!video || !file) {
      render status: NOT_FOUND
      return
    }

    if (video.videoFiles.size() == 0 && fileService.allowedVideoFormats.contains(file.extension)) {
      file.isDefault = true
    }
    if (videoService.isFirstSubtitle(video, file)) {
      file.isDefault = true
    }

    video.addToFiles(file)
    video.save flush: true, failOnError: true

    // Probe audio codec if this is a video file
    if (fileService.allowedVideoFormats.contains(file.extension)) {
      videoService.probeFileAudioCodec(file)
    }

    respond status: OK

  }

  @Transactional
  def refetch() {
    Episode episode = Episode.get(params.getInt('videoId'))

    if (!episode) {
      render status: NOT_FOUND
      return
    }

    bindData(episode, episode.movieDbMeta, [exclude: 'id'])
    episode.save flush: true, failOnError: true

    respond episode

  }

  // last occurrence of mp4|webm|ogg|srt|vtt
  def videoExtensionRegex = ~/(?:.(?![^a-zA-Z0-9]))(mp4|webm|ogg|srt|vtt)/

  @Transactional
  def addExternalUrl(Video videoInstance) {
    File file = File.findOrCreateByExternalLink(params.externalUrl)
    file.originalFilename = params.externalUrl
    def matcher = params.externalUrl =~ videoExtensionRegex
    if (matcher.getCount()) {
      file.extension = matcher[0][0]
    }
    if (videoInstance.videoFiles.size() == 0 && fileService.allowedVideoFormats.contains(file.extension)) {
      file.isDefault = true
    }
    if (videoService.isFirstSubtitle(videoInstance, file)) {
      file.isDefault = true
    }

    file.save()
    videoInstance.addToFiles(file)
    respond file
  }

  @Transactional
  def addLocalFile(Video videoInstance) {
    def result = videoService.addLocalFile(videoInstance, params)
    if (result instanceof Map && result.error) {
      response.setStatus(result.statusCode)
      respond result
      return
    }
    respond result
  }

  @Transactional
  def markAsUnviewed(Video videoInstance){
    ViewingStatus viewingStatus = videoInstance.getViewingStatus()
    if(!viewingStatus){
      return
    }
    viewingStatus.delete()
    render status: 200
  }

  @Transactional
  def markCompleted(Video videoInstance){
    ViewingStatus viewingStatus = videoInstance.getViewingStatus()
    if(!viewingStatus){
      return
    }
    viewingStatus.completed = true
    viewingStatus.save flush:true
    respond viewingStatus, [status: OK]
  }

  /**
   * 1-step direct native video upload: saves video file, creates GenericVideo titled from
   * filename (or custom title), probes audio codec, and extracts FFmpeg poster thumbnail.
   */
  @Transactional
  def uploadDirect() {
    def file = uploadService.upload(request)
    if (file == null) {
      render status: UNSUPPORTED_MEDIA_TYPE
      return
    }

    String customTitle = params.title?.toString()?.trim()
    String title = customTitle ?: videoService.deriveTitleFromFilename(file.originalFilename)

    GenericVideo videoInstance = new GenericVideo(title: title)
    videoInstance.save(flush: true, failOnError: true)

    file.isDefault = videoService.haveSetByDefault(videoInstance, file)
    videoInstance.addToFiles(file)
    videoInstance.save(flush: true, failOnError: true)

    if (fileService.allowedVideoFormats.contains(file.extension?.toLowerCase())) {
      videoService.probeFileAudioCodec(file)
      videoService.generatePosterThumbnail(videoInstance, file, true)
    }

    JSON.use('admin') {
      respond videoInstance, [status: CREATED]
    }
  }

  /**
   * 1-step direct local file host: creates GenericVideo from a file inside Local Video Files
   * directory, attaches it, probes audio codec, and extracts FFmpeg poster thumbnail.
   */
  @Transactional
  def addLocalDirect() {
    def body = request.JSON instanceof Map ? request.JSON : [:]
    String localFilePath = (params.localFile ?: body.localFile)?.toString()
    String customTitle = (params.title ?: body.title)?.toString()?.trim()

    if (!uploadService.localPath || !localFilePath || !PathHelper.isInside(localFilePath, [uploadService.localPath])) {
      response.setStatus(NOT_ACCEPTABLE.value())
      respond([error: true, message: 'Invalid or unconfigured local video file path.'])
      return
    }

    java.io.File rawLocal = new java.io.File(localFilePath)
    if (!rawLocal.exists() || rawLocal.isDirectory()) {
      response.setStatus(NOT_ACCEPTABLE.value())
      respond([error: true, message: 'Selected local path is not a readable video file.'])
      return
    }

    String title = customTitle ?: videoService.deriveTitleFromFilename(rawLocal.name)
    GenericVideo videoInstance = new GenericVideo(title: title)
    videoInstance.save(flush: true, failOnError: true)

    def result = videoService.addLocalFile(videoInstance, [localFile: localFilePath])
    if (result instanceof Map && result.error) {
      videoInstance.delete(flush: true)
      response.setStatus(result.statusCode ?: NOT_ACCEPTABLE.value())
      respond result
      return
    }

    videoInstance.refresh()
    JSON.use('admin') {
      respond videoInstance, [status: CREATED]
    }
  }

  /**
   * Generates (or refreshes) the poster thumbnail directly from the video's frame via FFmpeg.
   */
  @Transactional
  def generateThumbnail() {
    def body = request.JSON instanceof Map ? request.JSON : [:]
    Long videoId = params.long('id') ?: (body.id != null ? body.id.toString().toLong() : null)
    Video videoInstance = videoId ? Video.get(videoId) : null

    if (!videoInstance || videoInstance.deleted) {
      render status: NOT_FOUND
      return
    }

    Double seekFraction = params.double('seekFraction') ?: (body.seekFraction != null ? body.seekFraction.toString().toDouble() : null)
    File poster = videoService.generatePosterThumbnail(videoInstance, null, true, seekFraction)
    if (!poster) {
      response.setStatus(UNPROCESSABLE_ENTITY.value())
      respond([error: true, message: 'Could not extract thumbnail frame from video file.'])
      return
    }

    JSON.use('admin') {
      respond videoInstance, [status: OK]
    }
  }

}
