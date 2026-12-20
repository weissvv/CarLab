package io.github.weissvv.carlab.ble

interface ElmTransport {
    val isConnected: Boolean
    val consecutiveZeroRxTimeouts: Int

    fun sendSync(
        command: String,
        timeoutMs: Int = 1200,
        fromBackground: Boolean = true
    ): Result<CommandResponse>

    fun interruptForegroundPendingForBackground(needsDrainDelay: Boolean = true)

    fun interruptBackgroundPendingForForeground()

    fun setBackgroundSessionActive(active: Boolean)
}
