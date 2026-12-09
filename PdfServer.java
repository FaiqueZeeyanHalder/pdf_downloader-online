import com.sun.net.httpserver.Headers;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.SecureRandom;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;
import java.util.Properties;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class PdfServer {

    private static final int PORT = Integer.parseInt(envOrDefault("PORT", "8080"));
    private static final long MAX_FILE_SIZE_BYTES = Long.parseLong(
            envOrDefault("MAX_FILE_SIZE_BYTES", String.valueOf(2L * 1024 * 1024 * 1024)) // 2 GB
    );
    private static final String ID_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
    private static final SecureRandom RANDOM = new SecureRandom();

    private static final Path PUBLIC_DIR = Path.of("public");
    private static final Path UPLOADS_DIR = Path.of("uploads");

    private static final String DB_URL = System.getenv("DB_URL");
    private static final String DB_USER = envOrDefault("DB_USER", "root");
    private static final String DB_PASS = envOrDefault("DB_PASS", "");

    public static void main(String[] args) throws Exception {
        Files.createDirectories(UPLOADS_DIR);

        HttpServer server = HttpServer.create(new InetSocketAddress(PORT), 0);
        server.setExecutor(Executors.newVirtualThreadPerTaskExecutor());

        server.createContext("/", PdfServer::handleHome);
        server.createContext("/style.css", PdfServer::handleCss);
        server.createContext("/upload", PdfServer::handleUpload);
        server.createContext("/download", PdfServer::handleDownload);

        server.start();
        System.out.println("PDF Drop Java server running on http://localhost:" + PORT);
        System.out.println("Storage mode: " + (useMySql() ? "MySQL (" + DB_URL + ")" : "Local metadata fallback (set DB_URL for MySQL)"));
    }

    private static boolean useMySql() {
        return DB_URL != null && !DB_URL.isBlank();
    }

    private static String envOrDefault(String key, String fallback) {
        String val = System.getenv(key);
        return (val == null || val.isBlank()) ? fallback : val;
    }

    private static void handleHome(HttpExchange ex) throws IOException {
        if (!"GET".equalsIgnoreCase(ex.getRequestMethod())) {
            sendText(ex, 405, "Method Not Allowed");
            return;
        }
        Map<String, String> query = parseQuery(ex.getRequestURI().getRawQuery());
        String mode = "download".equalsIgnoreCase(query.get("mode")) ? "download" : "upload";
        String prefillId = query.getOrDefault("id", "");
        sendHtml(ex, 200, renderPage(mode, null, null, null, 0, prefillId));
    }

    private static void handleCss(HttpExchange ex) throws IOException {
        Path cssPath = PUBLIC_DIR.resolve("style.css");
        if (!Files.exists(cssPath)) {
            sendText(ex, 404, "Not found");
            return;
        }
        byte[] bytes = Files.readAllBytes(cssPath);
        ex.getResponseHeaders().set("Content-Type", "text/css; charset=utf-8");
        ex.sendResponseHeaders(200, bytes.length);
        try (OutputStream os = ex.getResponseBody()) {
            os.write(bytes);
        }
    }

    private static void handleUpload(HttpExchange ex) throws IOException {
        if (!"POST".equalsIgnoreCase(ex.getRequestMethod())) {
            redirect(ex, "/?mode=upload");
            return;
        }

        String contentType = ex.getRequestHeaders().getFirst("Content-Type");
        String boundary = extractBoundary(contentType);
        if (boundary == null) {
            sendHtml(ex, 400, renderPage("upload", "Invalid upload request (missing multipart boundary).", null, null, 0, ""));
            return;
        }

        String id = generateId(8);
        Path targetFile = UPLOADS_DIR.resolve(id + ".pdf");

        try {
            UploadResult result = streamMultipartPdf(ex.getRequestBody(), boundary, targetFile);
            if (result.size <= 0) {
                Files.deleteIfExists(targetFile);
                sendHtml(ex, 400, renderPage("upload", "Please select a non-empty PDF file.", null, null, 0, ""));
                return;
            }
            if (!result.filename.toLowerCase().endsWith(".pdf")) {
                Files.deleteIfExists(targetFile);
                sendHtml(ex, 400, renderPage("upload", "Only PDF (.pdf) files are allowed.", null, null, 0, ""));
                return;
            }

            saveMetadata(id, result.filename, result.size, targetFile.toString());
            sendHtml(ex, 200, renderPage("upload", null, id, result.filename, result.size, ""));
        } catch (IllegalArgumentException e) {
            Files.deleteIfExists(targetFile);
            sendHtml(ex, 413, renderPage("upload", e.getMessage(), null, null, 0, ""));
        } catch (Exception e) {
            Files.deleteIfExists(targetFile);
            e.printStackTrace();
            sendHtml(ex, 500, renderPage("upload", "Upload failed: " + escapeHtml(e.getMessage()), null, null, 0, ""));
        }
    }

    private static void handleDownload(HttpExchange ex) throws IOException {
        if (!"GET".equalsIgnoreCase(ex.getRequestMethod())) {
            sendText(ex, 405, "Method Not Allowed");
            return;
        }

        Map<String, String> query = parseQuery(ex.getRequestURI().getRawQuery());
        String rawId = query.getOrDefault("id", "").trim().toUpperCase();

        if (!rawId.matches("[A-Z0-9]{6,16}")) {
            sendHtml(ex, 400, renderPage("download", "Please enter a valid file ID (6-16 letters/numbers).", null, null, 0, rawId));
            return;
        }

        try {
            FileRecord record = findMetadata(rawId);
            if (record == null) {
                sendHtml(ex, 404, renderPage("download", "No PDF found for ID: " + escapeHtml(rawId), null, null, 0, rawId));
                return;
            }

            Path filePath = Path.of(record.storagePath);
            if (!Files.exists(filePath)) {
                sendHtml(ex, 404, renderPage("download", "PDF file is missing on server.", null, null, 0, rawId));
                return;
            }

            long size = Files.size(filePath);
            String encodedName = URLEncoder.encode(record.filename, StandardCharsets.UTF_8).replace("+", "%20");
            Headers headers = ex.getResponseHeaders();
            headers.set("Content-Type", "application/pdf");
            headers.set("Content-Disposition", "attachment; filename=\"" + record.filename + "\"; filename*=UTF-8''" + encodedName);
            headers.set("Cache-Control", "no-store");

            ex.sendResponseHeaders(200, size);
            try (InputStream in = new BufferedInputStream(Files.newInputStream(filePath), 65536);
                 OutputStream out = ex.getResponseBody()) {
                in.transferTo(out);
            }
        } catch (Exception e) {
            e.printStackTrace();
            sendHtml(ex, 500, renderPage("download", "Download failed: " + escapeHtml(e.getMessage()), null, null, 0, rawId));
        }
    }

    /* Streaming multipart/form-data parser so large PDFs do not fill RAM */
    private static UploadResult streamMultipartPdf(InputStream rawIn, String boundary, Path targetFile) throws IOException {
        BufferedInputStream in = new BufferedInputStream(rawIn, 65536);
        byte[] boundaryLine = ("--" + boundary).getBytes(StandardCharsets.ISO_8859_1);
        byte[] endBoundaryMarker = ("\r\n--" + boundary).getBytes(StandardCharsets.ISO_8859_1);

        // 1. Skip preamble up to first boundary
        if (!skipToBytes(in, boundaryLine)) {
            throw new IOException("Malformed multipart stream.");
        }

        // 2. Read part headers until \r\n\r\n
        String headersText = readPartHeaders(in);
        String filename = extractFilename(headersText);
        if (filename == null) {
            throw new IOException("No file field found in upload.");
        }
        filename = sanitizeFilename(filename);

        // 3. Stream part body to disk until \r\n--<boundary>
        long totalBytes = 0;
        byte[] buffer = new byte[65536];
        int overlap = endBoundaryMarker.length;
        byte[] carry = new byte[0];

        try (OutputStream out = new BufferedOutputStream(Files.newOutputStream(targetFile), 65536)) {
            while (true) {
                int read = in.read(buffer);
                if (read == -1) {
                    if (carry.length > 0) {
                        out.write(carry);
                        totalBytes += carry.length;
                    }
                    break;
                }

                byte[] combined = new byte[carry.length + read];
                System.arraycopy(carry, 0, combined, 0, carry.length);
                System.arraycopy(buffer, 0, combined, carry.length, read);

                int idx = indexOf(combined, endBoundaryMarker);
                if (idx != -1) {
                    if (idx > 0) {
                        out.write(combined, 0, idx);
                        totalBytes += idx;
                        if (totalBytes > MAX_FILE_SIZE_BYTES) {
                            throw new IllegalArgumentException("File exceeds maximum allowed size.");
                        }
                    }
                    break;
                }

                int safeWriteLen = Math.max(0, combined.length - overlap);
                if (safeWriteLen > 0) {
                    out.write(combined, 0, safeWriteLen);
                    totalBytes += safeWriteLen;
                    if (totalBytes > MAX_FILE_SIZE_BYTES) {
                        throw new IllegalArgumentException("File exceeds maximum allowed size.");
                    }
                }
                carry = Arrays.copyOfRange(combined, safeWriteLen, combined.length);
            }
        }

        return new UploadResult(filename, totalBytes);
    }

    private static boolean skipToBytes(InputStream in, byte[] target) throws IOException {
        int matched = 0;
        int b;
        while ((b = in.read()) != -1) {
            if ((byte) b == target[matched]) {
                matched++;
                if (matched == target.length) {
                    // Consume trailing \r\n
                    in.read();
                    in.read();
                    return true;
                }
            } else {
                matched = ((byte) b == target[0]) ? 1 : 0;
            }
        }
        return false;
    }

    private static String readPartHeaders(InputStream in) throws IOException {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        int state = 0;
        int b;
        while ((b = in.read()) != -1) {
            baos.write(b);
            if (baos.size() > 16384) {
                throw new IOException("Part headers too large.");
            }
            if ((state == 0 && b == '\r') || (state == 2 && b == '\r')) state++;
            else if ((state == 1 && b == '\n')) state++;
            else if (state == 3 && b == '\n') break;
            else state = (b == '\r') ? 1 : 0;
        }
        return baos.toString(StandardCharsets.UTF_8);
    }

    private static int indexOf(byte[] haystack, byte[] needle) {
        outer:
        for (int i = 0; i <= haystack.length - needle.length; i++) {
            for (int j = 0; j < needle.length; j++) {
                if (haystack[i + j] != needle[j]) continue outer;
            }
            return i;
        }
        return -1;
    }

    /* MySQL + fallback metadata persistence */
    private static void saveMetadata(String id, String filename, long size, String storagePath) throws SQLException, IOException {
        if (useMySql()) {
            String sql = "INSERT INTO pdf_files (id, original_filename, file_size, storage_path) VALUES (?, ?, ?, ?)";
            try (Connection conn = DriverManager.getConnection(DB_URL, DB_USER, DB_PASS);
                 PreparedStatement ps = conn.prepareStatement(sql)) {
                ps.setString(1, id);
                ps.setString(2, filename);
                ps.setLong(3, size);
                ps.setString(4, storagePath);
                ps.executeUpdate();
            }
            return;
        }

        Properties props = new Properties();
        props.setProperty("id", id);
        props.setProperty("filename", filename);
        props.setProperty("size", String.valueOf(size));
        props.setProperty("storagePath", storagePath);
        try (OutputStream out = Files.newOutputStream(UPLOADS_DIR.resolve(id + ".meta"))) {
            props.store(out, "PDF Drop metadata");
        }
    }

    private static FileRecord findMetadata(String id) throws SQLException, IOException {
        if (useMySql()) {
            String sql = "SELECT id, original_filename, file_size, storage_path FROM pdf_files WHERE id = ?";
            try (Connection conn = DriverManager.getConnection(DB_URL, DB_USER, DB_PASS);
                 PreparedStatement ps = conn.prepareStatement(sql)) {
                ps.setString(1, id);
                try (ResultSet rs = ps.executeQuery()) {
                    if (!rs.next()) return null;
                    return new FileRecord(
                            rs.getString("id"),
                            rs.getString("original_filename"),
                            rs.getLong("file_size"),
                            rs.getString("storage_path")
                    );
                }
            }
        }

        Path metaPath = UPLOADS_DIR.resolve(id + ".meta");
        if (!Files.exists(metaPath)) return null;
        Properties props = new Properties();
        try (InputStream in = Files.newInputStream(metaPath)) {
            props.load(in);
        }
        return new FileRecord(
                props.getProperty("id"),
                props.getProperty("filename"),
                Long.parseLong(props.getProperty("size", "0")),
                props.getProperty("storagePath")
        );
    }

    /* Pure HTML/CSS rendering (zero JavaScript) */
    private static String renderPage(String mode, String error, String uploadedId, String uploadedName, long uploadedSize, String prefillId) {
        boolean isUpload = !"download".equals(mode);
        StringBuilder sb = new StringBuilder();
        sb.append("<!DOCTYPE html><html lang=\"en\"><head>")
          .append("<meta charset=\"UTF-8\">")
          .append("<meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\">")
          .append("<title>PDF Share</title>")
          .append("<link rel=\"stylesheet\" href=\"/style.css\">")
          .append("</head><body><div class=\"container\">")
          .append("<h1>PDF Share</h1>")
          .append("<p class=\"subtitle\">Upload a PDF to get a unique ID, or enter an ID to download.</p>")
          .append("<div class=\"tabs\">")
          .append("<a href=\"/?mode=upload\" class=\"tab").append(isUpload ? " active" : "").append("\">Upload</a>")
          .append("<a href=\"/?mode=download\" class=\"tab").append(!isUpload ? " active" : "").append("\">Download</a>")
          .append("</div>");

        if (isUpload) {
            sb.append("<form action=\"/upload\" method=\"POST\" enctype=\"multipart/form-data\">")
              .append("<label for=\"pdf-file\">Select PDF File</label>")
              .append("<input id=\"pdf-file\" name=\"file\" type=\"file\" accept=\".pdf,application/pdf\" required>")
              .append("<button type=\"submit\">Upload PDF</button>")
              .append("</form>");

            if (uploadedId != null) {
                sb.append("<div class=\"result\">")
                  .append("<strong>Uploaded!</strong> Your Unique ID:")
                  .append("<span class=\"result-id\">").append(escapeHtml(uploadedId)).append("</span>")
                  .append("<div>").append(escapeHtml(uploadedName))
                  .append(" (").append(formatBytes(uploadedSize)).append(")</div>")
                  .append("<div style=\"margin-top:8px\"><a href=\"/download?id=").append(escapeHtml(uploadedId)).append("\">Download this PDF</a></div>")
                  .append("</div>");
            }
        } else {
            sb.append("<form action=\"/download\" method=\"GET\">")
              .append("<label for=\"id-input\">Enter Unique ID</label>")
              .append("<input id=\"id-input\" name=\"id\" type=\"text\" placeholder=\"e.g. A9X4K2M8\" value=\"")
              .append(escapeHtml(prefillId)).append("\" maxlength=\"16\" required>")
              .append("<button type=\"submit\">Download PDF</button>")
              .append("</form>");
        }

        if (error != null) {
            sb.append("<div class=\"error\">").append(escapeHtml(error)).append("</div>");
        }

        sb.append("</div></body></html>");
        return sb.toString();
    }

    private static String generateId(int length) {
        StringBuilder sb = new StringBuilder(length);
        for (int i = 0; i < length; i++) {
            sb.append(ID_ALPHABET.charAt(RANDOM.nextInt(ID_ALPHABET.length())));
        }
        return sb.toString();
    }

    private static String extractBoundary(String contentType) {
        if (contentType == null) return null;
        Matcher m = Pattern.compile("boundary=([^;\\s]+)").matcher(contentType);
        if (!m.find()) return null;
        return m.group(1).replace("\"", "");
    }

    private static String extractFilename(String headers) {
        Matcher m = Pattern.compile("filename=\"([^\"]*)\"").matcher(headers);
        return m.find() ? m.group(1) : null;
    }

    private static String sanitizeFilename(String name) {
        String base = Path.of(name).getFileName().toString().replaceAll("[^\\w.\\- ()]", "_");
        return base.isBlank() ? "document.pdf" : base;
    }

    private static Map<String, String> parseQuery(String rawQuery) {
        Map<String, String> map = new HashMap<>();
        if (rawQuery == null || rawQuery.isBlank()) return map;
        for (String pair : rawQuery.split("&")) {
            int eq = pair.indexOf('=');
            if (eq > 0) {
                String k = URLDecoder.decode(pair.substring(0, eq), StandardCharsets.UTF_8);
                String v = URLDecoder.decode(pair.substring(eq + 1), StandardCharsets.UTF_8);
                map.put(k, v);
            }
        }
        return map;
    }

    private static String formatBytes(long bytes) {
        if (bytes < 1024) return bytes + " B";
        double kb = bytes / 1024.0;
        if (kb < 1024) return String.format("%.1f KB", kb);
        double mb = kb / 1024.0;
        if (mb < 1024) return String.format("%.2f MB", mb);
        return String.format("%.2f GB", mb / 1024.0);
    }

    private static String escapeHtml(String s) {
        if (s == null) return "";
        return s.replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;")
                .replace("\"", "&quot;");
    }

    private static void sendHtml(HttpExchange ex, int status, String html) throws IOException {
        byte[] bytes = html.getBytes(StandardCharsets.UTF_8);
        ex.getResponseHeaders().set("Content-Type", "text/html; charset=utf-8");
        ex.sendResponseHeaders(status, bytes.length);
        try (OutputStream os = ex.getResponseBody()) {
            os.write(bytes);
        }
    }

    private static void sendText(HttpExchange ex, int status, String text) throws IOException {
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        ex.getResponseHeaders().set("Content-Type", "text/plain; charset=utf-8");
        ex.sendResponseHeaders(status, bytes.length);
        try (OutputStream os = ex.getResponseBody()) {
            os.write(bytes);
        }
    }

    private static void redirect(HttpExchange ex, String location) throws IOException {
        ex.getResponseHeaders().set("Location", location);
        ex.sendResponseHeaders(302, -1);
        ex.close();
    }

    private record UploadResult(String filename, long size) {}
    private record FileRecord(String id, String filename, long size, String storagePath) {}
}
