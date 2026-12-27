import Foundation

public struct BackgroundFrameRecord {
    public let timestampMs: Int64
    public let rttMs: Int
    public let hex: String

    public func toDictionary() -> [String: Any] {
        return [
            "timestampMs": Double(timestampMs),
            "rttMs": rttMs,
            "hex": hex
        ]
    }
}

public struct BackgroundEventRecord {
    public let timestampMs: Int64
    public let level: String
    public let message: String

    public func toDictionary() -> [String: Any] {
        return [
            "timestampMs": Double(timestampMs),
            "level": level,
            "msg": message
        ]
    }
}

public struct BackgroundSessionPayload {
    public let sessionFile: String
    public let tripId: Int64
    public let tripStartedAt: Int64
    public let pollCmd: String
    public let frames: [BackgroundFrameRecord]
    public let events: [BackgroundEventRecord]
    public let totalFrames: Int
    public let hasMore: Bool
    public let nextOffset: Int

    public init(
        sessionFile: String,
        tripId: Int64,
        tripStartedAt: Int64,
        pollCmd: String,
        frames: [BackgroundFrameRecord],
        events: [BackgroundEventRecord],
        totalFrames: Int? = nil,
        hasMore: Bool = false,
        nextOffset: Int? = nil
    ) {
        self.sessionFile = sessionFile
        self.tripId = tripId
        self.tripStartedAt = tripStartedAt
        self.pollCmd = pollCmd
        self.frames = frames
        self.events = events
        let resolvedTotal = totalFrames ?? frames.count
        self.totalFrames = resolvedTotal
        self.hasMore = hasMore
        self.nextOffset = nextOffset ?? frames.count
    }
}

public final class BackgroundLogStore {

    private static let maxFramesPerSession = 45_000
    private static let maxEventsPerSession = 500
    private static let maxSessionFileBytes: UInt64 = 20 * 1024 * 1024
    private static let maxStoredSessionFiles = 10
    private static let maxTotalSessionBytes: UInt64 = 60 * 1024 * 1024

    private let ioQueue = DispatchQueue(label: "io.github.weissvv.carlab.bgstore", qos: .utility)
    private var activeHandle: FileHandle?
    private var activeFileName: String?
    private var framesSinceSync = 0
    private var eventsSinceSync = 0
    private var activeFrameCount = 0
    private var activeEventCount = 0
    private var activeFileBytes: UInt64 = 0
    private var limitReachedLogged = false

    private var sessionsDirectory: URL? {
        guard let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
            return nil
        }
        var dir = base.appendingPathComponent("M73_BgSessions", isDirectory: true).standardizedFileURL
        if !FileManager.default.fileExists(atPath: dir.path) {
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            var rv = URLResourceValues()
            rv.isExcludedFromBackup = true
            try? dir.setResourceValues(rv)
        }
        return dir
    }

    private var legacyDocumentsSessionsDirectory: URL? {
        guard let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else {
            return nil
        }
        let dir = docs.appendingPathComponent("M73_BgSessions", isDirectory: true).standardizedFileURL
        return FileManager.default.fileExists(atPath: dir.path) ? dir : nil
    }

    private func isSafeSessionFileName(_ name: String) -> Bool {
        guard name.hasPrefix("bg_"), name.hasSuffix(".jsonl") else { return false }
        let middle = name.dropFirst(3).dropLast(6)
        guard !middle.isEmpty else { return false }
        return middle.unicodeScalars.allSatisfy { sc in
            (sc.value >= 0x30 && sc.value <= 0x39) ||
            (sc.value >= 0x41 && sc.value <= 0x5A) ||
            (sc.value >= 0x61 && sc.value <= 0x7A) ||
            sc.value == 0x5F || sc.value == 0x2D
        }
    }

    private func resolveSessionFileURL(fileName: String, in dir: URL) -> URL? {
        let candidate = URL(fileURLWithPath: fileName).lastPathComponent
        guard isSafeSessionFileName(candidate) else { return nil }
        let url = dir.appendingPathComponent(candidate).standardizedFileURL
        guard url.deletingLastPathComponent() == dir.standardizedFileURL else { return nil }
        return url
    }

    public func openOrAppendSession(tripId: Int64, tripStartedAt: Int64, pollCmd: String) -> String? {
        return ioQueue.sync {
            guard let dir = sessionsDirectory else { return nil }
            let fileName = "bg_\(tripId > 0 ? tripId : Int64(Date().timeIntervalSince1970 * 1000)).jsonl"
            guard let url = resolveSessionFileURL(fileName: fileName, in: dir) else { return nil }

            if activeFileName == fileName, activeHandle != nil {
                return fileName
            }

            closeActiveHandleInternal()
            pruneOldSessionsLocked(in: dir, excluding: fileName)

            let existingSize = (try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? UInt64) ?? 0
            let isNew = !FileManager.default.fileExists(atPath: url.path) || existingSize == 0
            if isNew {
                let header: [String: Any] = [
                    "type": "header",
                    "tripId": tripId,
                    "tripStartedAt": tripStartedAt,
                    "pollCmd": pollCmd,
                    "startedAt": Int64(Date().timeIntervalSince1970 * 1000)
                ]
                if let data = encodeLine(header) {
                    FileManager.default.createFile(atPath: url.path, contents: data)
                } else {
                    FileManager.default.createFile(atPath: url.path, contents: Data())
                }
            }

            var existingFrames = 0
            var existingEvents = 0
            if !isNew, let existing = readSessionLocked(url: url) {
                existingFrames = existing.frames.count
                existingEvents = existing.events.count
            }
            guard let handle = try? FileHandle(forUpdating: url) else {
                return nil
            }
            guard var endPos = try? handle.seekToEnd() else {
                try? handle.close()
                return nil
            }
            // Если предыдущая сессия оборвалась посреди строки без завершающего LF — дописываем '\n',
            // чтобы первая новая запись не склеилась с битым хвостом JSONL.
            if !isNew && endPos > 0 {
                if (try? handle.seek(toOffset: endPos - 1)) != nil,
                   let tail = try? handle.read(upToCount: 1),
                   tail.first != 0x0A {
                    _ = try? handle.seekToEnd()
                    let lf = Data([0x0A])
                    if (try? handle.write(contentsOf: lf)) != nil {
                        endPos += 1
                    }
                } else {
                    _ = try? handle.seekToEnd()
                }
            }
            activeHandle = handle
            activeFileName = fileName
            framesSinceSync = 0
            eventsSinceSync = 0
            activeFrameCount = existingFrames
            activeEventCount = existingEvents
            activeFileBytes = endPos
            limitReachedLogged = existingFrames >= Self.maxFramesPerSession || endPos >= Self.maxSessionFileBytes
            return fileName
        }
    }

    private func pruneOldSessionsLocked(in dir: URL, excluding keepFileName: String) {
        guard let files = try? FileManager.default.contentsOfDirectory(
            at: dir,
            includingPropertiesForKeys: [.contentModificationDateKey, .fileSizeKey],
            options: [.skipsHiddenFiles]
        ) else {
            return
        }
        let candidates = files
            .filter { $0.lastPathComponent != keepFileName && $0.lastPathComponent != activeFileName && isSafeSessionFileName($0.lastPathComponent) }
            .sorted { a, b in
                let da = (try? a.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
                let db = (try? b.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
                return da > db
            }
        var keptCount = 1
        var totalBytes: UInt64 = 0
        for url in candidates {
            let size = UInt64((try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
            if keptCount >= Self.maxStoredSessionFiles || totalBytes + size > Self.maxTotalSessionBytes {
                try? FileManager.default.removeItem(at: url)
            } else {
                keptCount += 1
                totalBytes += size
            }
        }
    }

    public func appendFrame(timestampMs: Int64, rttMs: Int, hex: String) {
        ioQueue.async {
            guard let handle = self.activeHandle else { return }
            if self.activeFrameCount >= Self.maxFramesPerSession || self.activeFileBytes >= Self.maxSessionFileBytes {
                if !self.limitReachedLogged {
                    self.limitReachedLogged = true
                    let evt: [String: Any] = [
                        "type": "event",
                        "t": timestampMs,
                        "lvl": "warn",
                        "msg": "NATIVE_BG_STORE_LIMIT_REACHED frames=\(self.activeFrameCount) bytes=\(self.activeFileBytes)"
                    ]
                    if let d = self.encodeLine(evt) {
                        try? handle.write(contentsOf: d)
                        try? handle.synchronize()
                    }
                }
                return
            }
            let obj: [String: Any] = [
                "type": "frame",
                "t": timestampMs,
                "rtt": rttMs,
                "hex": hex
            ]
            if let data = self.encodeLine(obj) {
                if (try? handle.write(contentsOf: data)) != nil {
                    self.activeFrameCount += 1
                    self.activeFileBytes += UInt64(data.count)
                    self.framesSinceSync += 1
                    if self.framesSinceSync >= 10 {
                        self.framesSinceSync = 0
                        try? handle.synchronize()
                    }
                }
            }
        }
    }

    public func appendEvent(timestampMs: Int64, level: String, msg: String) {
        ioQueue.async {
            guard let handle = self.activeHandle else { return }
            if self.activeEventCount >= Self.maxEventsPerSession || self.activeFileBytes >= Self.maxSessionFileBytes {
                return
            }
            let obj: [String: Any] = [
                "type": "event",
                "t": timestampMs,
                "lvl": level,
                "msg": msg
            ]
            if let data = self.encodeLine(obj) {
                if (try? handle.write(contentsOf: data)) != nil {
                    self.activeEventCount += 1
                    self.activeFileBytes += UInt64(data.count)
                    self.eventsSinceSync += 1
                    if self.eventsSinceSync >= 5 || level == "error" || level == "err" {
                        self.eventsSinceSync = 0
                        try? handle.synchronize()
                    }
                }
            }
        }
    }

    public func closeActiveSession() -> String? {
        return ioQueue.sync {
            let name = activeFileName
            closeActiveHandleInternal()
            return name
        }
    }

    public func readSession(fileName: String) -> BackgroundSessionPayload? {
        return ioQueue.sync {
            return readSessionLocked(fileName: fileName)
        }
    }

    public func readSessionPage(fileName: String, offset: Int, limit: Int) -> BackgroundSessionPayload? {
        return ioQueue.sync {
            guard let full = readSessionLocked(fileName: fileName) else { return nil }
            let safeOffset = max(0, min(offset, full.frames.count))
            let safeLimit = limit > 0 ? limit : full.frames.count
            let end = min(full.frames.count, safeOffset + safeLimit)
            let pageFrames = safeOffset < end ? Array(full.frames[safeOffset..<end]) : []
            let pageEvents = safeOffset == 0 ? full.events : []
            return BackgroundSessionPayload(
                sessionFile: full.sessionFile,
                tripId: full.tripId,
                tripStartedAt: full.tripStartedAt,
                pollCmd: full.pollCmd,
                frames: pageFrames,
                events: pageEvents,
                totalFrames: full.frames.count,
                hasMore: end < full.frames.count,
                nextOffset: end
            )
        }
    }

    private func readSessionLocked(fileName: String) -> BackgroundSessionPayload? {
        var targetURL: URL?
        if let dir = sessionsDirectory,
           let url = resolveSessionFileURL(fileName: fileName, in: dir),
           FileManager.default.fileExists(atPath: url.path) {
            targetURL = url
        } else if let legacyDir = legacyDocumentsSessionsDirectory,
                  let url = resolveSessionFileURL(fileName: fileName, in: legacyDir),
                  FileManager.default.fileExists(atPath: url.path) {
            targetURL = url
        }
        guard let url = targetURL else { return nil }
        return readSessionLocked(url: url)
    }

    private func readSessionLocked(url: URL) -> BackgroundSessionPayload? {
        guard let fileData = try? Data(contentsOf: url, options: [.mappedIfSafe]) else {
            return nil
        }

        var tripId: Int64 = 0
        var tripStartedAt: Int64 = 0
        var pollCmd = "21011"
        var frames: [BackgroundFrameRecord] = []
        var events: [BackgroundEventRecord] = []

        // Делим по байту LF (0x0A) без декодирования всего файла в String, чтобы битая последняя UTF-8 строка не потеряла поездку
        let count = fileData.count
        var lineStart = 0
        while lineStart < count {
            var lineEnd = lineStart
            while lineEnd < count && fileData[lineEnd] != 0x0A {
                lineEnd += 1
            }
            if lineEnd > lineStart {
                let slice = fileData.subdata(in: lineStart..<lineEnd)
                if let json = try? JSONSerialization.jsonObject(with: slice) as? [String: Any],
                   let type = json["type"] as? String {
                    if type == "header" {
                        tripId = (json["tripId"] as? NSNumber)?.int64Value ?? 0
                        tripStartedAt = (json["tripStartedAt"] as? NSNumber)?.int64Value ?? 0
                        if let cmd = json["pollCmd"] as? String, !cmd.isEmpty {
                            pollCmd = cmd
                        }
                    } else if type == "frame" {
                        let t = (json["t"] as? NSNumber)?.int64Value ?? 0
                        let rtt = (json["rtt"] as? NSNumber)?.intValue ?? 0
                        let hex = (json["hex"] as? String) ?? ""
                        if t > 0 && !hex.isEmpty && frames.count < Self.maxFramesPerSession {
                            frames.append(BackgroundFrameRecord(timestampMs: t, rttMs: rtt, hex: hex))
                        }
                    } else if type == "event" {
                        let t = (json["t"] as? NSNumber)?.int64Value ?? 0
                        let lvl = (json["lvl"] as? String) ?? "info"
                        let msg = (json["msg"] as? String) ?? ""
                        if !msg.isEmpty && events.count < Self.maxEventsPerSession {
                            events.append(BackgroundEventRecord(timestampMs: t, level: lvl, message: msg))
                        }
                    }
                }
            }
            lineStart = lineEnd + 1
        }

        return BackgroundSessionPayload(
            sessionFile: url.lastPathComponent,
            tripId: tripId,
            tripStartedAt: tripStartedAt,
            pollCmd: pollCmd,
            frames: frames,
            events: events
        )
    }

    public func findPendingSession() -> BackgroundSessionPayload? {
        return ioQueue.sync {
            var allFiles: [URL] = []
            for dir in [sessionsDirectory, legacyDocumentsSessionsDirectory].compactMap({ $0 }) {
                if let files = try? FileManager.default.contentsOfDirectory(
                    at: dir,
                    includingPropertiesForKeys: [.contentModificationDateKey],
                    options: [.skipsHiddenFiles]
                ) {
                    allFiles.append(contentsOf: files.filter { isSafeSessionFileName($0.lastPathComponent) })
                }
            }
            let sorted = allFiles.sorted { a, b in
                let da = (try? a.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
                let db = (try? b.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
                return da > db
            }
            for fileURL in sorted {
                let name = fileURL.lastPathComponent
                if name == activeFileName { continue }
                guard let payload = readSessionLocked(url: fileURL) else { continue }
                if !payload.frames.isEmpty {
                    return payload
                }
                // Атомарно удаляем пустые осиротевшие файлы внутри того же ioQueue.sync (без TOCTOU)
                try? FileManager.default.removeItem(at: fileURL)
            }
            return nil
        }
    }

    public func deleteSession(fileName: String?) {
        ioQueue.sync {
            let dirs = [sessionsDirectory, legacyDocumentsSessionsDirectory].compactMap { $0 }
            if let fileName = fileName, !fileName.isEmpty {
                let safeName = URL(fileURLWithPath: fileName).lastPathComponent
                guard isSafeSessionFileName(safeName) else { return }
                if activeFileName == safeName {
                    closeActiveHandleInternal()
                }
                for dir in dirs {
                    if let url = resolveSessionFileURL(fileName: safeName, in: dir) {
                        try? FileManager.default.removeItem(at: url)
                    }
                }
            } else {
                closeActiveHandleInternal()
                for dir in dirs {
                    if let files = try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil) {
                        for f in files where isSafeSessionFileName(f.lastPathComponent) {
                            try? FileManager.default.removeItem(at: f)
                        }
                    }
                }
            }
        }
    }

    private func closeActiveHandleInternal() {
        if let handle = activeHandle {
            try? handle.synchronize()
            try? handle.close()
        }
        activeHandle = nil
        activeFileName = nil
        framesSinceSync = 0
        eventsSinceSync = 0
        activeFrameCount = 0
        activeEventCount = 0
        activeFileBytes = 0
        limitReachedLogged = false
    }

    private func encodeLine(_ dict: [String: Any]) -> Data? {
        guard let jsonData = try? JSONSerialization.data(withJSONObject: dict),
              var line = String(data: jsonData, encoding: .utf8) else {
            return nil
        }
        line.append("\n")
        return line.data(using: .utf8)
    }
}
