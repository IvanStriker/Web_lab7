package lab3.dto;

import jakarta.ws.rs.core.MultivaluedMap;
import lab3.service.ApiException;

import java.util.List;
import java.util.Map;
import java.util.Set;

public record AuditQuery(int page, int size, String sort, boolean descending, String search,
                         List<String> actors, List<String> actions, List<Integer> studentIds,
                         List<Long> subjectIds, List<String> subjects, List<String> entities) {
    private static final Set<String> SORT_FIELDS = Set.of("at", "action", "studentId", "subjectId", "subject", "entity", "actor");
    private static final Map<String, String> ACTIONS = Map.of(
            "Создание", "created", "Изменение", "updated", "Удаление", "deleted", "Импорт CSV", "imported",
            "Загрузка JSON", "uploaded", "Скачивание JSON", "downloaded");

    public static AuditQuery parse(MultivaluedMap<String, String> params) {
        try {
            int page = number(params, "page", "1", 100_000);
            int size = number(params, "size", "20", 100);
            String sort = value(params, "sort", "-at");
            boolean descending = sort.startsWith("-");
            if (descending) sort = sort.substring(1);
            if (!SORT_FIELDS.contains(sort)) throw new IllegalArgumentException("Некорректное поле сортировки");
            String search = value(params, "search", "").strip();
            var actions = values(params, "action").stream().map(action -> {
                if (ACTIONS.containsValue(action)) return action;
                var code = ACTIONS.get(action);
                if (code == null) throw new IllegalArgumentException("Некорректное действие");
                return code;
            }).toList();
            var ids = values(params, "studentId").stream().map(Integer::parseInt).toList();
            if (ids.stream().anyMatch(id -> id < 1)) throw new IllegalArgumentException("ИСУ должен быть положительным");
            var subjectIds = values(params, "subjectId").stream().map(Long::parseLong).toList();
            if (subjectIds.stream().anyMatch(id -> id < 1)) throw new IllegalArgumentException("ID должен быть положительным");
            var entities = values(params, "entity").stream().map(entity -> switch (entity) {
                case "Студент", "student" -> "student";
                case "Пользователь", "user" -> "user";
                case "Выгрузка JSON", "telegram" -> "telegram";
                default -> throw new IllegalArgumentException("Некорректный объект");
            }).toList();
            return new AuditQuery(page, size, sort, descending, search, values(params, "actor"), actions, ids,
                    subjectIds, values(params, "subject").stream().map(String::strip).toList(), entities);
        } catch (IllegalArgumentException error) {
            throw new ApiException(400, "Некорректные параметры журнала");
        }
    }

    private static int number(MultivaluedMap<String, String> params, String key, String fallback, int max) {
        int value = Integer.parseInt(value(params, key, fallback));
        if (value < 1 || value > max) throw new IllegalArgumentException("Значение вне диапазона");
        return value;
    }

    private static String value(MultivaluedMap<String, String> params, String key, String fallback) {
        var values = values(params, key);
        if (values.size() > 1) throw new IllegalArgumentException("Параметр указан повторно");
        return values.isEmpty() ? fallback : values.getFirst();
    }

    private static List<String> values(MultivaluedMap<String, String> params, String key) {
        var values = params.getOrDefault(key, List.of());
        if (values.size() > 100 || values.stream().anyMatch(value -> value.indexOf('\0') >= 0)) {
            throw new IllegalArgumentException("Некорректный фильтр");
        }
        return values;
    }
}
