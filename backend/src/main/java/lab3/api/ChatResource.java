package lab3.api;

import jakarta.annotation.Resource;
import jakarta.enterprise.context.RequestScoped;
import jakarta.json.Json;
import jakarta.json.JsonArray;
import jakarta.json.JsonObject;
import jakarta.ws.rs.Consumes;
import jakarta.ws.rs.DELETE;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.PATCH;
import jakarta.ws.rs.POST;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.PathParam;
import jakarta.ws.rs.Produces;
import jakarta.ws.rs.core.Context;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.SecurityContext;
import jakarta.ws.rs.core.Response;
import lab3.service.ApiException;
import org.eclipse.microprofile.openapi.annotations.security.SecurityRequirement;

import javax.sql.DataSource;
import java.io.StringReader;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;

@Path("/chats")
@RequestScoped
@Produces(MediaType.APPLICATION_JSON)
@SecurityRequirement(name = "bearer")
public class ChatResource {

    public record ChatName(String name) {}
    public record Chat(long id, String name, String createdAt) {}
    public record ToolEvent(String phase, String callId, String batchId, String query, String name, JsonObject arguments) {}
    public record NewMessage(String role, String content, JsonArray matches, ToolEvent tool) {}
    public record Message(long id, String role, String content, String createdAt, JsonArray matches, ToolEvent tool) {}

    @Resource(lookup = "java:jboss/datasources/StudentsDS")
    private DataSource dataSource;

    @Context
    private SecurityContext security;

    @GET
    public List<Chat> chats() throws SQLException {
        var chats = new ArrayList<Chat>();
        try (var connection = dataSource.getConnection();
             var statement = connection.prepareStatement("""
                     SELECT id, name, created_at FROM chats
                     WHERE user_id = ?
                     ORDER BY created_at DESC, id DESC
                     """)) {
            statement.setLong(1, userId());
            try (var rows = statement.executeQuery()) {
                while (rows.next()) {
                    chats.add(new Chat(rows.getLong("id"), rows.getString("name"),
                            rows.getObject("created_at", OffsetDateTime.class).toString()));
                }
            }
        }
        return chats;
    }

    @POST
    @Consumes(MediaType.APPLICATION_JSON)
    public Response create(ChatName request) throws SQLException {
        String name = request == null || request.name() == null ? null : validateName(request);
        try (var connection = dataSource.getConnection();
             var statement = connection.prepareStatement("""
                     INSERT INTO chats (user_id, name) VALUES (?, ?)
                     RETURNING id, name, created_at
                     """)) {
            statement.setLong(1, userId());
            statement.setString(2, name);
            try (var rows = statement.executeQuery()) {
                rows.next();
                var chat = new Chat(rows.getLong("id"), rows.getString("name"),
                        rows.getObject("created_at", OffsetDateTime.class).toString());
                return Response.status(Response.Status.CREATED).entity(chat).build();
            }
        }
    }

    @PATCH
    @Path("/{id}")
    @Consumes(MediaType.APPLICATION_JSON)
    public Chat rename(@PathParam("id") long chatId, ChatName request) throws SQLException {
        String name = validateName(request);
        try (var connection = dataSource.getConnection();
             var statement = connection.prepareStatement("""
                     UPDATE chats SET name = ?
                     WHERE id = ? AND user_id = ?
                     RETURNING id, name, created_at
                     """)) {
            statement.setString(1, name);
            statement.setLong(2, chatId);
            statement.setLong(3, userId());
            try (var rows = statement.executeQuery()) {
                if (!rows.next()) throw new ApiException(404, "Чат не найден");
                return new Chat(rows.getLong("id"), rows.getString("name"),
                        rows.getObject("created_at", OffsetDateTime.class).toString());
            }
        }
    }

    @DELETE
    @Path("/{id}")
    public void delete(@PathParam("id") long chatId) throws SQLException {
        try (var connection = dataSource.getConnection();
             var statement = connection.prepareStatement("DELETE FROM chats WHERE id = ? AND user_id = ?")) {
            statement.setLong(1, chatId);
            statement.setLong(2, userId());
            if (statement.executeUpdate() == 0) throw new ApiException(404, "Чат не найден");
        }
    }

    private static String validateName(ChatName request) {
        String name = request == null || request.name() == null ? "" : request.name().strip();
        if (name.isBlank() || name.length() > 400) {
            throw new ApiException(400, "Введите название чата длиной от 1 до 400 символов");
        }
        return name;
    }

    @POST
    @Path("/{id}/messages")
    @Consumes(MediaType.APPLICATION_JSON)
    public Response appendMessage(@PathParam("id") long chatId, NewMessage message) throws SQLException {
        validateMessage(message);
        try (var connection = dataSource.getConnection();
             var statement = connection.prepareStatement("""
                     INSERT INTO chat_messages (chat_id, role, content, matches, tool)
                     SELECT chat.id, ?, ?, CAST(? AS jsonb), CAST(? AS jsonb) FROM chats AS chat
                     WHERE chat.id = ? AND chat.user_id = ?
                     FOR KEY SHARE OF chat
                     RETURNING id, role, content, created_at, matches, tool
                     """)) {
            statement.setString(1, message.role());
            statement.setString(2, message.content());
            statement.setString(3, message.matches() == null ? null : message.matches().toString());
            statement.setString(4, toolJson(message.tool()));
            statement.setLong(5, chatId);
            statement.setLong(6, userId());
            try (var rows = statement.executeQuery()) {
                if (!rows.next()) throw new ApiException(404, "Чат не найден");
                return Response.status(Response.Status.CREATED).entity(readMessage(rows)).build();
            }
        }
    }

    @GET
    @Path("/{id}/messages")
    public List<Message> messages(@PathParam("id") long chatId) throws SQLException {
        var messages = new ArrayList<Message>();
        try (var connection = dataSource.getConnection();
             var statement = connection.prepareStatement("""
                     SELECT message.id, message.role, message.content, message.created_at, message.matches, message.tool
                     FROM chats AS chat
                     LEFT JOIN chat_messages AS message ON message.chat_id = chat.id
                     WHERE chat.id = ? AND chat.user_id = ?
                     ORDER BY message.created_at, message.id
                     """)) {
            statement.setLong(1, chatId);
            statement.setLong(2, userId());
            try (var rows = statement.executeQuery()) {
                if (!rows.next()) throw new ApiException(404, "Чат не найден");
                do {
                    if (rows.getObject("id") == null) break;
                    messages.add(readMessage(rows));
                } while (rows.next());
            }
        }
        return messages;
    }

    private static void validateMessage(NewMessage message) {
        if (message == null || (!"user".equals(message.role()) && !"assistant".equals(message.role()))
                || message.content() == null || message.content().indexOf(0) >= 0
                || ("user".equals(message.role()) && (message.matches() != null || message.tool() != null
                    || message.content().codePointCount(0, message.content().length()) > 1500))) {
            throw new ApiException(400, "Некорректное сообщение чата");
        }
        var tool = message.tool();
        boolean call = tool != null && "call".equals(tool.phase());
        if (tool != null && ((!call && !"result".equals(tool.phase())) || !validToolId(tool.callId())
                || !validToolId(tool.batchId()) || tool.query() == null || tool.query().isBlank()
                || tool.query().indexOf(0) >= 0 || tool.query().codePointCount(0, tool.query().length()) > 1500
                || (tool.name() != null && !List.of("rag_search", "rag_message_context").contains(tool.name()))
                || (call && message.matches() != null))) {
            throw new ApiException(400, "Некорректный вызов инструмента");
        }
        if (!call && message.content().isBlank()) {
            throw new ApiException(400, "Некорректное сообщение чата");
        }
    }

    private static boolean validToolId(String value) {
        return value != null && !value.isBlank() && value.length() <= 256 && value.indexOf(0) < 0;
    }

    private static String toolJson(ToolEvent tool) {
        if (tool == null) return null;
        var builder = Json.createObjectBuilder().add("phase", tool.phase()).add("callId", tool.callId())
                .add("batchId", tool.batchId()).add("query", tool.query());
        if (tool.name() != null) builder.add("name", tool.name());
        if (tool.arguments() != null) builder.add("arguments", tool.arguments());
        return builder.build().toString();
    }

    private static Message readMessage(ResultSet row) throws SQLException {
        String storedMatches = row.getString("matches");
        JsonArray matches = null;
        if (storedMatches != null) {
            try (var reader = Json.createReader(new StringReader(storedMatches))) {
                matches = reader.readArray();
            }
        }
        ToolEvent tool = null;
        String storedTool = row.getString("tool");
        if (storedTool != null) {
            try (var reader = Json.createReader(new StringReader(storedTool))) {
                var value = reader.readObject();
                tool = new ToolEvent(value.getString("phase"), value.getString("callId"),
                        value.getString("batchId"), value.getString("query"), value.getString("name", null),
                        value.getJsonObject("arguments"));
            }
        }
        return new Message(row.getLong("id"), row.getString("role"), row.getString("content"),
                row.getObject("created_at", OffsetDateTime.class).toString(), matches, tool);
    }

    private long userId() {
        return ((AuthFilter.UserPrincipal) security.getUserPrincipal()).id();
    }
}
