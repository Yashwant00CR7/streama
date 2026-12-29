// Direct phone-to-phone link. One control channel plus several parallel data lanes:
// each lane has its own congestion control, so one lost packet on mobile data
// slows a single lane instead of the whole movie.
export const LANES = 12;
const DEAD_MS = 8000;
const CONNECT_MS = 12000;

export class Peer extends EventTarget {
  constructor(role, signal) {
    super();
    this.role = role;
    this.signal = signal;
    this.ice = [];
    this.gen = 0;
    this.lanes = [];
    this.up = false;
    this.policy = 'all';
    this.watch = setInterval(() => this.check(), 1000);
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  // Host only: throw away any old link and offer a new one.
  start() {
    this.build(Math.max(Date.now(), this.gen + 1));
    this.lanes.forEach(async (lane, l) => {
      try {
        await lane.pc.setLocalDescription();
        this.signal({ g: lane.gen, l, sdp: lane.pc.localDescription.toJSON() });
      } catch (err) {
        console.warn('offer failed', err);
      }
    });
  }

  build(gen) {
    this.teardown();
    this.gen = gen;
    this.began = Date.now();
    this.lanes = Array.from({ length: LANES }, (_, l) => {
      const pc = new RTCPeerConnection({ iceServers: this.ice, iceTransportPolicy: this.policy });
      const lane = { pc, gen, pending: [] };
      pc.onicecandidate = ({ candidate }) => candidate && this.signal({ g: gen, l, ice: candidate.toJSON() });
      pc.onconnectionstatechange = () => {
        // Losing a side lane only costs speed. The first lane carries the controls.
        if (this.gen !== gen || pc.connectionState !== 'failed') return;
        if (l === 0) this.drop();
        else pc.close();
      };
      lane.data = pc.createDataChannel('data', { negotiated: true, id: 1, ordered: true });
      lane.data.binaryType = 'arraybuffer';
      lane.data.bufferedAmountLowThreshold = 32 * 1024;
      lane.data.onbufferedamountlow = () => this.emit('drain');
      lane.data.onopen = () => this.emit('drain');
      lane.data.onmessage = ({ data }) => { this.heard = Date.now(); this.emit('data', data); };
      if (l === 0) {
        this.ctl = pc.createDataChannel('ctl', { negotiated: true, id: 0, ordered: true, priority: 'high' });
        this.ctl.onopen = () => {
          if (this.gen !== gen) return;
          this.up = true;
          this.heard = Date.now();
          this.emit('up');
        };
        this.ctl.onmessage = ({ data }) => { this.heard = Date.now(); this.emit('ctl', JSON.parse(data)); };
        this.ctl.onclose = () => { if (this.gen === gen) this.drop(); };
      }
      return lane;
    });
  }

  async onSignal(d) {
    try {
      if (d.want !== undefined) {
        // The guest has no link. Ignore it only if a newer attempt has just begun.
        const underway = !this.up && this.lanes.length && d.want < this.gen && Date.now() - this.began < 2000;
        if (this.role === 'host' && !underway) this.start();
        return;
      }
      if (this.role === 'guest' && d.g > this.gen) this.build(d.g);
      if (d.g !== this.gen) return;
      const lane = this.lanes[d.l];
      if (!lane) return;
      if (d.sdp) {
        await lane.pc.setRemoteDescription(d.sdp);
        lane.remote = true;
        for (const ice of lane.pending.splice(0)) await lane.pc.addIceCandidate(ice);
        if (d.sdp.type === 'offer') {
          await lane.pc.setLocalDescription();
          this.signal({ g: d.g, l: d.l, sdp: lane.pc.localDescription.toJSON() });
        }
      } else if (d.ice) {
        if (lane.remote) await lane.pc.addIceCandidate(d.ice);
        else lane.pending.push(d.ice);
      }
    } catch (err) {
      if (d.g === this.gen) console.warn('signal failed', err);
    }
  }

  check() {
    const now = Date.now();
    if (this.up && now - this.heard > DEAD_MS) this.drop();
    else if (!this.up && this.lanes.length && now - this.began > CONNECT_MS) this.drop();
  }

  send(msg) {
    if (!this.up || this.ctl.readyState !== 'open') return false;
    this.ctl.send(JSON.stringify(msg));
    return true;
  }

  // The open lane with the least waiting to be sent.
  idleLane() {
    let best = null;
    for (const { data } of this.lanes) {
      if (data.readyState === 'open' && (!best || data.bufferedAmount < best.bufferedAmount)) best = data;
    }
    return best;
  }

  drop() {
    if (!this.lanes.length) return;
    this.teardown();
    this.emit('down');
  }

  teardown() {
    const lanes = this.lanes;
    this.lanes = [];
    this.up = false;
    for (const { pc } of lanes) {
      pc.onconnectionstatechange = null;
      pc.close();
    }
  }

  async path() {
    const pc = this.lanes[0]?.pc;
    if (!pc) return null;
    const stats = [...(await pc.getStats()).values()];
    const pair = stats.find((s) => s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded');
    if (!pair) return null;
    const kind = (id) => stats.find((s) => s.id === id)?.candidateType;
    return {
      relay: [kind(pair.localCandidateId), kind(pair.remoteCandidateId)].includes('relay'),
      rtt: pair.currentRoundTripTime,
    };
  }

  close() {
    clearInterval(this.watch);
    this.teardown();
  }
}
