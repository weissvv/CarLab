import Foundation
import UIKit

public enum FileShareHelper {

    public static func saveAndShare(
        fileName: String,
        base64Data: String,
        from viewController: UIViewController? = nil,
        viewControllerProvider: (() -> UIViewController?)? = nil,
        completion: @escaping (Result<String, Error>) -> Void
    ) {
        DispatchQueue.global(qos: .userInitiated).async {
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
            } catch {
                completion(.failure(error))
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
