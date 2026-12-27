import Foundation
import UIKit

public enum FileShareHelper {

    private final class ExportSession {
        let handle: String
        let exportDir: URL
        let tempURL: URL
        let targetURL: URL
        var fileHandle: FileHandle?

        init(handle: String, exportDir: URL, tempURL: URL, targetURL: URL, fileHandle: FileHandle) {
            self.handle = handle
            self.exportDir = exportDir
            self.tempURL = tempURL
            self.targetURL = targetURL
            self.fileHandle = fileHandle
        }

        func closeAndDeleteTemp() {
            if let fh = fileHandle {
                fileHandle = nil
                if #available(iOS 13.0, *) {
                    try? fh.close()
                } else {
                    fh.closeFile()
                }
            }
            try? FileManager.default.removeItem(at: tempURL)
        }
    }

    private static let ioQueue = DispatchQueue(label: "io.github.weissvv.carlab.fileshare.io", qos: .userInitiated)
    private static var activeExports: [String: ExportSession] = [:]

    private static func hasPathTraversal(_ raw: String) -> Bool {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return true }
        return raw.contains("..") || raw.contains("/") || raw.contains("\\") || raw.contains("\0")
    }

    public static func beginExport(
        fileName: String,
        mimeType: String? = nil,
        completion: @escaping (Result<String, Error>) -> Void
    ) {
        _ = mimeType
        ioQueue.async {
            guard !hasPathTraversal(fileName) else {
                completion(.failure(NSError(
                    domain: "CarLabFileShare",
                    code: 3,
                    userInfo: [NSLocalizedDescriptionKey: "Недопустимое имя файла для экспорта"]
                )))
                return
            }

            guard let docsDir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else {
                completion(.failure(NSError(
                    domain: "CarLabFileShare",
                    code: 2,
                    userInfo: [NSLocalizedDescriptionKey: "Недоступна папка Documents"]
                )))
                return
            }

            let exportDir = docsDir.appendingPathComponent("CarLab_Exports", isDirectory: true).standardizedFileURL
            var createdTempURL: URL?
            do {
                if !FileManager.default.fileExists(atPath: exportDir.path) {
                    try FileManager.default.createDirectory(at: exportDir, withIntermediateDirectories: true)
                }
                let targetName = sanitizeFileName(fileName)
                let targetURL = exportDir.appendingPathComponent(targetName).standardizedFileURL
                guard targetURL.deletingLastPathComponent() == exportDir else {
                    throw NSError(
                        domain: "CarLabFileShare",
                        code: 3,
                        userInfo: [NSLocalizedDescriptionKey: "Недопустимое имя файла для экспорта"]
                    )
                }

                let handle = UUID().uuidString
                let tempURL = exportDir.appendingPathComponent(".export_\(handle).part").standardizedFileURL
                guard tempURL.deletingLastPathComponent() == exportDir else {
                    throw NSError(
                        domain: "CarLabFileShare",
                        code: 3,
                        userInfo: [NSLocalizedDescriptionKey: "Недопустимое имя файла для экспорта"]
                    )
                }

                guard FileManager.default.createFile(atPath: tempURL.path, contents: nil, attributes: nil) else {
                    throw NSError(
                        domain: "CarLabFileShare",
                        code: 4,
                        userInfo: [NSLocalizedDescriptionKey: "Не удалось создать временный файл экспорта"]
                    )
                }
                createdTempURL = tempURL

                let fileHandle = try FileHandle(forWritingTo: tempURL)
                let session = ExportSession(
                    handle: handle,
                    exportDir: exportDir,
                    tempURL: tempURL,
                    targetURL: targetURL,
                    fileHandle: fileHandle
                )
                activeExports[handle] = session
                completion(.success(handle))
            } catch {
                if let temp = createdTempURL {
                    try? FileManager.default.removeItem(at: temp)
                }
                completion(.failure(error))
            }
        }
    }

    public static func appendChunk(
        handle: String,
        base64Chunk: String,
        completion: @escaping (Result<Void, Error>) -> Void
    ) {
        ioQueue.async {
            guard let session = activeExports[handle], let fh = session.fileHandle else {
                completion(.failure(NSError(
                    domain: "CarLabFileShare",
                    code: 5,
                    userInfo: [NSLocalizedDescriptionKey: "Неизвестный или уже закрытый handle экспорта"]
                )))
                return
            }

            if base64Chunk.isEmpty {
                completion(.success(()))
                return
            }

            guard let chunkData = Data(base64Encoded: base64Chunk, options: [.ignoreUnknownCharacters]) else {
                activeExports.removeValue(forKey: handle)
                session.closeAndDeleteTemp()
                completion(.failure(NSError(
                    domain: "CarLabFileShare",
                    code: 1,
                    userInfo: [NSLocalizedDescriptionKey: "Некорректные данные чанка (base64)"]
                )))
                return
            }

            do {
                if #available(iOS 13.4, *) {
                    try fh.write(contentsOf: chunkData)
                } else {
                    fh.write(chunkData)
                }
                completion(.success(()))
            } catch {
                activeExports.removeValue(forKey: handle)
                session.closeAndDeleteTemp()
                completion(.failure(error))
            }
        }
    }

    public static func finishExport(
        handle: String,
        from viewController: UIViewController? = nil,
        viewControllerProvider: (() -> UIViewController?)? = nil,
        completion: @escaping (Result<String, Error>) -> Void
    ) {
        ioQueue.async {
            guard let session = activeExports.removeValue(forKey: handle) else {
                completion(.failure(NSError(
                    domain: "CarLabFileShare",
                    code: 5,
                    userInfo: [NSLocalizedDescriptionKey: "Неизвестный или уже закрытый handle экспорта"]
                )))
                return
            }

            do {
                if let fh = session.fileHandle {
                    session.fileHandle = nil
                    if #available(iOS 13.0, *) {
                        try fh.synchronize()
                        try fh.close()
                    } else {
                        fh.synchronizeFile()
                        fh.closeFile()
                    }
                }
                let fm = FileManager.default
                if fm.fileExists(atPath: session.targetURL.path) {
                    try fm.removeItem(at: session.targetURL)
                }
                try fm.moveItem(at: session.tempURL, to: session.targetURL)
            } catch {
                session.closeAndDeleteTemp()
                completion(.failure(error))
                return
            }

            presentShareSheet(
                fileURL: session.targetURL,
                from: viewController,
                viewControllerProvider: viewControllerProvider,
                completion: completion
            )
        }
    }

    public static func abortExport(handle: String, completion: (() -> Void)? = nil) {
        ioQueue.async {
            if let session = activeExports.removeValue(forKey: handle) {
                session.closeAndDeleteTemp()
            }
            completion?()
        }
    }

    public static func abortAllExports() {
        ioQueue.async {
            let sessions = Array(activeExports.values)
            activeExports.removeAll()
            for session in sessions {
                session.closeAndDeleteTemp()
            }
        }
    }

    public static func saveAndShare(
        fileName: String,
        base64Data: String,
        from viewController: UIViewController? = nil,
        viewControllerProvider: (() -> UIViewController?)? = nil,
        completion: @escaping (Result<String, Error>) -> Void
    ) {
        ioQueue.async {
            guard !hasPathTraversal(fileName) else {
                completion(.failure(NSError(
                    domain: "CarLabFileShare",
                    code: 3,
                    userInfo: [NSLocalizedDescriptionKey: "Недопустимое имя файла для экспорта"]
                )))
                return
            }
            guard let rawData = Data(base64Encoded: base64Data, options: [.ignoreUnknownCharacters]) else {
                completion(.failure(NSError(
                    domain: "CarLabFileShare",
                    code: 1,
                    userInfo: [NSLocalizedDescriptionKey: "Некорректные данные файла (base64)"]
                )))
                return
            }

            guard let docsDir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else {
                completion(.failure(NSError(
                    domain: "CarLabFileShare",
                    code: 2,
                    userInfo: [NSLocalizedDescriptionKey: "Недоступна папка Documents"]
                )))
                return
            }

            let exportDir = docsDir.appendingPathComponent("CarLab_Exports", isDirectory: true).standardizedFileURL
            do {
                if !FileManager.default.fileExists(atPath: exportDir.path) {
                    try FileManager.default.createDirectory(at: exportDir, withIntermediateDirectories: true)
                }
                let targetName = sanitizeFileName(fileName)
                let fileURL = exportDir.appendingPathComponent(targetName).standardizedFileURL
                guard fileURL.deletingLastPathComponent() == exportDir else {
                    throw NSError(
                        domain: "CarLabFileShare",
                        code: 3,
                        userInfo: [NSLocalizedDescriptionKey: "Недопустимое имя файла для экспорта"]
                    )
                }
                try rawData.write(to: fileURL, options: .atomic)
                presentShareSheet(
                    fileURL: fileURL,
                    from: viewController,
                    viewControllerProvider: viewControllerProvider,
                    completion: completion
                )
            } catch {
                completion(.failure(error))
            }
        }
    }

    private static func presentShareSheet(
        fileURL: URL,
        from viewController: UIViewController? = nil,
        viewControllerProvider: (() -> UIViewController?)? = nil,
        completion: @escaping (Result<String, Error>) -> Void
    ) {
        DispatchQueue.main.async {
            let rootVC = viewControllerProvider?() ?? viewController
            guard let hostVC = Self.topViewController(startingFrom: rootVC),
                  hostVC.viewIfLoaded?.window != nil,
                  hostVC.presentedViewController == nil,
                  !hostVC.isBeingDismissed,
                  !hostVC.isBeingPresented else {
                completion(.success(fileURL.path))
                return
            }
            var finished = false
            let finishOnce = {
                guard !finished else { return }
                finished = true
                completion(.success(fileURL.path))
            }
            let activityVC = UIActivityViewController(activityItems: [fileURL], applicationActivities: nil)
            if let popover = activityVC.popoverPresentationController {
                popover.sourceView = hostVC.view
                popover.sourceRect = CGRect(
                    x: hostVC.view.bounds.midX,
                    y: hostVC.view.bounds.midY,
                    width: 0,
                    height: 0
                )
                popover.permittedArrowDirections = []
            }
            activityVC.completionWithItemsHandler = { _, _, _, _ in
                finishOnce()
            }
            hostVC.present(activityVC, animated: true) {
                if activityVC.presentingViewController == nil {
                    finishOnce()
                }
            }
        }
    }

    private static func sanitizeFileName(_ raw: String) -> String {
        let base = URL(fileURLWithPath: raw).lastPathComponent
        let invalid = CharacterSet(charactersIn: "/\\:?*\"<>|\0").union(.controlCharacters)
        let cleaned = base.unicodeScalars
            .filter { !invalid.contains($0) }
            .map { String($0) }
            .joined()
            .trimmingCharacters(in: CharacterSet(charactersIn: ". "))
        if cleaned.isEmpty || cleaned == "." || cleaned == ".." {
            return "CarLab_Export_\(Int(Date().timeIntervalSince1970)).txt"
        }
        return cleaned
    }

    private static func topViewController(startingFrom root: UIViewController?) -> UIViewController? {
        var vc = root
        if vc == nil {
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            let keyWindow = scenes.flatMap { $0.windows }.first { $0.isKeyWindow }
            vc = keyWindow?.rootViewController
        }
        while let presented = vc?.presentedViewController {
            vc = presented
        }
        return vc
    }
}
