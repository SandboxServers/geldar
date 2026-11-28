package dev.geldar.neoforge;

/**
 * One line of the block-owner file: {@code {"w":world,"x":x,"y":y,"z":z,"o":owner-or-null,"b":block-or-null}}. A
 * hand-written codec, so the mod adds no JSON dependency. {@link #decode} returns null for anything it does not
 * accept, which is how a torn or corrupt line shows up.
 */
final class BlockOwnerLine {
    private static final char[] HEX = "0123456789abcdef".toCharArray();

    private BlockOwnerLine() {}

    static String encode(BlockOwnerStore.Entry e) {
        StringBuilder b = new StringBuilder(96);
        b.append("{\"w\":");
        quote(b, e.world());
        b.append(",\"x\":").append(e.x());
        b.append(",\"y\":").append(e.y());
        b.append(",\"z\":").append(e.z());
        b.append(",\"o\":");
        quoteOrNull(b, e.owner());
        b.append(",\"b\":");
        quoteOrNull(b, e.block());
        return b.append('}').toString();
    }

    static BlockOwnerStore.Entry decode(String line) {
        try {
            return parse(line);
        } catch (RuntimeException malformed) {
            return null;
        }
    }

    private static BlockOwnerStore.Entry parse(String s) {
        Cursor c = new Cursor(s);
        c.expect('{');
        String world = null;
        String owner = null;
        String block = null;
        Integer x = null;
        Integer y = null;
        Integer z = null;
        boolean hasOwner = false;
        boolean hasBlock = false;
        boolean first = true;
        while (!c.eat('}')) {
            if (!first) {
                c.expect(',');
            }
            first = false;
            String key = c.string();
            c.expect(':');
            switch (key) {
                case "w" -> world = c.string();
                case "x" -> x = c.integer();
                case "y" -> y = c.integer();
                case "z" -> z = c.integer();
                case "o" -> {
                    owner = c.nullableString();
                    hasOwner = true;
                }
                case "b" -> {
                    block = c.nullableString();
                    hasBlock = true;
                }
                default -> throw new IllegalArgumentException("unknown key");
            }
        }
        if (!c.atEnd() || world == null || x == null || y == null || z == null || !hasOwner || !hasBlock) {
            throw new IllegalArgumentException("incomplete line");
        }
        return new BlockOwnerStore.Entry(world, x, y, z, owner, block);
    }

    private static void quoteOrNull(StringBuilder b, String value) {
        if (value == null) {
            b.append("null");
        } else {
            quote(b, value);
        }
    }

    private static void quote(StringBuilder b, String value) {
        b.append('"');
        for (int i = 0; i < value.length(); i++) {
            char ch = value.charAt(i);
            if (ch == '"' || ch == '\\') {
                b.append('\\').append(ch);
            } else if (ch < 0x20) {
                b.append("\\u00").append(HEX[ch >> 4]).append(HEX[ch & 0xF]);
            } else {
                b.append(ch);
            }
        }
        b.append('"');
    }

    /** A forward-only reader over one line; every failure throws, and {@link #parse} turns it into null. */
    private static final class Cursor {
        private final String s;
        private int i;

        Cursor(String s) {
            this.s = s;
        }

        boolean eat(char ch) {
            if (i < s.length() && s.charAt(i) == ch) {
                i++;
                return true;
            }
            return false;
        }

        void expect(char ch) {
            if (!eat(ch)) {
                throw new IllegalArgumentException("expected a delimiter");
            }
        }

        boolean atEnd() {
            return i == s.length();
        }

        String nullableString() {
            if (s.startsWith("null", i)) {
                i += 4;
                return null;
            }
            return string();
        }

        String string() {
            expect('"');
            StringBuilder out = new StringBuilder();
            while (true) {
                char ch = s.charAt(i++);
                if (ch == '"') {
                    return out.toString();
                }
                if (ch != '\\') {
                    out.append(ch);
                    continue;
                }
                char esc = s.charAt(i++);
                switch (esc) {
                    case '"', '\\', '/' -> out.append(esc);
                    case 'n' -> out.append('\n');
                    case 't' -> out.append('\t');
                    case 'r' -> out.append('\r');
                    case 'b' -> out.append('\b');
                    case 'f' -> out.append('\f');
                    case 'u' -> {
                        out.append((char) Integer.parseInt(s.substring(i, i + 4), 16));
                        i += 4;
                    }
                    default -> throw new IllegalArgumentException("bad escape");
                }
            }
        }

        int integer() {
            int start = i;
            eat('-');
            while (i < s.length() && Character.isDigit(s.charAt(i))) {
                i++;
            }
            return Integer.parseInt(s.substring(start, i));
        }
    }
}
