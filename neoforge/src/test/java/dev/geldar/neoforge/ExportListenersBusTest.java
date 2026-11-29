package dev.geldar.neoforge;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;

import dev.geldar.core.InMemoryEventPublisher;
import java.time.Instant;
import net.neoforged.bus.api.BusBuilder;
import net.neoforged.bus.api.IEventBus;
import org.junit.jupiter.api.Test;

/**
 * The export's setup on a real NeoForge event bus, with the node's env: export on, shard nf. The live node logged
 * 'export enabled' and then a setup NullPointerException, so the listeners must register without throwing. No event
 * is fired and no server runs.
 */
class ExportListenersBusTest {
    private static final Instant AT = Instant.parse("2026-11-29T12:00:00Z");

    private static final class Quiet implements OperatorSink {
        @Override
        public void info(String message) {}

        @Override
        public void warn(String message) {}
    }

    @Test
    void theExportListenersRegisterOnARealBusWithoutThrowing() {
        ExportConfig on = new ExportConfig(true, "nats://example.invalid:4222", "nf", null, null, 10);
        Quiet sink = new Quiet();
        ExportLifecycle lifecycle = new ExportLifecycle(on, (c, log) -> new InMemoryEventPublisher(), sink);
        ExportHandlers handlers = new ExportHandlers(lifecycle, on.shard(), () -> AT, sink);
        IEventBus bus = BusBuilder.builder().build();
        assertDoesNotThrow(
                () -> ExportListeners.install(on, ExportListeners.neoForgeBus(bus), handlers, sink),
                "installing the export listeners on a real bus must not throw");
    }
}
