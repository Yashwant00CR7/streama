// Video and voice call beside the movie. It has its own connection, so trouble with a camera
// or a call never touches the movie link; only its setup messages use the control channel.
// Each phone says whether it is "in" the call. Media flows only once both have chosen to be.
const VIDEO_BPS = 350_000;
const TIGHT_BPS = 80_000; // while the movie is short of data
const AUDIO_BPS = 32_000;

const AUDIO = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
const VIDEO = {
  facingMode: 'user', width: { ideal: 480 }, height: { ideal: 360 }, frameRate: { ideal: 20, max: 24 },
};
const OUT = { in: false, mic: false, cam: false };

export class Call extends EventTarget {
  constructor(role, peer) {
    super();
    this.role = role;
    this.peer = peer;
    this.mine = { ...OUT };
    this.theirs = { ...OUT };
    this.tracks = {}; // this phone's live audio and video tracks
    this.remote = new MediaStream();
    this.gen = 0;
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  change() { this.emit('change'); }

  get ringing() { return this.theirs.in && !this.mine.in && !this.asking; }
  get connected() { return this.pc?.connectionState === 'connected'; }

  // ---- what the person taps ----

  async join(camera = true) {
    if (this.mine.in || this.asking) return;
    const ask = (this.asking = {});
    this.change();
    // A phone without a free camera can still talk, and one without a microphone can still be seen.
    const tries = camera ? [{ audio: AUDIO, video: VIDEO }, { audio: AUDIO }, { video: VIDEO }] : [{ audio: AUDIO }];
    let stream;
    let problem;
    for (const want of tries) {
      try { stream = await navigator.mediaDevices.getUserMedia(want); break; } catch (err) { problem ??= err; }
      if (this.asking !== ask) return;
    }
    if (this.asking !== ask) return stream?.getTracks().forEach((t) => t.stop());
    this.asking = null;
    if (!stream) {
      this.fail(problem);
      return this.change();
    }
    for (const track of stream.getTracks()) this.hold(track);
    this.mine = { in: true, mic: !!this.tracks.audio, cam: !!this.tracks.video };
    if (camera && !this.mine.cam) this.emit('note', 'Your camera isn’t available, so this is a voice call.');
    if (!this.mine.mic) this.emit('note', 'Your microphone isn’t available, so your partner can’t hear you.');
    this.publish();
    this.connect();
  }

  decline() {
    this.theirs = { ...OUT };
    this.peer.send({ t: 'call', ...OUT, no: true });
    this.change();
  }

  leave() {
    this.stop();
    this.theirs = { ...OUT }; // hanging up ends it for both, so don't wait to be told
    this.publish();
  }

  async toggle(kind) {
    const key = kind === 'audio' ? 'mic' : 'cam';
    if (!this.mine.in || this.switching) return;
    const track = this.tracks[kind];
    if (kind === 'audio' && track) {
      track.enabled = !track.enabled;
      this.mine.mic = track.enabled;
    } else if (track) {
      // Really switch the camera off, light included, instead of sending black.
      track.stop();
      delete this.tracks[kind];
      this.mine.cam = false;
    } else {
      const { tracks } = this;
      this.switching = true;
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ [kind]: kind === 'audio' ? AUDIO : VIDEO });
        if (this.tracks !== tracks) return stream.getTracks().forEach((t) => t.stop());
        this.hold(stream.getTracks()[0]);
        this.mine[key] = true;
      } catch (err) {
        this.fail(err);
      } finally {
        this.switching = false;
      }
    }
    this.apply();
    this.publish();
  }

  fail(err) {
    console.info('call media', err?.name);
    this.emit('note', err?.name === 'NotAllowedError'
      ? 'Chrome isn’t allowed to use the camera or microphone. Tap the icon beside the address, open Permissions and allow both.'
      : 'The camera or microphone isn’t available. Another app may be using it.');
  }

  hold(track) {
    const { tracks } = this;
    tracks[track.kind] = track;
    // Android can take the camera away, for example when another app opens it.
    track.addEventListener('ended', () => {
      if (tracks[track.kind] !== track) return;
      delete tracks[track.kind];
      this.mine[track.kind === 'audio' ? 'mic' : 'cam'] = false;
      this.apply();
      this.publish();
    });
  }

  // ---- messages ----

  publish() {
    this.peer.send({ t: 'call', ...this.mine });
    this.change();
  }

  linkUp() { this.publish(); }

  message(msg) {
    if (msg.t === 'rtc') return this.signal(msg);
    const was = this.theirs;
    this.theirs = { in: !!msg.in, mic: !!msg.mic, cam: !!msg.cam };
    if (!this.theirs.in) {
      if (this.mine.in && (was.in || msg.no)) {
        this.emit('note', msg.no ? 'Your partner can’t talk right now.' : 'The call ended.');
        return this.leave();
      }
      this.hangUp();
    } else if (!was.in && this.ringing) this.emit('ring');
    this.connect();
    this.change();
  }

  // Only the host offers, so the two sides can't collide.
  connect(again = false) {
    if (!this.mine.in || !this.theirs.in || !this.peer.up) return;
    if (this.role === 'guest') {
      if (again) this.peer.send({ t: 'rtc', want: true });
      return;
    }
    if (this.pc && !again && this.pc.connectionState !== 'failed') return;
    const pc = this.build(Math.max(Date.now(), this.gen + 1));
    this.lines = ['audio', 'video'].map((kind) => pc.addTransceiver(kind, { direction: 'sendrecv' }));
    this.negotiate(pc);
  }

  build(gen) {
    this.hangUp();
    this.gen = gen;
    this.pending = [];
    const pc = (this.pc = new RTCPeerConnection({
      iceServers: this.peer.ice, iceTransportPolicy: this.peer.policy, bundlePolicy: 'max-bundle',
    }));
    pc.onicecandidate = ({ candidate }) => candidate && this.peer.send({ t: 'rtc', g: gen, ice: candidate.toJSON() });
    pc.ontrack = ({ track }) => {
      for (const old of this.remote.getTracks()) if (old.kind === track.kind) this.remote.removeTrack(old);
      this.remote.addTrack(track);
      this.change();
    };
    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return;
      if (pc.connectionState === 'connected') this.limit();
      if (pc.connectionState === 'failed') setTimeout(() => { if (this.pc === pc) this.connect(true); }, 1000);
      this.change();
    };
    return pc;
  }

  async negotiate(pc) {
    try {
      await this.apply();
      await pc.setLocalDescription();
      this.peer.send({ t: 'rtc', g: this.gen, sdp: pc.localDescription.toJSON() });
    } catch (err) {
      if (this.pc === pc) console.warn('call setup failed', err);
    }
  }

  async signal({ g, sdp, ice, want }) {
    if (!this.mine.in) return;
    if (want) { if (this.role === 'host') this.connect(true); return; }
    if (this.role === 'guest' && sdp && g > this.gen) this.build(g);
    const { pc } = this;
    if (!pc || g !== this.gen) return;
    try {
      if (ice) {
        if (pc.remoteDescription) await pc.addIceCandidate(ice);
        else this.pending.push(ice);
        return;
      }
      await pc.setRemoteDescription(sdp);
      if (this.pc !== pc) return;
      for (const early of this.pending.splice(0)) await pc.addIceCandidate(early);
      if (sdp.type !== 'offer') return;
      this.lines = pc.getTransceivers();
      for (const line of this.lines) line.direction = 'sendrecv';
      await this.negotiate(pc);
    } catch (err) {
      if (this.pc === pc) console.warn('call signal failed', err);
    }
  }

  // Swapping tracks on fixed lines means turning a camera on or off needs no new setup.
  async apply() {
    if (!this.pc || !this.lines) return;
    const [audio, video] = this.lines;
    await Promise.all([
      audio.sender.replaceTrack(this.tracks.audio ?? null), video.sender.replaceTrack(this.tracks.video ?? null),
    ]).catch((err) => console.info('call track', err));
  }

  // The movie comes first: the picture shrinks when the movie is short of data.
  tight(on) {
    if (this.low === on) return;
    this.low = on;
    this.limit();
  }

  async limit() {
    if (!this.connected || !this.lines) return;
    const set = async ({ sender }, patch) => {
      const params = sender.getParameters();
      if (!params.encodings?.length) return;
      Object.assign(params.encodings[0], patch);
      await sender.setParameters(params);
    };
    try {
      await set(this.lines[0], { maxBitrate: AUDIO_BPS, priority: 'high', networkPriority: 'high' });
      await set(this.lines[1], { maxBitrate: this.low ? TIGHT_BPS : VIDEO_BPS, maxFramerate: this.low ? 8 : 20 });
    } catch (err) {
      console.info('call limits', err);
    }
  }

  hangUp() {
    const { pc } = this;
    this.pc = null;
    this.lines = null;
    for (const track of this.remote.getTracks()) this.remote.removeTrack(track);
    if (pc) {
      pc.onconnectionstatechange = null;
      pc.close();
    }
  }

  stop() {
    this.asking = null;
    for (const track of Object.values(this.tracks)) track.stop();
    this.tracks = {};
    this.mine = { ...OUT };
    this.hangUp();
  }

  // The other person is gone for good.
  reset() {
    this.stop();
    this.theirs = { ...OUT };
    this.change();
  }
}
