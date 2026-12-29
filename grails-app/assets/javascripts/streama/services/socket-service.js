'use strict';

angular.module('streama').factory('socketService', function ($rootScope, contextPath, $timeout) {

  function closeSocketResources(client, subscription, socket, connected) {
    if (subscription) {
      try { subscription.unsubscribe(); } catch (e) {}
    }
    if (client && connected) {
      try { client.disconnect(); } catch (e) {}
    }
    if (socket) {
      try { socket.close(); } catch (e) {}
    }
  }

  return {
    subscription: null,
    client: null,
    socket: null,
    browserSocketUUID: null,
    connected: false,
    connectionEpoch: 0,
    activeSessionId: null,
    reconnectTimer: null,

    getUUID: function() {
      function s4() {
        return Math.floor((1 + Math.random()) * 0x10000)
          .toString(16)
          .substring(1);
      }
      return s4() + s4() + '-' + s4() + '-' + s4() + '-' +
        s4() + '-' + s4() + s4() + s4();
    },

    registerPlayerSessonListener: function (projectSessionId, onConnected) {
      var that = this;
      that.unsubscribe();

      var epoch = ++that.connectionEpoch;
      that.activeSessionId = projectSessionId;
      that.browserSocketUUID = that.getUUID();
      $rootScope.browserSocketUUID = that.browserSocketUUID;

      function openConnection(isReconnect) {
        if (that.connectionEpoch !== epoch || that.activeSessionId !== projectSessionId) {
          return;
        }
        if (that.subscription || that.client || that.socket) {
          closeSocketResources(that.client, that.subscription, that.socket, that.connected);
          that.subscription = null;
          that.client = null;
          that.socket = null;
          that.connected = false;
        }

        var urlBase = contextPath || '/';
        var socket = new SockJS(urlBase + 'stomp');
        var client = Stomp.over(socket);
        client.debug = null;
        that.socket = socket;
        that.client = client;

        client.connect({}, function() {
          if (that.connectionEpoch !== epoch || that.client !== client) {
            closeSocketResources(client, null, socket, true);
            return;
          }
          that.connected = true;
          that.subscription = client.subscribe('/topic/playerSession/' + projectSessionId, function(data) {
            if (that.connectionEpoch !== epoch || that.client !== client) {
              return;
            }
            var parsed = JSON.parse(data.body.toString());
            if (parsed && parsed.type) {
              $rootScope.$broadcast('watchPartySignal', parsed);
            } else {
              $rootScope.$broadcast('playerSession', parsed);
            }
          });
          if (onConnected) {
            onConnected(that.browserSocketUUID, isReconnect);
          }
        }, function() {
          if (that.connectionEpoch !== epoch || that.client !== client) {
            return;
          }
          that.connected = false;
          closeSocketResources(null, that.subscription, socket, false);
          that.subscription = null;
          that.client = null;
          that.socket = null;
          if (that.reconnectTimer) {
            $timeout.cancel(that.reconnectTimer);
          }
          that.reconnectTimer = $timeout(function() {
            that.reconnectTimer = null;
            openConnection(true);
          }, 2000);
        });
      }

      openConnection(false);
    },

    unsubscribe: function () {
      this.connectionEpoch += 1;
      this.activeSessionId = null;
      if (this.reconnectTimer) {
        $timeout.cancel(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      closeSocketResources(this.client, this.subscription, this.socket, this.connected);
      this.subscription = null;
      this.client = null;
      this.socket = null;
      this.connected = false;
      this.browserSocketUUID = null;
      $rootScope.browserSocketUUID = null;
    }
  };
});
