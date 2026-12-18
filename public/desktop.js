// Native H.264 is Annex B: configure WebCodecs without an AVC description record.
export function mountDesktop(api, toast) {
  const $ = id => document.getElementById(id)
  const root = $('remote'), canvas = $('video'), message = $('screenMessage'), tip = $('screenTip')
  const connectButton = $('stream'), controlButton = $('control'), displaySelect = $('display'), qualitySelect = $('quality')
  const directButton = $('directControl')
  let directIntent = false
  const textButton = $('enterText'), rightButton = $('rightClick'), stats = $('stats'), mapCtrl = $('mapCtrl')
  const context = canvas.getContext('2d', { alpha: false, desynchronized: true })
  const webCodecs = isSecureContext && typeof VideoDecoder !== 'undefined' && typeof EncodedVideoChunk !== 'undefined'
  const mediaSource = globalThis.ManagedMediaSource || globalThis.MediaSource
  const supported = isSecureContext && (webCodecs || Boolean(mediaSource))
  const media = document.createElement('video')
  media.id = 'desktopMedia'; media.tabIndex = 0; media.hidden = true
  media.muted = media.defaultMuted = true; media.playsInline = true; media.autoplay = true
  media.disableRemotePlayback = true; media.disablePictureInPicture = true
  media.setAttribute('playsinline', ''); media.setAttribute('webkit-playsinline', '')
  media.setAttribute('aria-label', 'Mac 桌面，兼容视频模式')
  Object.assign(media.style, { maxWidth: '100%', maxHeight: '100%', width: 'auto', height: 'auto', touchAction: 'none', outline: 'none' })
  canvas.after(media)
  const help = document.createElement('p')
  help.className = 'hint'; help.id = 'remoteHelp'; help.setAttribute('aria-live', 'polite'); root.append(help)
  let host = { available: false, enabled: false, screen: false, input: false, inputEnabled: false, displays: [] }
  let socket, decoder, configuration, decoderEpoch = 0, connectionEpoch = 0
  let playback, streamMeta, decoderMode = '', useCompatibility = !webCodecs, frameDeadline = 0
  let wanted = false, connecting = false, controlling = false, started = false, hasFrame = false, waitingKey = true
  let reconnectTimer, connectTimer, attempt = 0, timestamp = 0, lastKeyRequest = -Infinity, busySince = null
  let frameCount = 0, byteCount = 0, statsAt = performance.now(), ping = null, pingToken = null, pingSentAt = 0
  let received = 0, receiptTimer, skipped = 0
  let droppedFrames = 0, connectionNote = '', pointer = { x: .5, y: .5 }, move, moveRAF = 0, wheelRAF = 0
  let wheelX = 0, wheelY = 0, touchGesture, mouseButtons = new Set(), pressedKeys = new Map(), touches = new Map()

  const visible = () => !document.hidden && !root.hidden && !$('screen').hidden && !$('shell')?.hidden
  const connected = () => socket?.readyState === WebSocket.OPEN
  const surface = () => playback ? media : canvas
  const inputAllowed = () => controlling && connected() && started && hasFrame && visible() &&
    host.enabled && host.screen && host.input && host.inputEnabled && document.activeElement === surface()
  const onSurface = (type, listener, options) => {
    canvas.addEventListener(type, listener, options); media.addEventListener(type, listener, options)
  }
  function send(value) {
    return sendDesktopCommand(socket, value)
  }
  function release() {
    send({ type: 'release' })
    pressedKeys.clear(); mouseButtons.clear(); touches.clear(); touchGesture = null
    if (moveRAF) cancelAnimationFrame(moveRAF)
    if (wheelRAF) cancelAnimationFrame(wheelRAF)
    moveRAF = wheelRAF = 0; move = null; wheelX = wheelY = 0
  }
  function setControl(value) {
    if (!value) release()
    controlling = Boolean(value && connected() && started && hasFrame && host.input && host.inputEnabled)
    render()
    if (controlling) {
      surface().focus({ preventScroll: true })
      toast('控制已开启。点击画面后可操作；离开画面会释放按键。')
    }
  }
  function reason() {
    if (!isSecureContext) return '远程桌面需要 HTTPS 连接。请使用本机显示的安全访问地址。'
    if (!supported || !context) return '当前系统没有可用的视频解码方式。iPhone 请使用 iOS 17.1 或更新版本；更新后重新打开本页。'
    if (!host.available) return 'Mac 远控服务未就绪，请在 Mac mini 上重开贾维斯。'
    if (!host.enabled) return '请先在 Mac 菜单栏的贾维斯助手中打开“允许远程查看”。'
    if (!host.screen) return 'Mac 录屏权限尚未生效，暂时无法连接画面。'
    return host.input && host.inputEnabled ? '直接控制这台 Mac，或点上方「连接桌面」仅查看。' : '目前可查看画面，键鼠控制还需要 Mac 本机授权。'
  }
  function render() {
    connectButton.textContent = wanted ? (document.hidden ? '取消连接' : '断开桌面') : '连接桌面'
    connectButton.disabled = !wanted && (!supported || !context || !host.available || !host.enabled || !host.screen)
    directButton.hidden = wanted || connectButton.disabled || !host.input || !host.inputEnabled
    controlButton.disabled = !hasFrame || !connected() || !host.input || !host.inputEnabled
    controlButton.textContent = controlling ? '停止控制' : '开启控制'
    controlButton.setAttribute('aria-pressed', String(controlling))
    controlButton.classList.toggle('danger', controlling)
    controlButton.title = !host.input || !host.inputEnabled ? '需在 Mac 本机允许键鼠控制并授予辅助功能权限' : '默认仅查看，开启后点击画面操作'
    textButton.disabled = rightButton.disabled = !controlling || !hasFrame || !connected()
    displaySelect.disabled = !host.displays?.length
    canvas.style.cursor = controlling ? 'crosshair' : 'default'
    media.style.cursor = controlling ? 'crosshair' : 'default'
    canvas.setAttribute('aria-label', controlling ? 'Mac 桌面，已开启控制，点击后使用键盘鼠标操作' : 'Mac 桌面，仅查看')
    if (!hasFrame) { canvas.hidden = true; if (!playback) media.hidden = true; tip.hidden = Boolean(playback); message.textContent = connectionNote || reason() }
    help.textContent = playback?.blocked ? '系统暂停了兼容视频。请轻点画面继续播放。'
      : !hasFrame ? (playback ? connectionNote : '') : !host.input || !host.inputEnabled
      ? '当前仅可查看。要操作 Mac，请在 Mac 菜单栏允许键鼠控制并授予辅助功能权限，再点“开启控制”。'
      : controlling ? '触屏：轻点点击，长按右键，按住后移动拖动，双指滚动；中文请用“输入文字”。'
      : '当前仅查看。点“开启控制”后再点画面，才会向 Mac 发送操作。'
  }
  function update(next = {}) {
    const before = host
    host = next.available===false ? { ...next, screen:false, input:false, enabled:false, inputEnabled:false } : { ...host, ...next }
    if(!wanted)connectionNote=''
    const displays = Array.isArray(host.displays) ? host.displays : []
    const signature = displays.map(d => `${d.id}:${d.name}:${d.width}:${d.height}`).join('|')
    if (displaySelect.dataset.displays !== signature) {
      const old = displaySelect.value
      displaySelect.replaceChildren(...displays.map(d => new Option(`${d.name} · ${d.width}×${d.height}`, String(d.id))))
      if (displays.some(d => String(d.id) === old)) displaySelect.value = old
      displaySelect.dataset.displays = signature
    }
    if (!host.input || !host.inputEnabled) { directIntent = false; setControl(false) }
    if (wanted && ((before.enabled && !host.enabled) || (before.screen && !host.screen))) {
      stop(); connectionNote = reason(); toast('Mac 已关闭远程查看或屏幕权限。')
    }
    if (connected() && wanted && !started && host.enabled && host.screen) startStream()
    render()
  }
  function closeDecoder() {
    decoderEpoch++
    playback?.close(); playback = null
    try { if (decoder && decoder.state !== 'closed') decoder.close() } catch {}
    decoder = null; configuration = null; waitingKey = true; timestamp = 0; decoderMode = ''
  }
  function clearPicture() {
    hasFrame = false; canvas.hidden = true; media.hidden = true; tip.hidden = false
    context?.clearRect(0, 0, canvas.width, canvas.height)
  }
  function firstFrame() {
    hasFrame = true; tip.hidden = true; attempt = 0; busySince = null; connectionNote = ''
    const requested = directIntent
    directIntent = false
    if (requested && document.hasFocus() && visible()) setControl(true)
    else render()
  }
  function requestKeyframe(force = false) {
    const now = performance.now()
    if ((force || now - lastKeyRequest > 400) && send({ type: 'keyframe', through: received })) lastKeyRequest = now
  }
  async function configure(meta) {
    closeDecoder()
    if (!/^avc1\.[a-f0-9]{6}$/i.test(meta.codec) || !Number.isInteger(meta.width) || !Number.isInteger(meta.height) ||
        meta.width < 2 || meta.width > 8192 || meta.height < 2 || meta.height > 8192) {
      fail('Mac 返回的视频格式无效。'); return
    }
    const epoch = decoderEpoch
    streamMeta = meta; frameDeadline = performance.now() + 10_000
    if (useCompatibility) { startCompatibility(meta, epoch); return }
    const config = { codec: meta.codec, codedWidth: meta.width, codedHeight: meta.height, optimizeForLatency: true, hardwareAcceleration: 'prefer-hardware' }
    try {
      let candidate = await VideoDecoder.isConfigSupported(config)
      if (!candidate.supported) candidate = await VideoDecoder.isConfigSupported({ ...config, hardwareAcceleration: 'no-preference' })
      if (epoch !== decoderEpoch || !wanted || !connected()) return
      if (!candidate.supported) { useCompatibility = true; startCompatibility(meta, epoch); return }
      decoderMode = 'WebCodecs'
      configuration = { ...candidate.config, fps: Math.max(1, Math.min(60, Number(meta.fps) || 30)) }
      decoder = new VideoDecoder({
        output(frame) {
          try {
            if (epoch !== decoderEpoch || !wanted || !visible()) return
            if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
              canvas.width = frame.displayWidth; canvas.height = frame.displayHeight
            }
            context.drawImage(frame, 0, 0, canvas.width, canvas.height)
            frameCount++
            if (!hasFrame) { canvas.hidden = false; firstFrame() }
          } finally { frame.close() }
        },
        error(error) {
          if (epoch !== decoderEpoch) return
          fallback(meta, error.message || 'H.264 解码失败')
        }
      })
      const { fps, ...decoderConfig } = configuration
      decoder.configure(decoderConfig)
      waitingKey = true
      // Configuration checking is asynchronous; the initial keyframe may have arrived meanwhile.
      requestKeyframe(true)
    } catch (error) { if (epoch === decoderEpoch) fallback(meta, error.message || '无法初始化视频解码器') }
  }
  function fallback(meta, cause) {
    if (useCompatibility) { fail(`兼容视频无法播放：${cause}`); return }
    useCompatibility = true
    closeDecoder(); clearPicture(); setControl(false)
    startCompatibility(meta, decoderEpoch)
  }
  function startCompatibility(meta, epoch) {
    const mime = `video/mp4; codecs="${meta.codec}"`
    if (!mediaSource?.isTypeSupported?.(mime)) {
      fail('当前系统无法解码这段 H.264 画面。iPhone 请更新至 iOS 17.1 或更新版本；也可先选择“流畅”画质重试。'); return
    }
    decoderMode = '兼容视频'; connectionNote = '正在使用兼容视频方式连接…'; render()
    try { playback = new AnnexBPlayer(media, meta, mediaSource, {
      ready() {
        if (epoch !== decoderEpoch || !wanted || !visible()) return
        media.hidden = false; canvas.hidden = true; firstFrame()
      },
      frame() { if (epoch === decoderEpoch && wanted && visible()) frameCount++ },
      keyframe() { if (epoch === decoderEpoch) requestKeyframe(true) },
      error(text) { if (epoch === decoderEpoch) fail(text) },
      blocked() {
        if (epoch === decoderEpoch) { frameDeadline = Infinity; connectionNote = '系统暂停了兼容视频。请轻点画面继续播放。'; render() }
      }
    }) } catch {
      fail('此系统无法启动兼容视频。请更新 Safari/iOS 后重新连接。'); return
    }
    render()
    requestKeyframe(true)
  }
  function decode(buffer) {
    const bytes = new Uint8Array(buffer)
    byteCount += bytes.byteLength
    if (playback && visible() && started && bytes.length > 1) { playback.push(bytes); return }
    if (!decoder || decoder.state !== 'configured' || !visible() || !started || bytes.length < 2) return
    const key = bytes[0] === 1
    if (!key && bytes[0] !== 2) return
    if (decoder.decodeQueueSize > 5) {
      droppedFrames++; waitingKey = true
      try {
        decoder.reset()
        const { fps, ...config } = configuration
        decoder.configure(config)
      } catch { fail('解码队列无法恢复，请重连。'); return }
      // A burst can fill the queue just as the last (static) frame arrives.
      // Keep a new IDR if we have one instead of waiting for more motion.
      if (!key) { requestKeyframe(); return }
    }
    if (waitingKey && !key) { droppedFrames++; requestKeyframe(); return }
    try {
      timestamp += Math.round(1e6 / configuration.fps)
      decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp, data: bytes.subarray(1) }))
      if (key) waitingKey = false
    } catch {
      waitingKey = true; droppedFrames++; requestKeyframe()
    }
  }
  function startStream() {
    if (!connected() || !wanted || !visible() || !host.enabled || !host.screen) return
    release(); setControl(false); closeDecoder(); clearPicture()
    streamMeta = null
    frameDeadline = performance.now() + 10_000
    const id = Number(displaySelect.value)
    started = send({ type: 'start', ...(Number.isFinite(id) && id > 0 ? { id } : {}), quality: qualitySelect.selectedIndex, receipts: true })
    connectionNote = '正在等待 Mac 的实时画面…'; render()
  }
  function disconnect() {
    directIntent = false
    clearTimeout(connectTimer); clearTimeout(reconnectTimer)
    clearTimeout(receiptTimer); receiptTimer = null; received = skipped = 0
    release(); controlling = false; started = false; connecting = false
    connectionEpoch++
    const old = socket; socket = null
    if (old) { old.onclose = old.onerror = old.onmessage = old.onopen = null; try { old.close(1000) } catch {} }
    closeDecoder(); clearPicture(); ping = null; pingToken = null
    render()
  }
  function stop() {
    wanted = false; busySince = null; connectionNote = ''; disconnect(); stats.textContent = ''
    dialog.open && dialog.close()
    root.classList.remove('full')
    if (document.fullscreenElement === root) document.exitFullscreen?.().catch(() => {})
  }
  function fail(text) { stop(); connectionNote = text; render(); toast(text) }
  function retry(note = '连接中断') {
    directIntent = false
    if (!wanted || !visible() || !navigator.onLine) return
    clearTimeout(reconnectTimer)
    const delay = Math.min(10_000, 750 * 2 ** Math.min(attempt++, 4))
    connectionNote = `${note}，${Math.ceil(delay / 1000)} 秒后重连…`; render()
    reconnectTimer = setTimeout(open, delay)
  }
  async function open() {
    if (!wanted || connecting || connected() || !visible()) return
    connecting = true; const epoch = ++connectionEpoch
    connectionNote = '正在连接 Mac mini…'; render()
    try {
      const { ticket } = await api('desktop')
      if (epoch !== connectionEpoch || !wanted || !visible()) return
      if (typeof ticket !== 'string' || !ticket) throw Error('无法取得连接凭证。')
      const url = new URL('./stream', location.href); url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
      const ws = socket = new WebSocket(url, ticket)
      ws.binaryType = 'arraybuffer'
      connectTimer = setTimeout(() => { if (socket === ws) ws.close() }, 12_000)
      ws.onopen = () => {
        if (socket !== ws) return
        clearTimeout(connectTimer); connecting = false; statsAt = performance.now(); frameCount = byteCount = droppedFrames = 0
        host.available = true; sendPing(); render()
      }
      ws.onmessage = event => {
        if (socket !== ws) return
        if (event.data instanceof ArrayBuffer) {
          // Acknowledge transport, not decoding. Even a frame discarded by
          // WebCodecs has left the downstream queue. Coalesce bursts on mobile.
          received++
          if (!receiptTimer) receiptTimer = setTimeout(() => {
            receiptTimer = null
            if (socket === ws) send({ type: 'received', through: received })
          }, 35)
          decode(event.data); return
        }
        let msg
        try { msg = JSON.parse(event.data) } catch { return }
        if (msg.type === 'ready') update(msg)
        else if (msg.type === 'video') void configure(msg)
        else if (msg.type === 'pong' && msg.time === pingToken) {
          ping = performance.now() - pingSentAt; pingToken = null
          if (Number.isSafeInteger(msg.dropped) && msg.dropped > 0) skipped += msg.dropped
        }
        else if (msg.type === 'error') fail(msg.message || 'Mac 无法提供画面。')
        else if (msg.type === 'stopped') {
          // Host start replaces the prior capture; only explicit local revocation ends intent.
          if (!host.enabled || !host.screen) { stop(); render() }
        }
      }
      ws.onerror = () => {}
      ws.onclose = event => {
        if (socket !== ws) return
        disconnect()
        const policy = desktopClosePolicy(event.code, busySince, performance.now())
        busySince = policy.since
        if (!policy.retry) { fail(policy.message); return }
        retry(policy.message)
      }
    } catch (error) {
      if (epoch !== connectionEpoch) return
      connecting = false
      if (error.status === 401 || error.status === 403) fail('连接授权已失效，请刷新页面重新配对。')
      else retry()
    }
  }
  function sendPing() {
    if (!connected()) return
    if (pingToken !== null && performance.now() - pingSentAt > 12_000) { socket.close(); return }
    if (pingToken !== null) return
    const time = Date.now()
    if (send({ type: 'ping', time, through: received })) { pingToken = time; pingSentAt = performance.now() }
  }
  setInterval(() => {
    if (!wanted || !connected() || !visible()) return
    if (started && ((decoder?.state === 'configured' && waitingKey) || !hasFrame)) requestKeyframe()
    if (started && !hasFrame && performance.now() > frameDeadline) {
      if (!useCompatibility && streamMeta) { fallback(streamMeta, '等待画面超时'); frameDeadline = performance.now() + 10_000 }
      else { fail('未收到可播放的画面。请检查 Mac 的屏幕录制授权及远程查看开关；若已开启，请选择流畅画质重试。'); return }
    }
    const now = performance.now(), seconds = Math.max(.01, (now - statsAt) / 1000)
    const fps = frameCount / seconds, mbps = byteCount * 8 / seconds / 1e6
    const dimensions = hasFrame ? `${playback ? media.videoWidth : canvas.width}×${playback ? media.videoHeight : canvas.height} · ` : ''
    stats.textContent = `${dimensions}${fps.toFixed(0)} fps · ${mbps.toFixed(2)} Mbps · RTT ${ping === null ? '—' : `${Math.round(ping)} ms`}${skipped ? ` · 限流 ${skipped} 帧` : ''}${droppedFrames ? ` · 解码丢 ${droppedFrames} 帧` : ''} · ${decoderMode} · ${controlling ? '可控制' : '仅查看'}`
    stats.title = 'RTT 包含网络往返和排队时间。限流表示主机为避免画面积压而跳过帧。若反复限流，请降低画质。静止桌面的绘制帧率可能为 0。'
    frameCount = byteCount = droppedFrames = skipped = 0; statsAt = now
    sendPing()
  }, 1000)

  directButton.addEventListener('click', () => {
    if (wanted || directButton.hidden || connectButton.disabled) return
    directIntent = true; wanted = true; attempt = 0; open(); render()
  })
  connectButton.addEventListener('click', () => {
    if (wanted) stop()
    else { wanted = true; attempt = 0; open() }
    render()
  })
  controlButton.addEventListener('click', () => setControl(!controlling))
  displaySelect.addEventListener('change', () => { if (wanted) startStream() })
  qualitySelect.addEventListener('change', () => { if (wanted) startStream() })
  mapCtrl.checked = !/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
  mapCtrl.addEventListener('change', release)

  function locate(event) {
    const rect = surface().getBoundingClientRect()
    return { x: Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width))),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / Math.max(1, rect.height))) }
  }
  function pointerSend(position, action, button = 0) {
    if (!inputAllowed()) return
    pointer = position
    send({ type: 'pointer', ...position, action, button })
  }
  function queueMove(position) {
    move = position
    if (!moveRAF) moveRAF = requestAnimationFrame(() => {
      moveRAF = 0
      const button = mouseButtons.has(0) ? 0 : mouseButtons.has(1) ? 1 : mouseButtons.has(2) ? 2 : 0
      if (move) pointerSend(move, 'move', button)
      move = null
    })
  }
  function queueWheel(dx, dy) {
    if (!inputAllowed()) return
    wheelX += dx; wheelY += dy
    if (!wheelRAF) wheelRAF = requestAnimationFrame(() => {
      wheelRAF = 0
      if (inputAllowed()) send({ type: 'scroll', dx: Math.max(-2000, Math.min(2000, wheelX)), dy: Math.max(-2000, Math.min(2000, wheelY)) })
      wheelX = wheelY = 0
    })
  }
  onSurface('pointerdown', event => {
    playback?.play()
    if (!controlling) return
    surface().focus({ preventScroll: true })
    if (!inputAllowed()) return
    event.preventDefault()
    try { surface().setPointerCapture(event.pointerId) } catch {}
    const pos = locate(event)
    if (event.pointerType === 'touch') {
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY })
      if (touches.size === 1) {
        touchGesture = { start: pos, position: pos, startedAt: performance.now(), multi: false, dragging: false, moved: false }
        pointerSend(pos, 'move')
      } else if (touchGesture) {
        if (touchGesture.dragging) pointerSend(touchGesture.position, 'up')
        touchGesture.multi = true; touchGesture.dragging = false
      }
      return
    }
    if (event.button > 2) return
    // Browser: 0 left, 1 middle, 2 right. Native protocol: 0 left, 1 right, 2 middle.
    const button = event.button === 2 ? 1 : event.button === 1 ? 2 : 0
    mouseButtons.add(button); pointerSend(pos, 'down', button)
  })
  onSurface('pointermove', event => {
    if (!inputAllowed()) return
    if (event.pointerType === 'touch') {
      const prior = touches.get(event.pointerId)
      if (!prior || !touchGesture) return
      const point = { x: event.clientX, y: event.clientY }
      touches.set(event.pointerId, point)
      if (touchGesture.multi) {
        if (touches.size >= 2) queueWheel((prior.x - point.x) / touches.size, (prior.y - point.y) / touches.size)
        return
      }
      const pos = locate(event), rect = surface().getBoundingClientRect()
      const distance = Math.hypot((pos.x - touchGesture.start.x) * rect.width, (pos.y - touchGesture.start.y) * rect.height)
      // Hold then move to drag. A normal swipe moves the cursor without dragging.
      if (distance > 5 && !touchGesture.moved) {
        touchGesture.moved = true
        if (performance.now() - touchGesture.startedAt > 450) {
          pointerSend(touchGesture.start, 'down'); touchGesture.dragging = true
        }
      }
      touchGesture.position = pos; queueMove(pos)
      return
    }
    queueMove(locate(event))
  })
  function pointerUp(event) {
    if (event.pointerType === 'touch') {
      if (!touches.has(event.pointerId)) return
      touches.delete(event.pointerId)
      if (touchGesture && !touchGesture.multi && inputAllowed()) {
        if (touchGesture.dragging) pointerSend(locate(event), 'up')
        else if (!touchGesture.moved) {
          const button = performance.now() - touchGesture.startedAt > 550 ? 1 : 0
          pointerSend(locate(event), 'down', button); pointerSend(locate(event), 'up', button)
        }
      }
      if (!touches.size) touchGesture = null
      return
    }
    const button = event.button === 2 ? 1 : event.button === 1 ? 2 : 0
    if (mouseButtons.has(button)) { pointerSend(locate(event), 'up', button); mouseButtons.delete(button) }
  }
  onSurface('pointerup', pointerUp)
  onSurface('pointercancel', release)
  onSurface('lostpointercapture', event => {
    if (mouseButtons.size || touches.has(event.pointerId)) release()
  })
  onSurface('contextmenu', event => event.preventDefault())
  onSurface('wheel', event => {
    if (!inputAllowed()) return
    event.preventDefault()
    const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? surface().clientHeight : 1
    queueWheel(event.deltaX * factor, event.deltaY * factor)
  }, { passive: false })
  onSurface('keydown', event => {
    if (!inputAllowed() || event.isComposing || !event.code || event.code === 'Process') return
    event.preventDefault(); event.stopPropagation()
    const code = pressedKeys.get(event.code) || (mapCtrl.checked ? event.code.replace(/^Control/, 'Meta') : event.code)
    pressedKeys.set(event.code, code)
    send({ type: 'key', code, down: true })
  })
  onSurface('keyup', event => {
    if (!inputAllowed()) return
    event.preventDefault(); event.stopPropagation()
    const code = pressedKeys.get(event.code)
    if (code) { send({ type: 'key', code, down: false }); pressedKeys.delete(event.code) }
  })
  onSurface('blur', release)
  window.addEventListener('blur', release)
  window.addEventListener('pagehide', stop)
  window.addEventListener('offline', () => {
    if (!wanted) return
    disconnect(); connectionNote = '网络已断开，恢复后自动重连。'; render()
  })
  window.addEventListener('online', () => { if (wanted && visible()) open() })
  document.addEventListener('visibilitychange', () => {
    if (!wanted) return
    if (document.hidden) { disconnect(); connectionNote = '画面已暂停，返回后重新连接。'; render() }
    else if (visible()) open()
  })
  new MutationObserver(() => { if (root.hidden) stop() }).observe(root, { attributes: true, attributeFilter: ['hidden'] })

  rightButton.addEventListener('click', () => {
    if (!controlling) return
    surface().focus({ preventScroll: true })
    pointerSend(pointer, 'down', 1); pointerSend(pointer, 'up', 1)
  })
  const dialog = document.createElement('dialog')
  dialog.className = 'panel remote-text-dialog'
  dialog.setAttribute('aria-label', '向 Mac 输入文字')
  dialog.innerHTML = '<form method="dialog"><h2>向 Mac 输入文字</h2><p>文字会输入到 Mac 当前选中的位置。发送前请确认光标位置。</p><textarea class="remote-text-input" rows="5" maxlength="4000" aria-label="要输入的文字" required></textarea><div class="row remote-text-actions"><button value="cancel" formnovalidate>取消</button><button value="send" class="main">输入到 Mac</button></div></form>'
  document.body.append(dialog)
  const voiceNote=document.createElement('div'), speak=document.createElement('button')
  voiceNote.id='remoteVoice';voiceNote.hidden=true
  speak.type='button';speak.id='remoteMic';speak.hidden=true;speak.className='talk'
  speak.textContent='按住说话'
  dialog.querySelector('textarea').id='remoteDraft'
  dialog.querySelector('.remote-text-actions').before(voiceNote,speak)
  textButton.addEventListener('click', () => {
    if (!controlling || !hasFrame) return
    release(); dialog.querySelector('textarea').value = ''; dialog.returnValue = ''; dialog.showModal()
    dialog.querySelector('textarea').focus()
  })
  dialog.addEventListener('close', () => {
    if (dialog.returnValue !== 'send' || !controlling || !visible()) return
    const text = dialog.querySelector('textarea').value
    if (new TextEncoder().encode(text).byteLength > 8192) { toast('文字太长，请分段输入。'); return }
    surface().focus({ preventScroll: true })
    if (inputAllowed()) send({ type: 'text', text })
  })
  $('expand').addEventListener('click', async () => {
    release()
    if (document.fullscreenElement === root) { await document.exitFullscreen(); return }
    if (root.classList.contains('full')) { root.classList.remove('full'); return }
    if (root.requestFullscreen) {
      try { await root.requestFullscreen(); return } catch {}
    }
    // iPhone Safari does not expose element fullscreen on every version.
    root.classList.add('full')
  })
  document.addEventListener('fullscreenchange', release)
  render()
  return { stop, update }
}

// Release transitions must survive input backpressure or the Mac can retain a
// held key/button after the browser has already cleared its local bookkeeping.
export function sendDesktopCommand(socket, value) {
  if (socket?.readyState !== 1) return false
  const releases = value.type === 'release' || value.type === 'key' && value.down === false ||
    value.type === 'pointer' && value.action === 'up'
  if (socket.bufferedAmount > 32768 && !releases) return false
  try { socket.send(JSON.stringify(value)); return true } catch { return false }
}

export function desktopClosePolicy(code, since, now) {
  if (code === 4008) {
    since ??= now
    const retry = now - since < 15000
    return { retry, since, message: retry ? '正在等待本设备的旧连接释放' : '这台设备已有桌面连接，请关闭其他标签页后重试。' }
  }
  if (code === 4009) return { retry: false, since: null, message: '已有另一台设备连接桌面，请先断开那台设备。' }
  if ([1008, 4001, 4003].includes(code)) return { retry: false, since: null, message: '连接授权已失效，请刷新页面重新配对。' }
  return { retry: true, since: null, message: '连接中断' }
}

// Small AVC-only fragmented MP4 muxer. It reuses the existing host's H.264;
// no screenshots, external scripts, workers or new server endpoints are needed.
const bytes = (...items) => Uint8Array.from(items)
const word = n => bytes(n >>> 24, n >>> 16, n >>> 8, n)
const short = n => bytes(n >>> 8, n)
const ascii = text => Uint8Array.from(text, c => c.charCodeAt(0))
function join(...parts) {
  const result = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let offset = 0
  for (const part of parts) { result.set(part, offset); offset += part.length }
  return result
}
function box(type, ...parts) {
  const payload = join(...parts)
  return join(word(payload.length + 8), ascii(type), payload)
}
const fullBox = (type, version, flags, ...parts) => box(type, bytes(version, flags >>> 16, flags >>> 8, flags), ...parts)
const matrix = () => join(word(0x10000), word(0), word(0), word(0), word(0x10000), word(0), word(0), word(0), word(0x40000000))
function splitNAL(data) {
  const units = []; let start = -1
  for (let i = 0; i + 2 < data.length;) {
    const prefix = data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1 ? 3
      : i + 3 < data.length && data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 0 && data[i + 3] === 1 ? 4 : 0
    if (!prefix) { i++; continue }
    if (start >= 0 && i > start) units.push(data.subarray(start, i))
    start = i + prefix; i += prefix
  }
  if (start >= 0 && start < data.length) units.push(data.subarray(start))
  return units
}
function mp4Init(meta, sps, pps) {
  const avcC = box('avcC', bytes(1, sps[1], sps[2], sps[3], 0xff, 0xe1), short(sps.length), sps, bytes(1), short(pps.length), pps)
  const visual = box('avc1', new Uint8Array(6), short(1), new Uint8Array(16), short(meta.width), short(meta.height),
    word(0x00480000), word(0x00480000), word(0), short(1), new Uint8Array(32), short(24), short(0xffff), avcC)
  const table = box('stbl', fullBox('stsd', 0, 0, word(1), visual), fullBox('stts', 0, 0, word(0)),
    fullBox('stsc', 0, 0, word(0)), fullBox('stsz', 0, 0, word(0), word(0)), fullBox('stco', 0, 0, word(0)))
  const information = box('minf', fullBox('vmhd', 0, 1, new Uint8Array(8)),
    box('dinf', fullBox('dref', 0, 0, word(1), fullBox('url ', 0, 1))), table)
  const media = box('mdia', fullBox('mdhd', 0, 0, word(0), word(0), word(90000), word(0), short(0x55c4), short(0)),
    fullBox('hdlr', 0, 0, word(0), ascii('vide'), new Uint8Array(12), ascii('Jarvis\0')), information)
  const track = box('trak', fullBox('tkhd', 0, 7, word(0), word(0), word(1), word(0), word(0), new Uint8Array(8),
    short(0), short(0), short(0), short(0), matrix(), word(meta.width * 65536), word(meta.height * 65536)), media)
  const movie = box('moov', fullBox('mvhd', 0, 0, word(0), word(0), word(90000), word(0), word(65536),
    short(256), new Uint8Array(10), matrix(), new Uint8Array(24), word(2)), track,
    box('mvex', fullBox('trex', 0, 0, word(1), word(1), word(0), word(0), word(0))))
  return join(box('ftyp', ascii('isom'), word(0x200), ascii('isomiso6avc1mp41')), movie)
}
function mp4Frame(payload, key, sequence, time, duration) {
  const fragment = offset => box('moof', fullBox('mfhd', 0, 0, word(sequence)), box('traf',
    fullBox('tfhd', 0, 0x020000, word(1)), fullBox('tfdt', 1, 0, word(Math.floor(time / 2 ** 32)), word(time)),
    fullBox('trun', 0, 0x000701, word(1), word(offset), word(duration), word(payload.length), word(key ? 0x02000000 : 0x01010000))))
  return join(fragment(fragment(0).length + 8), box('mdat', payload))
}

class AnnexBPlayer {
  constructor(video, meta, Source, callbacks) {
    this.video = video; this.meta = meta; this.callbacks = callbacks
    this.queue = []; this.queuedBytes = 0; this.time = 0; this.sequence = 1; this.needKey = true; this.initialized = false
    this.duration = Math.round(90000 / Math.max(1, Math.min(60, Number(meta.fps) || 30)))
    this.source = new Source(); this.closed = false; this.blocked = false; this.lastFrameCount = 0
    video.width = meta.width; video.height = meta.height; video.hidden = false
    video.onloadeddata = () => { if (!this.closed && video.videoWidth) { callbacks.ready(); this.play() } }
    video.onerror = () => { if (!this.closed) callbacks.error('兼容视频加载失败。请刷新页面；如仍失败，请更新贾维斯服务和 iOS。') }
    video.onplaying = () => { if (!this.closed) { this.blocked = false; callbacks.ready() } }
    this.source.addEventListener('sourceopen', () => {
      if (this.closed || this.buffer) return
      clearTimeout(this.openTimeout)
      try {
        this.source.duration = Infinity
        this.buffer = this.source.addSourceBuffer(`video/mp4; codecs="${meta.codec}"`)
        this.buffer.mode = 'segments'
        this.buffer.addEventListener('updateend', () => { this.catchUp(); this.drain() })
        this.buffer.addEventListener('error', () => callbacks.error('兼容视频解码失败，请降低画质后重连。'))
        this.drain()
        if (this.cachedKey) { const key = this.cachedKey; this.cachedKey = null; this.push(key) }
        callbacks.keyframe()
      } catch { callbacks.error('当前系统无法初始化兼容视频，请更新 Safari 后重试。') }
    })
    this.source.addEventListener('startstreaming', () => { this.needKey = true; callbacks.keyframe() })
    // Safari supports direct source objects; other engines use an object URL.
    // The latter needs media-src blob: in the page's CSP.
    try { video.srcObject = this.source }
    catch { this.objectURL = URL.createObjectURL(this.source); video.src = this.objectURL }
    this.csp = event => {
      if (!this.closed && (event.effectiveDirective || event.violatedDirective).startsWith('media-src')) {
        callbacks.error('主机的页面安全策略阻止了兼容视频。请更新并重新打开贾维斯主机，再刷新本页。')
      }
    }
    document.addEventListener('securitypolicyviolation', this.csp)
    this.openTimeout = setTimeout(() => {
      if (!this.closed && !this.buffer) callbacks.error('兼容视频未启动。请使用 iOS 17.1 或更新版本，并检查主机是否已更新。')
    }, 5000)
    if (video.requestVideoFrameCallback) {
      const frame = () => {
        if (this.closed) return
        callbacks.frame(); callbacks.ready()
        this.frameRequest = video.requestVideoFrameCallback(frame)
      }
      this.frameRequest = video.requestVideoFrameCallback(frame)
    } else {
      this.frameTimer = setInterval(() => {
        if (this.closed) return
        const quality = video.getVideoPlaybackQuality?.()
        const count = quality ? Math.max(0, quality.totalVideoFrames - quality.droppedVideoFrames)
          : Math.max(0, (video.webkitDecodedFrameCount || 0) - (video.webkitDroppedFrameCount || 0))
        for (let i = this.lastFrameCount; i < Math.min(count, this.lastFrameCount + 120); i++) callbacks.frame()
        this.lastFrameCount = count
      }, 500)
    }
    this.play()
  }
  play() {
    if (this.closed || !this.video.paused) return
    this.video.play()?.catch(error => {
      if (!this.closed && error.name === 'NotAllowedError') { this.blocked = true; this.callbacks.blocked() }
    })
  }
  push(packet) {
    if (this.closed || ![1, 2].includes(packet[0])) return
    if (!this.buffer) { if (packet[0] === 1) this.cachedKey = packet.slice(); return }
    const key = packet[0] === 1
    if (this.needKey && !key) return
    if (this.queue.length > 18 || this.queuedBytes > 2_000_000) {
      this.queue = []; this.queuedBytes = 0; this.needKey = true
      this.callbacks.keyframe()
      if (!key) return
    }
    const units = splitNAL(packet.subarray(1))
    if (!units.some(n => (n[0] & 31) === (key ? 5 : 1))) return
    if (!this.initialized) {
      const sps = units.find(n => (n[0] & 31) === 7), pps = units.find(n => (n[0] & 31) === 8)
      if (!key || !sps || sps.length < 4 || !pps) { this.callbacks.keyframe(); return }
      this.append(mp4Init(this.meta, sps, pps)); this.initialized = true
    }
    const nal = units.filter(n => ![7, 8, 9].includes(n[0] & 31))
    const payload = join(...nal.map(n => join(word(n.length), n)))
    this.append(mp4Frame(payload, key, this.sequence++, this.time, this.duration))
    this.time += this.duration; this.needKey = false; this.drain()
  }
  append(data) { this.queue.push(data); this.queuedBytes += data.length }
  drain() {
    if (this.closed || !this.buffer || this.buffer.updating || this.source.readyState !== 'open') return
    const ranges = this.buffer.buffered, cutoff = this.video.currentTime - 2
    if (ranges.length && cutoff > 0 && ranges.start(0) < cutoff - 1) {
      try { this.buffer.remove(0, cutoff); return } catch {}
    }
    const data = this.queue.shift()
    if (!data) return
    this.queuedBytes -= data.length
    try { this.buffer.appendBuffer(data) }
    catch (error) {
      if (error.name === 'QuotaExceededError' && ranges.length && this.video.currentTime > .5) {
        this.queue.unshift(data); this.queuedBytes += data.length
        try { this.buffer.remove(0, this.video.currentTime - .25) } catch { this.callbacks.error('兼容视频缓冲区已满，请重连。') }
      } else this.callbacks.error('无法追加兼容视频数据，请重连或降低画质。')
    }
  }
  catchUp() {
    if (this.closed || !this.video.buffered.length) return
    const ranges = this.video.buffered, end = ranges.end(ranges.length - 1), start = ranges.start(ranges.length - 1)
    // Stay near the newest frame; never replay seconds of stale remote desktop.
    if (this.video.currentTime < start || end - this.video.currentTime > .25) {
      this.video.currentTime = Math.max(start, end - Math.max(.04, this.duration / 90000 * 2))
    }
    this.play()
  }
  close() {
    if (this.closed) return
    this.closed = true; clearTimeout(this.openTimeout); clearInterval(this.frameTimer)
    if (this.frameRequest !== undefined) this.video.cancelVideoFrameCallback?.(this.frameRequest)
    document.removeEventListener('securitypolicyviolation', this.csp)
    this.video.onloadeddata = this.video.onerror = this.video.onplaying = null
    this.video.pause(); this.video.srcObject = null; this.video.removeAttribute('src'); this.video.load(); this.video.hidden = true
    if (this.objectURL) URL.revokeObjectURL(this.objectURL)
    this.queue = []; this.queuedBytes = 0
  }
}
