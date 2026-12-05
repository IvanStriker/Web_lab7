package lab3.service;

import jakarta.enterprise.context.ApplicationScoped;
import jakarta.persistence.EntityManager;
import jakarta.persistence.PersistenceContext;
import jakarta.persistence.Query;
import jakarta.transaction.Transactional;
import lab3.dto.AuditQuery;

import java.sql.Timestamp;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Map;
import java.util.List;
import java.util.UUID;

@ApplicationScoped
public class AuditJournal {
    private static final String SELECT = "SELECT sequence, event_id, action, student_id, actor, happened_at, student_count, user_login, entity, telegram_key ";
    private static final Map<String, String> SORT_COLUMNS = Map.of(
            "at", "happened_at", "action", "action", "studentId", "student_id", "subjectId", "student_id", "entity", "entity", "actor", "actor");

    private static final String SUBJECT = "COALESCE(telegram_key, user_login, CAST(student_id AS TEXT), CAST(student_count AS TEXT))";
    private static final String VISIBLE_EVENT = "action <> 'downloaded'";

    public record Event(long sequence, String eventId, String action, Integer studentId, String actor, String at,
                        Integer studentCount, String entity, Integer subjectId, String userLogin, Integer batchCount,
                        String telegramKey) {}

    public record Page(List<Event> items, int page, int size, long totalItems, long totalPages) {}

    @PersistenceContext
    EntityManager em;

    @Transactional
    public List<Event> pending() {
        // Node acknowledges events older than a minute without sending them to browsers.
        em.createNativeQuery("""
                UPDATE audit_events SET delivered = true
                WHERE NOT delivered AND happened_at <= CURRENT_TIMESTAMP - INTERVAL '60 seconds'
                """).executeUpdate();
        var query = em.createNativeQuery(SELECT + "FROM audit_events WHERE " + VISIBLE_EVENT
                + " AND NOT delivered ORDER BY sequence DESC");
        return events(query.setMaxResults(50).getResultList()).reversed();
    }

    public List<Event> history(long before) {
        var query = em.createNativeQuery(SELECT + "FROM audit_events WHERE " + VISIBLE_EVENT
                + " AND sequence < ? ORDER BY sequence DESC");
        return events(query.setParameter(1, before).setMaxResults(50).getResultList());
    }

    public Page find(AuditQuery request) {
        var predicates = new ArrayList<String>();
        predicates.add(VISIBLE_EVENT);
        var params = new ArrayList<>();
        if (!request.search().isEmpty()) {
            predicates.add("""
                    strpos(lower(concat_ws(' ', actor, student_id, user_login, student_count, telegram_key,
                        CASE entity WHEN 'user' THEN 'Пользователь' WHEN 'telegram' THEN 'Выгрузка JSON'
                        ELSE 'Студент' END, CASE action
                        WHEN 'created' THEN 'Создание' WHEN 'updated' THEN 'Изменение'
                        WHEN 'deleted' THEN 'Удаление' WHEN 'imported' THEN 'Импорт CSV'
                        WHEN 'uploaded' THEN 'Загрузка JSON' END)), lower(?)) > 0
                    """);
            params.add(request.search());
        }
        filter(predicates, params, "actor", request.actors());
        filter(predicates, params, "action", request.actions());
        filter(predicates, params, "student_id", request.studentIds());
        filter(predicates, params, "student_id", request.subjectIds());
        filter(predicates, params, SUBJECT, request.subjects());
        filter(predicates, params, "entity", request.entities());
        String from = "FROM audit_events WHERE " + String.join(" AND ", predicates);
        String direction = request.descending() ? " DESC" : " ASC";
        String sort = "subject".equals(request.sort())
                ? "COALESCE(student_id, student_count)" + direction
                    + " NULLS LAST, COALESCE(user_login, telegram_key)" + direction + " NULLS LAST"
                : SORT_COLUMNS.get(request.sort()) + direction;
        var query = bind(em.createNativeQuery(SELECT + from + " ORDER BY " + sort + ", sequence DESC"), params)
                .setFirstResult((request.page() - 1) * request.size()).setMaxResults(request.size());
        long total = ((Number) bind(em.createNativeQuery("SELECT COUNT(*) " + from), params)
                .getSingleResult()).longValue();
        return new Page(events(query.getResultList()), request.page(), request.size(), total,
                (total + request.size() - 1) / request.size());
    }

    private static void filter(List<String> predicates, List<Object> params, String field, List<?> values) {
        if (values.isEmpty()) return;
        predicates.add(field + " IN (" + String.join(", ", Collections.nCopies(values.size(), "?")) + ")");
        params.addAll(values);
    }

    private static Query bind(Query query, List<Object> params) {
        for (int i = 0; i < params.size(); i++) query.setParameter(i + 1, params.get(i));
        return query;
    }

    private static List<Event> events(List<?> rows) {
        return rows.stream().map(row -> {
            Object[] fields = (Object[]) row;
            Object at = fields[5];
            Integer studentId = fields[3] == null ? null : ((Number) fields[3]).intValue();
            Integer count = fields[6] == null ? null : ((Number) fields[6]).intValue();
            String entity = (String) fields[8];
            return new Event(((Number) fields[0]).longValue(), (String) fields[1], (String) fields[2],
                    studentId, (String) fields[4],
                    at instanceof Timestamp time ? time.toInstant().toString() : at.toString(),
                    "student".equals(entity) ? count : null, entity,
                    studentId, (String) fields[7], count, (String) fields[9]);
        }).toList();
    }

    public void student(String action, int id, String actor) {
        record(action, "student", id, null, null, null, actor);
    }

    public void user(String action, String login, String actor) {
        record(action, "user", null, login, null, null, actor);
    }

    public void imported(String entity, int count, String actor) {
        record("imported", entity, null, null, count, null, actor);
    }

    @Transactional
    public void telegramFile(String action, String key, String actor) {
        record(action, "telegram", null, null, null, key, actor);
    }

    private void record(String action, String entity, Integer studentId, String userLogin, Integer count,
                        String telegramKey, String actor) {
        em.createNativeQuery("""
                INSERT INTO audit_events(event_id, action, entity, student_id, user_login, student_count, actor, telegram_key)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """).setParameter(1, UUID.randomUUID().toString()).setParameter(2, action)
                .setParameter(3, entity).setParameter(4, studentId).setParameter(5, userLogin)
                .setParameter(6, count).setParameter(7, actor).setParameter(8, telegramKey).executeUpdate();
    }

    @Transactional
    public void acknowledge(long sequence) {
        em.createNativeQuery("UPDATE audit_events SET delivered = true WHERE sequence = ?")
                .setParameter(1, sequence).executeUpdate();
    }
}
