/**
 * sync.js — Cross-device session sync
 *
 * Priority order:
 *   1. ntfy.sh   WebSocket  wss://ntfy.sh/{topic}/ws    ← port 443, NEVER blocked
 *   2. EMQX      MQTT       wss://broker.emqx.io:8084    ← port 8084
 *   3. HiveMQ    MQTT       wss://broker.hivemq.com:8884  ← port 8884
 *   4. localStorage  (same device only — for testing)
 *
 * ntfy.sh uses the same port as all HTTPS websites (443), so no firewall
 * or mobile carrier can block it. No account or library needed.
 *
 * TIMER ACCURACY:
 *   signalStart(startWallTime) broadcasts Date.now() from the start camera.
 *   Finish camera computes elapsedMs = Date.now() - startWallTime, so both
 *   cameras show the same time regardless of MQTT/network delivery delay.
 */

const NTFY_BASE  = 'https://ntfy.sh';
const NTFY_TOPIC_PREFIX = 'st5-';  // short prefix; v5 avoids stale retained messages

class SyncManager {
  constructor(sessionId, cbs = {}) {
    this.sessionId      = sessionId;
    this._ntfyTopic     = NTFY_TOPIC_PREFIX + sessionId;
    this._mqttTopic     = 'sprint-v5/' + sessionId;
    this.onStarted      = cbs.onStarted      || function(){};
    this.onFinished     = cbs.onFinished     || function(){};
    this.onModeChange   = cbs.onModeChange   || function(){};
    this.onStatusChange = cbs.onStatusChange || function(){};
    this.onError        = cbs.onError        || function(){};
    this._mode     = 'none';
    this._ntfyWs   = null;
    this._mqttClient = null;
    this._pollIv   = null;
  }

  // ── Public API ────────────────────────────────────────────────────────

  async connect() {

    // ── 1. ntfy.sh WebSocket (port 443 — works on ALL networks) ──────────
    this.onStatusChange('Connecting (1/3) — ntfy.sh…');
    try {
      await this._ntfyConnect();
      this._mode = 'ntfy';
      this.onModeChange('ntfy', 'ntfy.sh');
      this.onStatusChange('Connected via ntfy.sh ✓');
      console.log('[Sync] ✅ ntfy.sh WebSocket connected');
      return 'ntfy';
    } catch (e) {
      console.warn('[Sync] ntfy.sh failed:', e.message);
    }

    // ── 2 & 3. MQTT brokers (fallback) ───────────────────────────────────
    const brokers = [
      { url: 'wss://broker.emqx.io:8084/mqtt',   name: 'EMQX'   },
      { url: 'wss://broker.hivemq.com:8884/mqtt', name: 'HiveMQ' },
    ];

    if (typeof mqtt !== 'undefined') {
      for (let i = 0; i < brokers.length; i++) {
        const b = brokers[i];
        this.onStatusChange('Connecting (' + (i + 2) + '/3) — ' + b.name + '…');
        console.log('[Sync] Trying MQTT broker:', b.name);
        try {
          await this._mqttConnect(b.url, b.name);
          this._mode = 'mqtt';
          this.onModeChange('mqtt', b.name);
          this.onStatusChange('Connected via ' + b.name + ' ✓');
          console.log('[Sync] ✅ MQTT connected via', b.name);
          return 'mqtt';
        } catch (e) {
          console.warn('[Sync] ' + b.name + ' failed:', e.message);
          try { this._mqttClient?.end(true); } catch {}
          this._mqttClient = null;
        }
      }
    } else {
      console.warn('[Sync] mqtt.js not loaded, skipping MQTT');
    }

    // ── 4. localStorage fallback ──────────────────────────────────────────
    console.warn('[Sync] ⚠️ All methods failed — localStorage only (same device)');
    this._mode = 'local';
    this.onModeChange('local', '');
    this.onStatusChange('No sync — same device only ⚠️');
    this._startLocalPoll();
    this.onError('local');
    return 'local';
  }

  disconnect() {
    try { this._ntfyWs?.close();       } catch {}
    try { this._mqttClient?.end(true); } catch {}
    if (this._pollIv) { clearInterval(this._pollIv); this._pollIv = null; }
    this._ntfyWs = null; this._mqttClient = null;
  }

  async signalStart(startWallTime) {
    await this._pub({ status: 'started', startTime: startWallTime });
  }

  async signalFinish(elapsedMs) {
    await this._pub({ status: 'finished', elapsedMs: elapsedMs });
  }

  async resetToWaiting() {
    await this._pub({ status: 'waiting' });
  }

  async createSession() {
    await this._pub({ status: 'waiting', created: Date.now() });
  }

  // ── ntfy.sh WebSocket ─────────────────────────────────────────────────

  _ntfyConnect() {
    var self = this;
    return new Promise(function(resolve, reject) {
      var wsUrl = 'wss://ntfy.sh/' + self._ntfyTopic + '/ws';
      console.log('[Sync] ntfy.sh WebSocket URL:', wsUrl);

      var ws;
      try {
        ws = new WebSocket(wsUrl);
      } catch (e) {
        reject(new Error('WebSocket creation failed: ' + e.message));
        return;
      }

      var settled = false;

      var timeout = setTimeout(function() {
        if (!settled) {
          settled = true;
          try { ws.close(); } catch {}
          reject(new Error('ntfy.sh timeout after 7s'));
        }
      }, 7000);

      ws.onopen = function() {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          self._ntfyWs = ws;
          resolve();
        }
      };

      ws.onerror = function() {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          try { ws.close(); } catch {}
          reject(new Error('ntfy.sh WebSocket error'));
        }
      };

      // Messages from the other phone arrive here
      ws.onmessage = function(event) {
        try {
          var wrapper = JSON.parse(event.data);
          // ntfy.sh sends keepalive pings — ignore them
          if (wrapper.event !== 'message') return;
          // Our payload is in wrapper.message as a JSON string
          var data = JSON.parse(wrapper.message);
          self._handle(data);
        } catch (e) {
          console.warn('[Sync] ntfy parse error:', e.message, event.data);
        }
      };

      // Auto-reconnect on unexpected close
      ws.onclose = function(event) {
        if (settled && self._mode === 'ntfy') {
          console.log('[Sync] ntfy.sh closed (code ' + event.code + '), reconnecting in 3s…');
          self.onModeChange('reconnecting', 'ntfy.sh');
          self.onStatusChange('ntfy.sh reconnecting…');
          setTimeout(function() { self._ntfyReconnect(); }, 3000);
        }
      };
    });
  }

  _ntfyReconnect() {
    var self = this;
    self._ntfyConnect()
      .then(function() {
        self._mode = 'ntfy';
        self.onModeChange('ntfy', 'ntfy.sh');
        self.onStatusChange('Reconnected via ntfy.sh ✓');
      })
      .catch(function() {
        // Retry indefinitely every 5s while in ntfy mode
        if (self._mode === 'ntfy' || self._mode === 'reconnecting') {
          setTimeout(function() { self._ntfyReconnect(); }, 5000);
        }
      });
  }

  // ── MQTT ──────────────────────────────────────────────────────────────

  _mqttConnect(url, brokerName) {
    var self = this;
    return new Promise(function(resolve, reject) {
      var clientId = 'st_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5);
      var client = mqtt.connect(url, {
        clientId:        clientId,
        clean:           true,
        connectTimeout:  6000,
        reconnectPeriod: 0,   // no auto-reconnect during initial connection attempt
        keepalive:       30,
      });

      var settled = false;
      var hardTimeout = setTimeout(function() {
        if (!settled) {
          settled = true;
          try { client.end(true); } catch {}
          reject(new Error(brokerName + ' hard timeout'));
        }
      }, 7000);

      client.on('connect', function() {
        client.subscribe(self._mqttTopic, { qos: 1 }, function(err) {
          clearTimeout(hardTimeout);
          if (!settled) {
            settled = true;
            if (err) { try { client.end(true); } catch {} reject(err); }
            else     { self._mqttClient = client; resolve(); }
          }
        });
      });

      client.on('error', function(err) {
        clearTimeout(hardTimeout);
        if (!settled) {
          settled = true;
          try { client.end(true); } catch {}
          reject(err);
        }
      });

      client.on('message', function(_, payload) {
        try { self._handle(JSON.parse(payload.toString())); } catch {}
      });
    });
  }

  // ── Publish ───────────────────────────────────────────────────────────

  async _pub(data) {
    var payload = JSON.stringify(data);
    console.log('[Sync] → pub:', data.status, data);

    if (this._mode === 'ntfy' && this._ntfyWs && this._ntfyWs.readyState === WebSocket.OPEN) {
      // ntfy.sh: HTTP POST (fetch) to publish
      // The WebSocket is receive-only; publishing uses HTTP
      try {
        var r = await fetch(NTFY_BASE + '/' + this._ntfyTopic, {
          method:  'POST',
          headers: { 'Content-Type': 'text/plain' },
          body:    payload
        });
        if (!r.ok) console.warn('[Sync] ntfy publish HTTP', r.status);
        return;
      } catch (e) {
        console.warn('[Sync] ntfy publish failed:', e.message);
      }
    }

    if (this._mode === 'mqtt' && this._mqttClient?.connected) {
      return new Promise(function(resolve) {
        this._mqttClient.publish(this._mqttTopic, payload, { qos: 1, retain: true }, resolve);
      }.bind(this));
    }

    // localStorage fallback
    var existing = this._getLocal();
    this._setLocal(Object.assign({}, existing, data));
  }

  // ── localStorage fallback ─────────────────────────────────────────────

  _localKey()  { return 'sprint5_' + this.sessionId; }
  _getLocal()  { try { return JSON.parse(localStorage.getItem(this._localKey())) || {}; } catch { return {}; } }
  _setLocal(d) { localStorage.setItem(this._localKey(), JSON.stringify(d)); }

  _startLocalPoll() {
    var self = this;
    var last = null;
    this._pollIv = setInterval(function() {
      var d = self._getLocal();
      if (d.status && d.status !== last) { last = d.status; self._handle(d); }
    }, 250);
  }

  // ── Message handler ───────────────────────────────────────────────────

  _handle(data) {
    if (!data || !data.status) return;
    console.log('[Sync] ← handle:', data.status, data);
    if (data.status === 'started')  this.onStarted(data.startTime || Date.now());
    if (data.status === 'finished') this.onFinished({ elapsedMs: data.elapsedMs });
  }
}

// Session ID generator — also inlined in each HTML page for instant display
function generateSessionId() {
  var chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  var id = '';
  for (var i = 0; i < 6; i++) id += chars[Math.floor(Math.random() * chars.length)];
  return id;
}

window.SyncManager       = SyncManager;
window.generateSessionId = generateSessionId;
