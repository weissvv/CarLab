import Foundation

public typealias ElmCommandResult = Result<(response: String, rttMs: Int, zeroRxTimeouts: Int), Error>

public protocol ElmTransport: AnyObject {
    var isConnected: Bool { get }
    var consecutiveZeroRxTimeouts: Int { get }

    func sendSync(
        command: String,
        timeoutMs: Int,
        fromBackground: Bool
    ) -> ElmCommandResult

    func interruptForegroundPendingForBackground(needsDrainDelay: Bool)

    func interruptBackgroundPendingForForeground()

    func setBackgroundSessionActive(_ active: Bool)
}

public extension ElmTransport {
    func sendSync(
        command: String,
        timeoutMs: Int = 1200,
        fromBackground: Bool = true
    ) -> ElmCommandResult {
        sendSync(command: command, timeoutMs: timeoutMs, fromBackground: fromBackground)
    }

    func interruptForegroundPendingForBackground() {
        interruptForegroundPendingForBackground(needsDrainDelay: true)
    }
}
