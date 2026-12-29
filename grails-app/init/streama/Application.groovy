package streama

import grails.boot.GrailsApp
import grails.boot.config.GrailsAutoConfiguration
import org.springframework.boot.web.servlet.FilterRegistrationBean
import org.springframework.context.EnvironmentAware
import org.springframework.context.annotation.Bean
import org.springframework.core.Ordered
import org.springframework.core.env.ConfigurableEnvironment
import org.springframework.core.env.Environment
import org.springframework.web.filter.OncePerRequestFilter

import javax.servlet.FilterChain
import javax.servlet.ServletException
import javax.servlet.http.HttpServletRequest
import javax.servlet.http.HttpServletRequestWrapper
import javax.servlet.http.HttpServletResponse

class Application extends GrailsAutoConfiguration implements EnvironmentAware {
  static void main(String[] args) {
    GrailsApp.run(Application, args)
  }

  @Override
  void setEnvironment(Environment environment) {
    RememberMeKey.apply((ConfigurableEnvironment) environment)
  }

  /**
   * Ensures reverse proxies like ngrok that send X-Forwarded-Proto: https without port 443
   * do not cause Tomcat/Grails redirects to emit https://host:80/.
   */
  @Bean
  FilterRegistrationBean httpsForwardedPortFilter() {
    FilterRegistrationBean registration = new FilterRegistrationBean(new OncePerRequestFilter() {
      @Override
      protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain filterChain)
          throws ServletException, IOException {
        String proto = request.getHeader('X-Forwarded-Proto')
        if ('https'.equalsIgnoreCase(proto) && request.getServerPort() == 80) {
          HttpServletRequest wrapped = new HttpServletRequestWrapper(request) {
            @Override
            String getScheme() { 'https' }

            @Override
            boolean isSecure() { true }

            @Override
            int getServerPort() { 443 }
          }
          filterChain.doFilter(wrapped, response)
        } else {
          filterChain.doFilter(request, response)
        }
      }
    })
    registration.order = Ordered.HIGHEST_PRECEDENCE
    return registration
  }
}
