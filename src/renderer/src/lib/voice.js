/**
 * @file Voice chat engine of the interface, built for the lowest possible delay.
 *
 * Path of a word, from one microphone to the other speakers:
 *  1. capture at 48 kHz with the browser's echo cancellation, noise suppression and gain
 *     control, cut into 10 ms frames on the audio thread (noise gate: silence is not sent);
 *  2. Opus encoding of each 10 ms frame (WebCodecs, low-delay mode, no buffering);
 *  3. one unreliable datagram per frame on the room's encrypted P2P connection: a lost
 *     packet is skipped, never waited for;
 *  4. Opus decoding, then a per-member jitter buffer of 20 ms that only grows when the
 *     network is late, and drops audio rather than letting the delay build up.
 *
 * Packet: [version 1][sequence, 2 bytes][flags][Opus payload].
 */

import workletUrl from './voice-worklet.js?url'

const RATE = 48000
const FRAME_US = 10000
const HEADER = 4

/** Speaking indicator threshold (level of a voice after the gate). */
export const SPEAKING = 0.02

/**
 * Encoder settings, from the lowest delay to the most widely supported.
 * `lowdelay` (CELT only) avoids the look-ahead of the speech mode.
 */
const ENCODERS = [
  { codec: 'opus', sampleRate: RATE, numberOfChannels: 1, bitrate: 48000, opus: { frameDuration: FRAME_US, application: 'lowdelay', signal: 'voice', complexity: 8, useinbandfec: false, usedtx: false } },
  { codec: 'opus', sampleRate: RATE, numberOfChannels: 1, bitrate: 48000, opus: { frameDuration: FRAME_US, complexity: 8 } },
  { codec: 'opus', sampleRate: RATE, numberOfChannels: 1, bitrate: 48000 }
]

/**
 * @param {number} a Sequence number.
 * @param {number} b Sequence number.
 * @returns {boolean} True if `a` comes after `b` (16-bit numbers that wrap around).
 */
const newer = (a, b) => ((a - b) & 0xffff) !== 0 && ((a - b) & 0xffff) < 0x8000

class VoiceEngine {
  constructor () {
    this.running = false
    this.muted = false
    this.listeners = new Set()
    this.volumes = new Map() // member id -> volume chosen for that member, 0..2
    this.state = { running: false, muted: false, me: { level: 0, open: false }, peers: {}, volumes: {}, error: null }
    this.peers = new Map() // id -> { decoder, last }
    this.seq = 0
    this.ts = 0
    this.off = null
  }

  /**
   * Subscribes to state changes (levels about 10 times per second).
   *
   * @param {() => void} fn Listener.
   * @returns {() => void} Unsubscribe function.
   */
  subscribe (fn) {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  /** @returns {object} Current state: running, muted, own level, members' levels and delays, error. */
  getState () {
    return this.state
  }

  #emit (patch) {
    this.state = { ...this.state, ...patch }
    for (const fn of this.listeners) fn()
  }

  /**
   * Opens the microphone and starts sending and receiving.
   *
   * @param {string} [deviceId] Microphone to use (the system default otherwise).
   * @throws {Error} If WebCodecs/Opus is missing or the microphone cannot be opened.
   */
  async start (deviceId) {
    if (this.running) await this.stop()
    if (typeof AudioEncoder === 'undefined' || typeof AudioDecoder === 'undefined') throw new Error('unsupported')
    let config = null
    for (const c of ENCODERS) {
      if ((await AudioEncoder.isConfigSupported(c).catch(() => ({}))).supported) { config = c; break }
    }
    if (!config) throw new Error('unsupported')

    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
        sampleRate: RATE,
        latency: 0
      }
    })
    this.ctx = new AudioContext({ latencyHint: 'interactive', sampleRate: RATE })
    await this.ctx.audioWorklet.addModule(workletUrl)

    this.encoder = new AudioEncoder({ output: (chunk) => this.#send(chunk), error: (e) => this.#emit({ error: e.message }) })
    this.encoder.configure(config)

    const source = this.ctx.createMediaStreamSource(this.stream)
    this.capture = new AudioWorkletNode(this.ctx, 'wp-capture', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' })
    this.capture.port.onmessage = (e) => this.#onCapture(e.data)
    source.connect(this.capture)

    this.player = new AudioWorkletNode(this.ctx, 'wp-player', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] })
    this.player.port.onmessage = (e) => e.data.levels && this.#emit({ peers: e.data.levels })
    this.gain = this.ctx.createGain()
    this.player.connect(this.gain).connect(this.ctx.destination)
    for (const [id, gain] of this.volumes) this.player.port.postMessage({ id, gain })

    this.off = window.api.on('voice', (m) => this.#receive(m))
    this.running = true
    this.#emit({ running: true, error: null })
  }

  /** Stops everything and releases the microphone. */
  async stop () {
    this.running = false
    this.off?.()
    this.off = null
    this.stream?.getTracks().forEach((t) => t.stop())
    for (const p of this.peers.values()) { try { p.decoder.close() } catch {} }
    this.peers.clear()
    try { this.encoder?.close() } catch {}
    await this.ctx?.close().catch(() => {})
    this.ctx = this.encoder = this.capture = this.player = this.stream = null
    this.#emit({ running: false, me: { level: 0, open: false }, peers: {} })
  }

  /**
   * @param {boolean} muted True to stop sending the microphone.
   */
  setMuted (muted) {
    this.muted = !!muted
    this.#emit({ muted: this.muted })
  }

  /**
   * @param {number} v Output volume, from 0 to 2.
   */
  setVolume (v) {
    if (this.gain) this.gain.gain.setTargetAtTime(Math.max(0, Math.min(2, v)), this.ctx.currentTime, 0.02)
  }

  /**
   * Volume of one member only (1 = normal, 0 = silenced on this computer only).
   *
   * @param {string} id Member id.
   * @param {number} v Volume, from 0 to 2.
   */
  setPeerVolume (id, v) {
    const gain = Math.max(0, Math.min(2, Number(v) || 0))
    if (this.volumes.get(id) === gain) return
    this.volumes.set(id, gain)
    this.player?.port.postMessage({ id, gain })
    this.#emit({ volumes: Object.fromEntries(this.volumes) })
  }

  /**
   * @param {string} id Member id.
   * @returns {number} Volume chosen for that member (1 by default).
   */
  peerVolume (id) {
    return this.volumes.get(id) ?? 1
  }

  /**
   * A frame or a level from the microphone worklet.
   *
   * @param {{ pcm?: Float32Array, level?: number, open?: boolean }} d Message.
   */
  #onCapture (d) {
    if (d.level !== undefined) return this.#emit({ me: { level: this.muted ? 0 : d.level, open: !this.muted && d.open } })
    if (this.muted || !this.encoder || this.encoder.state !== 'configured') return
    // Never let the encoder queue up: a stalled encoder would add delay
    if (this.encoder.encodeQueueSize > 2) return
    const frame = new AudioData({ format: 'f32', sampleRate: RATE, numberOfFrames: d.pcm.length, numberOfChannels: 1, timestamp: this.ts, data: d.pcm })
    this.ts += FRAME_US
    this.encoder.encode(frame)
    frame.close()
  }

  /**
   * Sends an encoded frame.
   *
   * @param {EncodedAudioChunk} chunk Opus packet.
   */
  #send (chunk) {
    const packet = new Uint8Array(HEADER + chunk.byteLength)
    packet[0] = 1
    packet[1] = (this.seq >> 8) & 0xff
    packet[2] = this.seq & 0xff
    packet[3] = 0
    chunk.copyTo(packet.subarray(HEADER))
    this.seq = (this.seq + 1) & 0xffff
    window.api.voice.send(packet)
  }

  /**
   * A packet (or a departure) from a member.
   *
   * @param {{ id: string, data?: Uint8Array, left?: boolean }} m Message from the main process.
   */
  #receive (m) {
    if (!this.running) return
    if (m.left) {
      const p = this.peers.get(m.id)
      try { p?.decoder.close() } catch {}
      this.peers.delete(m.id)
      this.player?.port.postMessage({ id: m.id, remove: true })
      return
    }
    const data = m.data instanceof Uint8Array ? m.data : new Uint8Array(m.data)
    if (data.length <= HEADER || data[0] !== 1) return
    const seq = (data[1] << 8) | data[2]
    let p = this.peers.get(m.id)
    if (!p) {
      const decoder = new AudioDecoder({
        output: (audio) => {
          const pcm = new Float32Array(audio.numberOfFrames)
          audio.copyTo(pcm, { planeIndex: 0, format: 'f32-planar' })
          audio.close()
          this.player?.port.postMessage({ id: m.id, pcm }, [pcm.buffer])
        },
        error: () => {}
      })
      decoder.configure({ codec: 'opus', sampleRate: RATE, numberOfChannels: 1 })
      p = { decoder, last: null }
      this.peers.set(m.id, p)
    }
    // A late packet is useless: its moment has passed
    if (p.last !== null && !newer(seq, p.last)) return
    p.last = seq
    if (p.decoder.state !== 'configured') return
    p.decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: seq * FRAME_US, data: data.subarray(HEADER) }))
  }
}

/** The voice engine of the app (one microphone, one room at a time). */
export const voice = new VoiceEngine()
