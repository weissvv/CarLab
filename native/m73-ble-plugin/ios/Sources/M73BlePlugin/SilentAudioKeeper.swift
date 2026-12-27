import Foundation
import AVFoundation

public final class SilentAudioKeeper: NSObject, AVAudioPlayerDelegate {

    private var player: AVAudioPlayer?
    private var shouldBeActive = false
    private var isInterrupted = false
    private var observersRegistered = false

    public func start() {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.shouldBeActive = true
            self.startOnMain(forceRecreate: false)
        }
    }

    public func stop() {
        DispatchQueue.main.async { [weak self] in
            self?.stopOnMain()
        }
    }

    private func startOnMain(forceRecreate: Bool) {
        guard shouldBeActive, !isInterrupted else { return }
        registerObserversIfNeeded()

        if !forceRecreate, let p = player, p.isPlaying {
            return
        }

        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
            try session.setActive(true)
        } catch {
            // Если не удалось активировать AVAudioSession — не падаем, остаётся pure bluetooth-central
            return
        }

        do {
            if forceRecreate || player == nil {
                player?.stop()
                let wavData = buildSilentWavData()
                let p = try AVAudioPlayer(data: wavData)
                p.delegate = self
                p.numberOfLoops = -1
                p.volume = 0.01
                p.prepareToPlay()
                player = p
            }
            if let p = player, !p.isPlaying {
                if !p.play() {
                    // Во время звонка / Siri play() может вернуть false — освобождаем сессию до .ended, сохраняя shouldBeActive
                    try? session.setActive(false, options: [.notifyOthersOnDeactivation])
                }
            }
        } catch {
            player = nil
            try? session.setActive(false, options: [.notifyOthersOnDeactivation])
        }
    }

    private func stopOnMain() {
        let wasActive = shouldBeActive || player != nil
        shouldBeActive = false
        isInterrupted = false
        player?.stop()
        player = nil
        if wasActive {
            let session = AVAudioSession.sharedInstance()
            try? session.setActive(false, options: [.notifyOthersOnDeactivation])
        }
    }

    private func registerObserversIfNeeded() {
        guard !observersRegistered else { return }
        observersRegistered = true

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleInterruption(_:)),
            name: AVAudioSession.interruptionNotification,
            object: AVAudioSession.sharedInstance()
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleRouteChange(_:)),
            name: AVAudioSession.routeChangeNotification,
            object: AVAudioSession.sharedInstance()
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleMediaServicesReset(_:)),
            name: AVAudioSession.mediaServicesWereResetNotification,
            object: AVAudioSession.sharedInstance()
        )
    }

    @objc private func handleInterruption(_ notification: Notification) {
        let rawType = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
        DispatchQueue.main.async { [weak self] in
            guard let self = self,
                  let raw = rawType,
                  let type = AVAudioSession.InterruptionType(rawValue: raw) else {
                return
            }
            if type == .began {
                self.isInterrupted = true
                return
            }
            if type == .ended {
                self.isInterrupted = false
                guard self.shouldBeActive else { return }
                self.startOnMain(forceRecreate: false)
            }
        }
    }

    @objc private func handleRouteChange(_ notification: Notification) {
        let rawReason = notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
        DispatchQueue.main.async { [weak self] in
            guard let self = self, self.shouldBeActive, !self.isInterrupted else { return }
            if let raw = rawReason,
               let reason = AVAudioSession.RouteChangeReason(rawValue: raw) {
                switch reason {
                case .oldDeviceUnavailable, .newDeviceAvailable, .categoryChange, .override:
                    break
                default:
                    return
                }
            }
            if self.player == nil || self.player?.isPlaying == false {
                self.startOnMain(forceRecreate: false)
            }
        }
    }

    @objc private func handleMediaServicesReset(_ notification: Notification) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.player = nil
            self.isInterrupted = false
            guard self.shouldBeActive else { return }
            self.startOnMain(forceRecreate: true)
        }
    }

    private func buildSilentWavData() -> Data {
        let sampleRate: UInt32 = 8000
        let durationSec: UInt32 = 2
        let numSamples: UInt32 = sampleRate * durationSec
        let totalSize = 44 + Int(numSamples)
        var data = Data(count: totalSize)

        data.withUnsafeMutableBytes { rawPtr in
            guard let ptr = rawPtr.baseAddress else { return }

            func writeAscii(_ offset: Int, _ str: String) {
                for (i, b) in str.utf8.enumerated() {
                    ptr.storeBytes(of: b, toByteOffset: offset + i, as: UInt8.self)
                }
            }
            func writeLE32(_ offset: Int, _ value: UInt32) {
                var v = value.littleEndian
                memcpy(ptr.advanced(by: offset), &v, 4)
            }
            func writeLE16(_ offset: Int, _ value: UInt16) {
                var v = value.littleEndian
                memcpy(ptr.advanced(by: offset), &v, 2)
            }

            writeAscii(0, "RIFF")
            writeLE32(4, 36 + numSamples)
            writeAscii(8, "WAVE")
            writeAscii(12, "fmt ")
            writeLE32(16, 16)
            writeLE16(20, 1) // PCM
            writeLE16(22, 1) // Mono
            writeLE32(24, sampleRate)
            writeLE32(28, sampleRate)
            writeLE16(32, 1) // BlockAlign
            writeLE16(34, 8) // 8-bit unsigned
            writeAscii(36, "data")
            writeLE32(40, numSamples)
            memset(ptr.advanced(by: 44), 0x80, Int(numSamples)) // 0x80 = тишина в 8-bit PCM
        }
        return data
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        player?.stop()
        player = nil
    }
}
