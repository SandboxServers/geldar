package dev.geldar.neoforge;

import java.io.IOException;
import java.io.Reader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Properties;
import java.util.function.Function;

/**
 * The block-owner record's settings, read from the same file and environment as {@link ExportConfig}. Off unless
 * {@code blockowner.enabled} is true AND the export is enabled: a jar update alone changes nothing. Environment
 * variables win over the properties file. A bad cap leaves the feature off and logs one warning per problem.
 */
public record BlockOwnerConfig(boolean enabled, int maxChunks, int maxEntries) {
    public static final String ENABLED_ENV = "GELDAR_NEOFORGE_BLOCKOWNER";
    public static final String ENABLED_KEY = "blockowner.enabled";
    public static final String MAX_CHUNKS_KEY = "blockowner.max.chunks";
    public static final String MAX_ENTRIES_KEY = "blockowner.max.entries";

    public static BlockOwnerConfig disabled() {
        return new BlockOwnerConfig(false, BlockOwnerStore.MAX_CHUNKS, BlockOwnerStore.MAX_ENTRIES);
    }

    /** Reads the export's properties file (absent means no file) and the environment. Never throws. */
    public static BlockOwnerConfig load(
            ExportConfig export, Path file, Function<String, String> env, OperatorSink log) {
        return resolve(export.enabled(), readFile(file, log), env, log);
    }

    static BlockOwnerConfig resolve(
            boolean exportEnabled, Properties file, Function<String, String> env, OperatorSink log) {
        String enabled = first(env.apply(ENABLED_ENV), file.getProperty(ENABLED_KEY), "false");
        if (!"true".equalsIgnoreCase(enabled)) {
            return disabled();
        }
        if (!exportEnabled) {
            log.warn("geldar_neoforge block owner not started: export.enabled is not true");
            return disabled();
        }
        List<String> problems = new ArrayList<>();
        int chunks = cap(file.getProperty(MAX_CHUNKS_KEY), BlockOwnerStore.MAX_CHUNKS, MAX_CHUNKS_KEY, problems);
        int entries = cap(file.getProperty(MAX_ENTRIES_KEY), BlockOwnerStore.MAX_ENTRIES, MAX_ENTRIES_KEY, problems);
        if (!problems.isEmpty()) {
            for (String problem : problems) {
                log.warn("geldar_neoforge block owner not started: " + problem);
            }
            return disabled();
        }
        return new BlockOwnerConfig(true, chunks, entries);
    }

    /** Never prints paths: the operator sees only whether the feature is on and its caps. */
    @Override
    public String toString() {
        return "BlockOwnerConfig[enabled=" + enabled + ", maxChunks=" + maxChunks + ", maxEntries=" + maxEntries + "]";
    }

    /** A whole number from 1 up to the store's own bound; blank means the bound. Any other value is a problem. */
    private static int cap(String text, int bound, String key, List<String> problems) {
        if (text == null || text.isBlank()) {
            return bound;
        }
        try {
            int value = Integer.parseInt(text.trim());
            if (value >= 1 && value <= bound) {
                return value;
            }
        } catch (NumberFormatException e) {
            // reported below
        }
        problems.add(key + " must be a whole number from 1 to " + bound);
        return bound;
    }

    private static Properties readFile(Path file, OperatorSink log) {
        Properties props = new Properties();
        if (!Files.exists(file)) {
            return props;
        }
        try (Reader reader = Files.newBufferedReader(file, StandardCharsets.UTF_8)) {
            props.load(reader);
            return props;
        } catch (IOException | IllegalArgumentException e) {
            log.warn("geldar_neoforge config file cannot be read (" + e.getClass().getSimpleName() + "); the environment is used alone");
            return new Properties();
        }
    }

    /** The first value that is not blank, trimmed; null when all are blank. */
    private static String first(String... values) {
        for (String value : values) {
            if (value != null && !value.isBlank()) {
                return value.trim();
            }
        }
        return null;
    }
}
