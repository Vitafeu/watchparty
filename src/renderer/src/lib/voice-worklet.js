/**
 * @file Audio worklets of the voice chat, run on the audio thread.
 *
 * - `wp-capture`: cuts the microphone into 10 ms frames (480 samples at 48 kHz) and opens
 *   a noise gate when someone speaks, so that silence is never sent.
 * - `wp-player`: one small jitter buffer per member, mixed into the output. It starts with
 *   20 ms of margin, grows only when packets arrive late (at most 100 ms), shrinks back
 *   when the network is calm, and drops audio when it lags behind: the delay never builds up.
 */

/* global sampleRate, currentFrame, AudioWorkletProcessor, registerProcessor */

const FRAME = 480 // 10 ms at 48 kHz

class Capture extends AudioWorkletProcessor {
  constructor () {
    super()
    this.buf = new Float32Array(FRAME)
    this.fill = 0
    this.prev = null // last closed frame, sent first when the gate opens (no clipped onset)
    this.hang = 0 // frames left before the gate closes
    this.levelEvery = 0
    this.threshold = 0.009 // about -41 dBFS, after the browser's noise suppression
    this.port.onmessage = (e) => {
      if (typeof e.data?.threshold === 'number') this.threshold = e.data.threshold
    }
  }

  process (inputs) {
    const input = inputs[0]?.[0]
    if (!input) return true
    let i = 0
    while (i < input.length) {
      const n = Math.min(input.length - i, FRAME - this.fill)
      this.buf.set(input.subarray(i, i + n), this.fill)
      this.fill += n
      i += n
      if (this.fill === FRAME) {
        this.#frame()
        this.fill = 0
      }
    }
    return true
  }

  #frame () {
    let sum = 0
    for (let i = 0; i < FRAME; i++) sum += this.buf[i] * this.buf[i]
    const level = Math.sqrt(sum / FRAME)
    if (level > this.threshold) this.hang = 30 // stays open 300 ms after the last word
    else if (this.hang > 0) this.hang--
    const open = this.hang > 0
    const pcm = this.buf.slice()
    if (open) {
      const frames = this.prev ? [this.prev, pcm] : [pcm]
      this.prev = null
      for (const f of frames) this.port.postMessage({ pcm: f }, [f.buffer])
    } else {
      this.prev = pcm
    }
    if (++this.levelEvery >= 5) {
      this.levelEvery = 0
      this.port.postMessage({ level, open })
    }
  }
}

const MIN_TARGET = 2 * FRAME // 20 ms
const MAX_TARGET = 10 * FRAME // 100 ms

class Player extends AudioWorkletProcessor {
  constructor () {
    super()
    this.peers = new Map() // id -> { queue: Float32Array[], offset, size, buffering, target, calm, level }
    this.levelEvery = 0
    this.gains = new Map() // id -> volume chosen for that member (1 by default)
    this.port.onmessage = (e) => {
      const { id, pcm, remove, gain } = e.data
      if (gain !== undefined) return this.gains.set(id, gain)
      if (remove) return this.peers.delete(id)
      let p = this.peers.get(id)
      if (!p) {
        p = { queue: [], offset: 0, size: 0, buffering: true, target: MIN_TARGET, calm: 0, level: 0, dryAt: null }
        this.peers.set(id, p)
      }
      // The buffer ran dry and the next packet came shortly after: that was network
      // jitter (not the end of a sentence), so keep 10 ms more margin from now on
      if (p.dryAt !== null) {
        if (currentFrame - p.dryAt < 0.06 * sampleRate) p.target = Math.min(MAX_TARGET, p.target + FRAME)
        p.dryAt = null
      }
      p.queue.push(pcm)
      p.size += pcm.length
      // Too far behind (after a burst): drop the oldest audio to stay close to real time
      while (p.size - p.offset > p.target + 3 * FRAME && p.queue.length > 1) {
        p.size -= p.queue[0].length
        p.queue.shift()
        p.offset = 0
      }
    }
  }

  process (_inputs, outputs) {
    const out = outputs[0][0]
    out.fill(0)
    for (const [id, p] of this.peers) {
      const g = this.gains.get(id) ?? 1
      const avail = p.size - p.offset
      if (p.buffering) {
        if (avail < p.target) continue
        p.buffering = false
      }
      let sum = 0
      let w = 0
      while (w < out.length && p.queue.length) {
        const head = p.queue[0]
        const n = Math.min(out.length - w, head.length - p.offset)
        for (let k = 0; k < n; k++) {
          const v = head[p.offset + k]
          out[w + k] += v * g
          sum += v * v
        }
        w += n
        p.offset += n
        if (p.offset === head.length) {
          p.queue.shift()
          p.size -= head.length
          p.offset = 0
        }
      }
      if (w < out.length) {
        // Ran dry: either the member stopped talking, or the network is late (decided
        // when the next packet arrives). Refill the margin before playing again.
        if (p.queue.length === 0 && p.size === 0) {
          p.buffering = true
          p.dryAt = currentFrame
          p.calm = 0
        }
      } else if (++p.calm > 1500 && p.target > MIN_TARGET) {
        // About 4 s without trouble: take back 10 ms of margin
        p.target -= FRAME
        p.calm = 0
      }
      p.level = Math.max(p.level * 0.85, Math.sqrt(sum / out.length))
    }
    // Soft limit: several voices at once never clip harshly
    for (let k = 0; k < out.length; k++) out[k] = Math.tanh(out[k])
    if (++this.levelEvery >= 37) { // about 10 times per second
      this.levelEvery = 0
      const levels = {}
      for (const [id, p] of this.peers) levels[id] = { level: p.level, delay: Math.round(((p.size - p.offset) / sampleRate) * 1000) }
      this.port.postMessage({ levels })
    }
    return true
  }
}

registerProcessor('wp-capture', Capture)
registerProcessor('wp-player', Player)
