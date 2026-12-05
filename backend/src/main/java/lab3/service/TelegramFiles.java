package lab3.service;

import jakarta.annotation.Resource;
import jakarta.enterprise.context.ApplicationScoped;
import jakarta.inject.Inject;
import jakarta.transaction.Transactional;
import org.eclipse.microprofile.config.inject.ConfigProperty;

import javax.sql.DataSource;
import java.sql.Connection;
import java.sql.SQLException;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.regex.Pattern;

@ApplicationScoped
public class TelegramFiles {
    private static final Pattern KEY = Pattern.compile("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\\.json");

    @Resource(lookup = "java:jboss/datasources/StudentsDS")
    DataSource dataSource;
    @Inject @ConfigProperty(name = "RUSTFS_BUCKET", defaultValue = "telegram")
    String bucket;
    @Inject AuditJournal audit;

    public record FileRow(String key, String uploadedAt, String uploadedBy) {}
    public record Page(List<FileRow> items, int page, int size, long totalItems, long totalPages) {}
    public record MigrationBatch(List<FileRow> files, boolean complete) {}
    public record CatalogEvent(String action, String key) {}

    static boolean validKey(String key) {
        return key != null && KEY.matcher(key).matches();
    }

    public static void requireKey(String key) {
        if (!validKey(key)) throw new ApiException(400, "Укажите ключ выгрузки в параметре key");
    }

    @Transactional(rollbackOn = SQLException.class)
    public Page find(int page, int size, List<String> uploaders, String search, String sort, String direction)
            throws SQLException {
        if (page < 1 || size < 1 || size > 100) throw new ApiException(400, "Некорректный номер или размер страницы");
        String sortColumn = switch (sort) {
            case "uploadedAt" -> "uploaded_at";
            case "uploadedBy" -> "uploaded_by";
            case "key" -> "object_key";
            default -> throw new ApiException(400, "Некорректное поле сортировки");
        };
        String order = switch (direction) {
            case "asc" -> " ASC";
            case "desc" -> " DESC";
            default -> throw new ApiException(400, "Некорректное направление сортировки");
        };
        var parameters = new ArrayList<String>();
        parameters.add(bucket);
        String where = " WHERE bucket = ?";
        var filter = uploaders.stream().map(String::strip).filter(value -> !value.isEmpty()).distinct().toList();
        if (filter.size() > 100) throw new ApiException(400, "Слишком много администраторов в фильтре");
        if (!filter.isEmpty()) {
            where += " AND uploaded_by IN (" + String.join(", ", Collections.nCopies(filter.size(), "?")) + ")";
            parameters.addAll(filter);
        }
        if (search != null && !search.isBlank()) {
            where += " AND strpos(lower(concat_ws(' ', object_key, uploaded_by)), lower(?)) > 0";
            parameters.add(search.strip());
        }
        String nulls = "uploaded_by".equals(sortColumn) ? " NULLS LAST" : "";
        String select = "SELECT object_key, uploaded_at, uploaded_by FROM telegram_files" + where
                + " ORDER BY " + sortColumn + order + nulls + ", object_key" + order + " LIMIT ? OFFSET ?";
        try (var connection = dataSource.getConnection()) {
            long count;
            try (var statement = connection.prepareStatement("SELECT count(*) FROM telegram_files" + where)) {
                bind(statement, parameters);
                try (var result = statement.executeQuery()) {
                    result.next();
                    count = result.getLong(1);
                }
            }
            long pages = (count + size - 1) / size;
            int current = (int) Math.min(page, Math.max(1, pages));
            var items = new ArrayList<FileRow>();
            try (var statement = connection.prepareStatement(select)) {
                int parameter = bind(statement, parameters);
                statement.setInt(parameter++, size);
                statement.setLong(parameter, (current - 1L) * size);
                try (var result = statement.executeQuery()) {
                    while (result.next()) {
                        items.add(new FileRow(result.getString(1),
                                result.getObject(2, OffsetDateTime.class).toInstant().toString(), result.getString(3)));
                    }
                }
            }
            return new Page(items, current, size, count, pages);
        }
    }

    public boolean contains(String key) throws SQLException {
        requireKey(key);
        try (var connection = dataSource.getConnection();
             var statement = connection.prepareStatement(
                     "SELECT 1 FROM telegram_files WHERE bucket = ? AND object_key = ?")) {
            statement.setString(1, bucket);
            statement.setString(2, key);
            try (var result = statement.executeQuery()) {
                return result.next();
            }
        }
    }

    @Transactional(rollbackOn = SQLException.class)
    public void record(CatalogEvent event, String actor) throws SQLException {
        if (event == null || event.action() == null) throw new ApiException(400, "Укажите действие над выгрузкой");
        requireKey(event.key());
        try (var connection = dataSource.getConnection()) {
            boolean changed = switch (event.action()) {
                case "uploaded" -> insert(connection, event.key(), Instant.now(), actor);
                case "deleted" -> delete(connection, event.key());
                case "downloaded" -> false;
                default -> throw new ApiException(400, "Неизвестное действие над выгрузкой");
            };
            if (changed) audit.telegramFile(event.action(), event.key(), actor);
        }
    }

    public boolean migrationComplete() throws SQLException {
        try (var connection = dataSource.getConnection()) {
            return legacyImported(connection);
        }
    }

    @Transactional(rollbackOn = SQLException.class)
    public void importBatch(MigrationBatch batch) throws SQLException {
        if (batch == null || batch.files() == null || batch.files().size() > 100) {
            throw new ApiException(400, "Некорректная порция метаданных");
        }
        try (var connection = dataSource.getConnection()) {
            try (var lock = connection.createStatement()) {
                lock.execute("SELECT pg_advisory_xact_lock(19606003)");
            }
            if (legacyImported(connection)) return;
            for (var file : batch.files()) {
                if (file == null || file.uploadedAt() == null) {
                    throw new ApiException(400, "Для выгрузки требуется время загрузки");
                }
                requireKey(file.key());
                try {
                    insert(connection, file.key(), Instant.parse(file.uploadedAt()), file.uploadedBy());
                } catch (java.time.format.DateTimeParseException error) {
                    throw new ApiException(400, "Некорректное время загрузки");
                }
            }
            if (batch.complete()) {
                try (var statement = connection.prepareStatement("INSERT INTO telegram_catalog_imports (bucket) VALUES (?)")) {
                    statement.setString(1, bucket);
                    statement.executeUpdate();
                }
            }
        }
    }

    private static int bind(java.sql.PreparedStatement statement, List<String> parameters) throws SQLException {
        for (int i = 0; i < parameters.size(); i++) statement.setString(i + 1, parameters.get(i));
        return parameters.size() + 1;
    }

    private boolean legacyImported(Connection connection) throws SQLException {
        try (var statement = connection.prepareStatement("SELECT 1 FROM telegram_catalog_imports WHERE bucket = ?")) {
            statement.setString(1, bucket);
            try (var result = statement.executeQuery()) {
                return result.next();
            }
        }
    }

    private boolean insert(Connection connection, String key, Instant time, String uploader) throws SQLException {
        try (var statement = connection.prepareStatement("""
                INSERT INTO telegram_files (bucket, object_key, uploaded_at, uploaded_by)
                VALUES (?, ?, ?, ?) ON CONFLICT (bucket, object_key) DO NOTHING
                """)) {
            statement.setString(1, bucket);
            statement.setString(2, key);
            statement.setObject(3, time.atOffset(ZoneOffset.UTC));
            statement.setString(4, uploader);
            return statement.executeUpdate() == 1;
        }
    }

    private boolean delete(Connection connection, String key) throws SQLException {
        try (var statement = connection.prepareStatement(
                "DELETE FROM telegram_files WHERE bucket = ? AND object_key = ?")) {
            statement.setString(1, bucket);
            statement.setString(2, key);
            return statement.executeUpdate() == 1;
        }
    }
}
