package lab3.service;

import jakarta.annotation.Resource;
import jakarta.enterprise.context.ApplicationScoped;
import jakarta.transaction.Transactional;
import javax.sql.DataSource;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.sql.SQLException;

@ApplicationScoped
public class CsvExport {
    @Resource(lookup = "java:jboss/datasources/StudentsDS")
    DataSource db;

    public enum Catalog {
        STUDENTS("SELECT id, name, group_name AS \"group\", dormitory, room, movein_date AS \"moveinDate\", country, notes, revision FROM students"),
        USERS("SELECT id, username, email, role FROM users");

        final String sql;
        Catalog(String sql) {
            this.sql = "SELECT count(*) OVER (), row_to_json(item) FROM (" + sql + ") item ORDER BY id";
        }
    }

    @Transactional(rollbackOn = IOException.class)
    public void write(Catalog catalog, OutputStream output) throws IOException {
        var writer = new BufferedWriter(new OutputStreamWriter(output, StandardCharsets.UTF_8));
        try (var conn = db.getConnection(); var query = conn.prepareStatement(catalog.sql)) {
            query.setFetchSize(500);
            try (var rows = query.executeQuery()) {
                boolean available = rows.next();
                writer.write(available ? rows.getString(1) : "0");
                writer.write('\n');
                writer.flush();
                while (available) {
                    writer.write(rows.getString(2));
                    writer.write('\n');
                    available = rows.next();
                }
                writer.flush();
            }
        } catch (SQLException error) {
            throw new IOException("Ошибка чтения каталога", error);
        }
    }
}
