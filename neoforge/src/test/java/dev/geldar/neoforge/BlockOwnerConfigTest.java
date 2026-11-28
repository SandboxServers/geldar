package dev.geldar.neoforge;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.List;
import java.util.Properties;
import java.util.function.Function;
import org.junit.jupiter.api.Test;

class BlockOwnerConfigTest {
    private static final Function<String, String> NO_ENV = name -> null;

    private final List<String> warnings = new ArrayList<>();
    private final OperatorSink sink = new OperatorSink() {
        @Override
        public void info(String message) {}

        @Override
        public void warn(String message) {
            warnings.add(message);
        }
    };

    private static Properties props(String... pairs) {
        Properties props = new Properties();
        for (int i = 0; i < pairs.length; i += 2) {
            props.setProperty(pairs[i], pairs[i + 1]);
        }
        return props;
    }

    private static Function<String, String> env(String name, String value) {
        return key -> name.equals(key) ? value : null;
    }

    @Test
    void defaultIsOff() {
        BlockOwnerConfig config = BlockOwnerConfig.resolve(true, new Properties(), NO_ENV, sink);

        assertFalse(config.enabled());
        assertEquals(List.of(), warnings);
    }

    @Test
    void needsBothTheExportAndTheBlockOwnerFlag() {
        assertFalse(BlockOwnerConfig.resolve(false, props("blockowner.enabled", "true"), NO_ENV, sink).enabled());
        assertEquals(1, warnings.size());
        assertFalse(BlockOwnerConfig.resolve(true, new Properties(), NO_ENV, sink).enabled());
        assertTrue(BlockOwnerConfig.resolve(true, props("blockowner.enabled", "true"), NO_ENV, sink).enabled());
    }

    @Test
    void environmentOverridesTheFile() {
        String key = BlockOwnerConfig.ENABLED_ENV;

        assertTrue(BlockOwnerConfig.resolve(true, new Properties(), env(key, "true"), sink).enabled());
        assertFalse(BlockOwnerConfig.resolve(true, props("blockowner.enabled", "true"), env(key, "false"), sink)
                .enabled());
    }

    @Test
    void capsComeFromTheFileAndABadCapLeavesItOff() {
        BlockOwnerConfig config = BlockOwnerConfig.resolve(
                true, props("blockowner.enabled", "true", "blockowner.max.chunks", "128"), NO_ENV, sink);
        assertEquals(128, config.maxChunks());
        assertEquals(BlockOwnerStore.MAX_ENTRIES, config.maxEntries());

        BlockOwnerConfig zero = BlockOwnerConfig.resolve(
                true, props("blockowner.enabled", "true", "blockowner.max.chunks", "0"), NO_ENV, sink);
        assertFalse(zero.enabled());
        BlockOwnerConfig tooMany = BlockOwnerConfig.resolve(
                true, props("blockowner.enabled", "true", "blockowner.max.entries", "99999999"), NO_ENV, sink);
        assertFalse(tooMany.enabled());
        assertEquals(2, warnings.size());
    }
}
