package io.github.weissvv.prioradiagm73.ble

sealed class M73BleError(message: String) : Exception(message) {
    class NotConnected : M73BleError("Адаптер не подключен")
    class Disconnected : M73BleError("Связь с адаптером потеряна")
    class Timeout(val cmd: String, val zeroRxCount: Int = 1) :
        M73BleError("Таймаут ответа от ELM327 на команду: $cmd")
    class BgHandoff : M73BleError("BG_HANDOFF")
    class Busy : M73BleError("Канал BLE занят")
    class ScanError(msg: String) : M73BleError(msg)
    class PortDiscoveryFailed(msg: String) : M73BleError(msg)

    val isBgHandoff: Boolean
        get() = this is BgHandoff

    val timeoutZeroRxCount: Int?
        get() = (this as? Timeout)?.zeroRxCount
}
