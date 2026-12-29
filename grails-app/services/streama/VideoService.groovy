package streama

import grails.transaction.Transactional
import grails.web.servlet.mvc.GrailsParameterMap

import java.nio.file.Files
import java.nio.file.Paths

import static org.springframework.http.HttpStatus.NOT_ACCEPTABLE

@Transactional
class VideoService {

  def fileService
  def uploadService
  def grailsApplication
  def settingsService
  def transcodingService
  def ffmpegService

  def deleteVideoAndAssociations(Video video) {
    video.setDeleted(true)
    ViewingStatus.findAllByVideo(video)*.delete(flush: true)
    video.files?.each{ fileService.fullyRemoveFile(it) }
    video.save failOnError: true, flush: true
  }


  static Map listContinueWatching(User currentUser, Profile profile, GrailsParameterMap params) {
    def max = params.int('max', 50)
    def offset = params.int('offset', 0)
    String sort = params.sort
    String order = params.order
    def continueWatchingQuery = ViewingStatus.where {
      eq("user", currentUser)
      eq("profile", profile)
      eq("isActive", true)
      video {
        isNotEmpty("files")
        ne("deleted", true)
      }
//      eq("completed", false)
    }

    def viewingStatusList = continueWatchingQuery.list(max : max, offset: offset, sort: sort, order: order)
    def totalCount = continueWatchingQuery.count()
    return [total: totalCount, list: viewingStatusList]
  }


  @Transactional
  def addLocalFile(Video videoInstance, params){
    def result = [:]

    // The local path is configured?
    if (!uploadService.localPath) {
      result.message = "The Local Video Files setting is not configured."
      result.error = true
      result.statusCode = NOT_ACCEPTABLE.value
      return result
    }

    // The local path is configured?
    if (!params.localFile) {
      result.message = "No LocalFile has been submitted for this request."
      result.error = true
      result.statusCode = NOT_ACCEPTABLE.value
      return result
    }

    // Check that the given file path is contained in the local files directory
    if (!PathHelper.isInside(params.localFile, [uploadService.localPath])) {
      result.message = "The video file must be contained in the Local Video Files setting."
      result.error = true
      result.statusCode = NOT_ACCEPTABLE.value
      return result
    }
    def givenPath = Paths.get(params.localFile).toAbsolutePath()

    // Create the file in database
    File file = File.findOrCreateByLocalFile(params.localFile)
    file.localFile = params.localFile
    file.originalFilename = givenPath.getFileName().toString()
    file.contentType = Files.probeContentType(givenPath)
    file.size = Files.size(givenPath)
    def extensionIndex = params.localFile.lastIndexOf('.')
    file.extension = params.localFile[extensionIndex..-1].toLowerCase();

	// Subtitle label guessing (by Norwelian)
	if(settingsService.getValueForName('guess_subtitle_label')){
	    def regexConfig = grailsApplication.config.streama?.regex
		def subtitleNameRegex = regexConfig?.subtitles
	    def matcher = file.localFile =~ subtitleNameRegex
		if (matcher.getCount()) {
			file.subtitleLabel = matcher[0][1].toUpperCase()
		}
	}

    file.isDefault = haveSetByDefault (videoInstance, file)


    file.save(failOnError: true, flush: true)
    videoInstance.addToFiles(file)
    videoInstance.save(failOnError: true, flush: true)

    // Probe audio codec if this is a video file and transcoding is available
    if (fileService.allowedVideoFormats.contains(file.extension)) {
      probeFileAudioCodec(file)
      generatePosterThumbnail(videoInstance, file, false)
    }

    return file
  }

  /**
   * Builds a clean human-readable title from a raw video filename.
   */
  static String deriveTitleFromFilename(String filename) {
    if (!filename) return 'Untitled Movie'
    int slashIdx = Math.max(filename.lastIndexOf('/'), filename.lastIndexOf('\\'))
    String base = slashIdx >= 0 ? filename.substring(slashIdx + 1) : filename
    int dotIdx = base.lastIndexOf('.')
    if (dotIdx > 0) {
      base = base.substring(0, dotIdx)
    }
    base = base.replace('_', ' ')
               .replaceAll(/\.(?=[A-Za-z0-9]{2,})/, ' ')
               .replaceAll(/\s+/, ' ')
               .trim()
    return base ?: 'Untitled Movie'
  }

  /**
   * Extracts a thumbnail frame from the given (or default) video file and attaches it
   * as poster_image on GenericVideo / Movie when missing (or overwrite == true).
   */
  File generatePosterThumbnail(Video videoInstance, File sourceFile = null, boolean overwrite = false, Double seekFraction = null) {
    if (!videoInstance || !videoInstance.hasProperty('poster_image')) {
      return null
    }
    if (videoInstance.poster_image && !overwrite) {
      return videoInstance.poster_image
    }

    File vidFile = sourceFile ?: videoInstance.defaultVideoFile ?: videoInstance.videoFiles?.find { true }
    if (!vidFile || !fileService.allowedVideoFormats.contains(vidFile.extension?.toLowerCase())) {
      return null
    }

    try {
      String videoPath = uploadService.getPath(vidFile)
      if (!videoPath) {
        return null
      }
      byte[] jpegBytes = ffmpegService?.extractThumbnailBytes(videoPath, seekFraction)
      if (!jpegBytes) {
        return null
      }

      File posterFile = uploadService.handleUpload(jpegBytes, [
        name: "thumb_${videoInstance.id ?: System.currentTimeMillis()}.jpg",
        contentType: 'image/jpeg',
        isPublic: 'true'
      ])
      if (posterFile) {
        videoInstance.poster_image = posterFile
        videoInstance.save(flush: true, failOnError: true)
      }
      return posterFile
    } catch (Exception e) {
      log.warn("Could not generate thumbnail for video ${videoInstance?.id}: ${e.message}")
      return null
    }
  }

  /**
   * Probe a file's audio codec and update its transcoding status
   */
  def probeFileAudioCodec(File file) {
    try {
      if (transcodingService) {
        transcodingService.probeAndUpdateFile(file)
      }
    } catch (Exception e) {
      log.warn("Failed to probe audio codec for file ${file.id}: ${e.message}")
    }
  }

  def haveSetByDefault(Video videoInstance, File file){
    isFirstFile(videoInstance, file) || isFirstSubtitle(videoInstance, file)
  }

  def isFirstSubtitle(Video videoInstance, File file){
    videoInstance.getSubtitles().isEmpty() && fileService.allowedSubtitleFormats.contains(file.extension)
  }

  def isFirstFile(Video videoInstance, File file){
    videoInstance.videoFiles.isEmpty() && fileService.allowedVideoFormats.contains(file.extension)
  }


  def listMovies(GrailsParameterMap params, Map options){
    Profile currentProfile = User.getProfileFromRequest()
    Integer max = params.int('max', 50)
    Integer offset = params.int('offset', 0)
    String sort = params.sort
    String order = params.order
    Long genreId = params.long('genreId')
    List<Long> genreList = params.list('genre')*.toLong() ?: []

    if(currentProfile?.isChild){
      genreList += Genre.findAllByNameInList(['Kids', 'Family'])*.id
    }

    def movieQuery = Movie.where {
      deleted != true
      if(!options.includeEmpty){
        isNotEmpty("files")
      }
      if(params.title){
        title =~ "%${params.title}%"
      }
      if(genreId){
        genre{
          id == genreId
        }
      }

      if(genreList){
        genre{
          id in genreList
        }
      }
    }
    def movies =  movieQuery.list(max: max, offset: offset, sort: sort, order: order)
    def totalMovieCount = movieQuery.count()

    def result = [total: totalMovieCount, list: movies]

    return result
  }


  def listShows(GrailsParameterMap params, Map options){
    Profile currentProfile = User.getProfileFromRequest()
    def max = params.int('max', 50)
    def offset = params.int('offset', 0)
    def sort = params.sort
    def order = params.order
    def genreId = params.long('genreId')
    def genreList = params.list('genre')*.toLong() ?: []

    if(currentProfile?.isChild){
      genreList += Genre.findAllByNameInList(['Kids', 'Family'])*.id
    }

    def tvShowQuery = TvShow.where{
      def tv1 = TvShow
      deleted != true

      if(!options.includeEmpty) {
        exists Episode.where {
          def ep = Episode
          def tv2 = show
          tv1.id == tv2.id
          isNotEmpty("files")
        }.id()
      }

      if(params.name){
        name =~ "%${params.name}%"
      }

      if(genreId){
        genre{
          id == genreId
        }
      }

      if(genreList){
        genre{
          id in genreList
        }
      }
    }

    def tvShows = tvShowQuery.list(max: max, offset: offset, sort: sort, order: order)
    def totalTvShowsCount = tvShowQuery.count()

    def result = [total: totalTvShowsCount, list: tvShows]

    return result
  }


}
