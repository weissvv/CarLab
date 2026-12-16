# Сохраняем Capacitor-плагин CarLab, его @PluginMethod / @PermissionCallback, FGS и FileProvider при R8/ProGuard
-keepattributes RuntimeVisibleAnnotations
-keep @com.getcapacitor.annotation.CapacitorPlugin class * {
    public *;
    @com.getcapacitor.PluginMethod <methods>;
    @com.getcapacitor.annotation.PermissionCallback <methods>;
}
-keep class io.github.weissvv.carlab.ble.M73BlePlugin {
    public *;
    @com.getcapacitor.PluginMethod <methods>;
    @com.getcapacitor.annotation.PermissionCallback <methods>;
}
-keep class io.github.weissvv.carlab.ble.M73ForegroundService { *; }
-keep class io.github.weissvv.carlab.ble.M73FileProvider { *; }
