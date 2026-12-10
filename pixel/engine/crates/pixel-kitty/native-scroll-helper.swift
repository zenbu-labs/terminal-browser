import AppKit

guard CommandLine.arguments.count <= 2 else { exit(2) }
private let sharedSocketPath = CommandLine.arguments.dropFirst().first

for fd in 3..<min(getdtablesize(), 1 << 16) { close(fd) }

signal(SIGPIPE, SIG_IGN)
signal(SIGHUP, SIG_IGN)

private func removeOwnSocket(at path: String) -> Bool {
    var info = stat()
    if lstat(path, &info) != 0 { return errno == ENOENT }
    guard info.st_mode & S_IFMT == S_IFSOCK, info.st_uid == getuid() else { return false }
    return unlink(path) == 0
}

private func openListener(at path: String) -> Int32? {
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else { return nil }
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    guard path.utf8.count < MemoryLayout.size(ofValue: address.sun_path) else { return nil }
    withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: path.utf8) }
    guard removeOwnSocket(at: path) else { return nil }
    let bound = withUnsafePointer(to: &address) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
        }
    }
    guard bound == 0, chmod(path, 0o600) == 0, listen(fd, 64) == 0 else { return nil }
    return fd
}

private let listener: Int32? = sharedSocketPath.map { path in
    setsid()
    let lockFd = open(path + ".lock", O_CREAT | O_RDWR | O_NOFOLLOW, 0o600)
    guard lockFd >= 0, flock(lockFd, LOCK_EX | LOCK_NB) == 0 else { exit(0) }
    guard let fd = openListener(at: path) else { exit(1) }
    return fd
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)

private func cursorPoint() -> CGPoint {
    CGEvent(source: nil)?.location ?? .zero
}

private func uptime() -> Double {
    ProcessInfo.processInfo.systemUptime
}

private final class Clients {
    private let lock = NSLock()
    private var armedUntil: [Int32: Double] = [:]
    private var scale = NSScreen.main?.backingScaleFactor ?? 2.0

    private static let keepalive = 8.0
    private static let idleExit = 2.0
    private static let sendBuffer: Int32 = 1 << 18

    func add(_ fd: Int32) {
        var size = Self.sendBuffer
        setsockopt(fd, SOL_SOCKET, SO_SNDBUF, &size, socklen_t(MemoryLayout<Int32>.size))
        lock.lock()
        armedUntil[fd] = 0
        write("scale \(scale)", to: [fd])
        lock.unlock()
    }

    func remove(_ fd: Int32) {
        lock.lock()
        armedUntil[fd] = nil
        let idle = armedUntil.isEmpty
        lock.unlock()
        if idle { exitIfStillIdle() }
    }

    func setArmed(_ fd: Int32, _ value: Bool) {
        lock.lock()
        if armedUntil[fd] != nil {
            armedUntil[fd] = value ? uptime() + Self.keepalive : 0
        }
        lock.unlock()
    }

    func anyArmed() -> Bool {
        let now = uptime()
        lock.lock()
        defer { lock.unlock() }
        return armedUntil.values.contains { now < $0 }
    }

    func setScale(_ value: CGFloat) {
        lock.lock()
        scale = value
        write("scale \(value)", to: Array(armedUntil.keys))
        lock.unlock()
    }

    func send(_ line: String, armedOnly: Bool = false) {
        let now = uptime()
        lock.lock()
        write(line, to: armedUntil.filter { !armedOnly || now < $0.value }.map(\.key))
        lock.unlock()
    }

    func exitIfStillIdle() {
        DispatchQueue.global().asyncAfter(deadline: .now() + Self.idleExit) {
            self.lock.lock()
            if self.armedUntil.isEmpty {
                if let sharedSocketPath { _ = removeOwnSocket(at: sharedSocketPath) }
                exit(0)
            }
            self.lock.unlock()
        }
    }

    private func write(_ line: String, to fds: [Int32]) {
        let bytes = Array((line + "\n").utf8)
        for fd in fds where Darwin.send(fd, bytes, bytes.count, MSG_DONTWAIT) != bytes.count {
            armedUntil[fd] = nil
            shutdown(fd, SHUT_RDWR)
        }
    }
}

private let clients = Clients()

private func emit(_ line: String) {
    clients.send(line)
}

private func windowUnderCursor(_ point: CGPoint) -> CGRect? {
    let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
    guard let list = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else {
        return nil
    }
    for info in list {
        guard let layer = info[kCGWindowLayer as String] as? Int, layer == 0 else { continue }
        if let alpha = info[kCGWindowAlpha as String] as? Double, alpha < 0.05 { continue }
        guard let raw = info[kCGWindowBounds as String],
              let bounds = CGRect(dictionaryRepresentation: raw as! CFDictionary),
              bounds.width > 1, bounds.height > 1 else { continue }
        if bounds.contains(point) { return bounds }
    }
    return nil
}

private final class WindowProbe {
    private let lock = NSLock()
    private var lastPoint = CGPoint(x: CGFloat.infinity, y: CGFloat.infinity)
    private var lastRect: CGRect?
    private var lastProbe = 0.0

    func refresh(_ point: CGPoint, force: Bool) {
        lock.lock()
        let now = ProcessInfo.processInfo.systemUptime
        let moved = hypot(point.x - lastPoint.x, point.y - lastPoint.y) > 2
        guard force || (moved && now - lastProbe > 0.08) else {
            lock.unlock()
            return
        }
        lastPoint = point
        lastProbe = now
        let previous = lastRect
        let rect = windowUnderCursor(point)
        lastRect = rect
        let changed = previous.map { p in rect.map { !$0.equalTo(p) } ?? true } ?? (rect != nil)
        lock.unlock()
        guard changed else { return }
        if let rect {
            emit("w \(rect.origin.x) \(rect.origin.y) \(rect.width) \(rect.height)")
        } else {
            emit("w none")
        }
    }

    func invalidate() {
        lock.lock()
        lastPoint = CGPoint(x: CGFloat.infinity, y: CGFloat.infinity)
        lastRect = nil
        lock.unlock()
    }
}

private let windowProbe = WindowProbe()

private final class PositionStream {
    private let lock = NSLock()
    private var lastEmit = 0.0

    func tick() {
        guard clients.anyArmed() else { return }
        lock.lock()
        let now = uptime()
        guard now - lastEmit > 1.0 / 90.0 else {
            lock.unlock()
            return
        }
        lastEmit = now
        lock.unlock()
        let point = cursorPoint()
        clients.send("m \(point.x) \(point.y)", armedOnly: true)
        windowProbe.refresh(point, force: false)
    }
}

private let positions = PositionStream()

private let listensToInput = ProcessInfo.processInfo.environment["NATIVE_SCROLL_HELPER_IGNORE_INPUT"] != "1"

if listensToInput {
    NSEvent.addGlobalMonitorForEvents(matching: .scrollWheel) { event in
        let precise = event.hasPreciseScrollingDeltas ? 1 : 0
        let point = cursorPoint()
        windowProbe.refresh(point, force: event.phase.contains(.began))
        emit("s \(event.scrollingDeltaY) \(event.phase.rawValue) \(event.momentumPhase.rawValue) \(precise) \(event.scrollingDeltaX) \(point.x) \(point.y)")
    }

    NSEvent.addGlobalMonitorForEvents(matching: [.mouseMoved, .leftMouseDragged, .rightMouseDragged]) { _ in
        positions.tick()
    }
}

NotificationCenter.default.addObserver(
    forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main
) { _ in
    windowProbe.invalidate()
    clients.setScale(NSScreen.main?.backingScaleFactor ?? 2.0)
}
private let fingerStride = 96

// https://chromium.googlesource.com/chromiumos/platform/gestures/+/f9021145c74025829b14fb0c76b59d16d06d3752/src/immediate_interpreter.cc#1993
private let noiseFloorMove: Float = 0.010    // 1mm: below this nothing classifies
private let classifyMove: Float = 0.015      // 1.5mm: per-finger floor for the angle test
private let soloMove: Float = 0.040          // 4mm: one finger moving alone means scroll
private let certainMove: Float = 0.080       // 8mm: both fingers opposing locks pinch at once
private let scrollSeparationX: Float = 0.40  // 40mm: fingers this close default to...
private let scrollSeparationY: Float = 0.09  // 7mm:  ...scroll after the timeout
private let scrollDefaultAfter = 0.150       // seconds before close fingers mean scroll
private let reclassifyWindow = 0.300         // seconds a scroll may still become a pinch
private let pinchMaxCosine: Float = -0.4     // displacement vectors 113°+ apart
private let pinchMovementRatio: Float = 0.4  // slower finger must do 40% of faster one
private let jitterRatio: Float = 1.005       // min distance² change to emit
private let restingJitterRatio: Float = 1.05 // after 100ms idle or direction reversal
private let restingAfter = 0.100

private struct Contact {
    var id: Int32
    var x: Float
    var y: Float
}

private struct TouchTrack {
    enum Mode { case undecided, pinch, scroll }
    var mode: Mode
    var ids: (Int32, Int32)
    var startTime: Double
    var initial: (Contact, Contact)
    var emittedDistance: Float
    var lastEmitTime: Double
    var lastDirection: Float
}

private final class PinchState {
    let lock = NSLock()
    var track: [Int32: TouchTrack] = [:]
}
private let pinchState = PinchState()

private typealias MTContactCallback =
    @convention(c) (Int32, UnsafeMutableRawPointer?, Int32, Double, Int32) -> Int32

private let contactCallback: MTContactCallback = { device, data, fingerCount, timestamp, _ in
    guard let data else { return 0 }
    var contacts: [Contact] = []
    for i in 0..<Int(fingerCount) {
        let base = data.advanced(by: i * fingerStride)
        let phase = base.load(fromByteOffset: 20, as: Int32.self)
        let size = base.load(fromByteOffset: 48, as: Float.self)
        guard phase == 3 || phase == 4, size > 0.05 else { continue }
        contacts.append(Contact(
            id: base.load(fromByteOffset: 16, as: Int32.self),
            x: base.load(fromByteOffset: 32, as: Float.self),
            y: base.load(fromByteOffset: 36, as: Float.self)
        ))
    }
    pinchState.lock.lock()
    defer { pinchState.lock.unlock() }
    guard contacts.count == 2 else {
        pinchState.track[device] = nil
        return 0
    }
    contacts.sort { $0.id < $1.id }
    let (a, b) = (contacts[0], contacts[1])
    let distance = hypotf(a.x - b.x, a.y - b.y)
    guard var track = pinchState.track[device],
          track.ids == (a.id, b.id), distance > 0 else {
        pinchState.track[device] = TouchTrack(
            mode: .undecided, ids: (a.id, b.id), startTime: timestamp,
            initial: (a, b), emittedDistance: distance,
            lastEmitTime: timestamp, lastDirection: 0)
        return 0
    }
    defer { pinchState.track[device] = track }

    let canUpgrade = track.mode == .scroll
        && timestamp - track.startTime < reclassifyWindow
    if track.mode == .undecided || canUpgrade {
        classify(&track, a: a, b: b, timestamp: timestamp, distance: distance)
    }
    if track.mode == .pinch {
        emitPinch(&track, distance: distance, timestamp: timestamp)
    }
    return 0
}

private func classify(
    _ track: inout TouchTrack, a: Contact, b: Contact,
    timestamp: Double, distance: Float
) {
    let d0 = (x: a.x - track.initial.0.x, y: a.y - track.initial.0.y)
    let d1 = (x: b.x - track.initial.1.x, y: b.y - track.initial.1.y)
    let m0 = hypotf(d0.x, d0.y)
    let m1 = hypotf(d1.x, d1.y)
    if m0 < noiseFloorMove && m1 < noiseFloorMove { return }
    let dot = d0.x * d1.x + d0.y * d1.y
    var decision: TouchTrack.Mode = track.mode
    if m0 >= certainMove, m1 >= certainMove, dot < 0 {
        decision = .pinch
    } else if m0 >= classifyMove, m1 >= classifyMove {
        let cosine = dot / max(m0 * m1, 0.0001)
        if cosine > pinchMaxCosine {
            decision = .scroll
        } else if min(m0, m1) / max(m0, m1) >= pinchMovementRatio {
            decision = .pinch
        }
    } else if track.mode == .undecided {
        if max(m0, m1) >= soloMove, min(m0, m1) < classifyMove {
            decision = .scroll
        } else if timestamp - track.startTime > scrollDefaultAfter,
                  abs(a.x - b.x) < scrollSeparationX,
                  abs(a.y - b.y) < scrollSeparationY {
            decision = .scroll
        }
    }
    track.mode = decision
    if decision == .pinch {
        track.emittedDistance = distance
        track.lastEmitTime = timestamp
        track.lastDirection = 0
    }
}

private func emitPinch(_ track: inout TouchTrack, distance: Float, timestamp: Double) {
    guard track.emittedDistance > 0 else {
        track.emittedDistance = distance
        return
    }
    let distanceSq = distance * distance
    let emittedSq = track.emittedDistance * track.emittedDistance
    let direction: Float = distanceSq > emittedSq ? 1 : -1
    var threshold = jitterRatio
    if timestamp - track.lastEmitTime > restingAfter { threshold = restingJitterRatio }
    if track.lastDirection != 0, direction != track.lastDirection {
        threshold = max(threshold, restingJitterRatio)
    }
    guard distanceSq > emittedSq * threshold || distanceSq * threshold < emittedSq else {
        return
    }
    let point = cursorPoint()
    emit("z \(distance / track.emittedDistance - 1) \(point.x) \(point.y)")
    track.emittedDistance = distance
    track.lastEmitTime = timestamp
    track.lastDirection = direction
}

private final class MultitouchPinch {
    private typealias CreateListFn = @convention(c) () -> Unmanaged<CFArray>?
    private typealias RegisterFn =
        @convention(c) (UnsafeMutableRawPointer, MTContactCallback) -> Void
    private typealias DeviceFn = @convention(c) (UnsafeMutableRawPointer, Int32) -> Void

    private var deviceList: CFArray?   // owns the device refs in `devices`
    private var devices: [UnsafeMutableRawPointer] = []
    private var createListFn: CreateListFn?
    private var registerFn: RegisterFn?
    private var startFn: DeviceFn?
    private var stopFn: DeviceFn?

    func start() {
        if createListFn == nil {
            let path = "/System/Library/PrivateFrameworks/MultitouchSupport.framework/MultitouchSupport"
            guard let lib = dlopen(path, RTLD_NOW),
                  let createList = dlsym(lib, "MTDeviceCreateList"),
                  let register = dlsym(lib, "MTRegisterContactFrameCallback"),
                  let startDevice = dlsym(lib, "MTDeviceStart"),
                  let stopDevice = dlsym(lib, "MTDeviceStop") else { return }
            createListFn = unsafeBitCast(createList, to: CreateListFn.self)
            registerFn = unsafeBitCast(register, to: RegisterFn.self)
            startFn = unsafeBitCast(startDevice, to: DeviceFn.self)
            stopFn = unsafeBitCast(stopDevice, to: DeviceFn.self)
        }
        guard let list = createListFn?()?.takeRetainedValue() else { return }
        deviceList = list
        for i in 0..<CFArrayGetCount(list) {
            guard let raw = CFArrayGetValueAtIndex(list, i) else { continue }
            let device = UnsafeMutableRawPointer(mutating: raw)
            registerFn?(device, contactCallback)
            startFn?(device, 0)
            devices.append(device)
        }
    }

    func stop() {
        for device in devices { stopFn?(device, 0) }
        devices.removeAll()
        deviceList = nil
        pinchState.lock.lock()
        pinchState.track.removeAll()
        pinchState.lock.unlock()
    }

    func restart() {
        stop()
        start()
    }

    func watchForDeviceChanges() {
        NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didWakeNotification, object: nil, queue: .main
        ) { [weak self] _ in self?.restart() }

        Timer.scheduledTimer(withTimeInterval: 30, repeats: true) { [weak self] _ in
            guard let self, let createList = self.createListFn else { return }
            var count = 0
            if let list = createList()?.takeRetainedValue() { count = CFArrayGetCount(list) }
            if count != self.devices.count { self.restart() }
        }
    }
}

private let pinch = MultitouchPinch()
if listensToInput {
    pinch.start()
    pinch.watchForDeviceChanges()
}

private func serve(_ fd: Int32) {
    clients.add(fd)
    windowProbe.invalidate()
    var pending: [UInt8] = []
    var chunk = [UInt8](repeating: 0, count: 256)
    while true {
        let count = read(fd, &chunk, chunk.count)
        if count < 0, errno == EINTR { continue }
        guard count > 0 else { break }
        pending.append(contentsOf: chunk[0..<count])
        while let newline = pending.firstIndex(of: 10) {
            let line = String(decoding: pending[..<newline], as: UTF8.self)
            pending.removeSubrange(...newline)
            guard line == "positions 1" || line == "positions 0" else { continue }
            let armed = line == "positions 1"
            clients.setArmed(fd, armed)
            if armed { windowProbe.invalidate() }
        }
    }
    clients.remove(fd)
    close(fd)
}

if let listener {
    Thread.detachNewThread {
        while true {
            let fd = accept(listener, nil, nil)
            if fd < 0 {
                if errno == EINTR || errno == ECONNABORTED { continue }
                exit(1)
            }
            Thread.detachNewThread { serve(fd) }
        }
    }
    clients.exitIfStillIdle()
} else {
    Thread.detachNewThread {
        serve(STDIN_FILENO)
        exit(0)
    }
}

app.run()
