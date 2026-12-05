package lab3.service;

import jakarta.annotation.Priority;
import jakarta.annotation.Resource;
import jakarta.enterprise.context.ApplicationScoped;
import jakarta.enterprise.event.Observes;
import jakarta.enterprise.event.Startup;
import jakarta.interceptor.Interceptor;
import jakarta.transaction.Transactional;

import javax.sql.DataSource;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.sql.SQLException;

@ApplicationScoped
public class DatabaseSchema {

    @Resource(lookup = "java:jboss/datasources/StudentsDS")
    private DataSource dataSource;

    @Transactional(rollbackOn = {SQLException.class, IOException.class})
    void initialize(@Observes @Priority(Interceptor.Priority.APPLICATION - 100) Startup event)
            throws SQLException, IOException {
        String password = System.getenv("MSG_DB_PASSWORD");
        if (password == null || password.isBlank()) {
            throw new IllegalStateException("Не настроен MSG_DB_PASSWORD для роли rag_node");
        }
        try (var connection = dataSource.getConnection(); var statement = connection.createStatement()) {
            statement.execute("SELECT pg_advisory_xact_lock(19606001)");
            try (var setting = connection.prepareStatement("SELECT set_config('app.rag_node_password', ?, true)")) {
                setting.setString(1, password);
                setting.execute();
            }
            statement.execute(readScript("create.sql"));
        }
    }

    private static String readScript(String name) throws IOException {
        try (var stream = DatabaseSchema.class.getResourceAsStream("/META-INF/sql/" + name)) {
            if (stream == null) throw new IOException("Скрипт схемы не найден: " + name);
            return new String(stream.readAllBytes(), StandardCharsets.UTF_8);
        }
    }
}
