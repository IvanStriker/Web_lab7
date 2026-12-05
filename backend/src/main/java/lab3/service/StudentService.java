package lab3.service;

import jakarta.enterprise.context.ApplicationScoped;
import jakarta.inject.Inject;
import jakarta.json.Json;
import jakarta.json.JsonObject;
import jakarta.json.bind.Jsonb;
import jakarta.persistence.PersistenceException;
import jakarta.transaction.Transactional;
import lab3.dto.StudentImportRow;
import lab3.dto.StudentPage;
import lab3.dto.StudentQuery;
import lab3.dto.StudentRequest;
import lab3.dto.StudentResponse;
import lab3.model.Student;
import lab3.repository.StudentRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.time.LocalDate;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;

@ApplicationScoped
public class StudentService {

    private static final Logger log = LoggerFactory.getLogger(StudentService.class);

    @Inject
    private StudentRepository repository;

    @Inject
    private AuditJournal audit;

    @Inject
    private RequestValidator validator;

    @Inject
    private Jsonb jsonb;

    public StudentPage find(StudentQuery query) {
        List<StudentResponse> items = repository.find(query).stream()
                .map(StudentResponse::from)
                .toList();
        return StudentPage.of(items, query.page(), query.size(), repository.count(query));
    }

    public StudentResponse get(int id) {
        return StudentResponse.from(findExisting(id));
    }

    @Transactional
    public StudentResponse create(StudentRequest request, String username) {
        validator.validate(request);
        checkMoveinDate(request.moveinDate());
        if (repository.findById(request.id()).isPresent()) {
            throw new ApiException(409, "Студент с ИСУ " + request.id() + " уже существует");
        }

        Student student = new Student(request.id());
        copy(request, student);
        try {
            repository.save(student);
        } catch (PersistenceException e) {
            throw new ApiException(409, "Студент с ИСУ " + request.id() + " уже существует");
        }
        audit.student("created", student.getId(), username);
        log.info("Пользователь {} добавил студента {}", username, student.getId());
        return StudentResponse.from(student);
    }

    @Transactional
    public int importStudents(List<StudentImportRow> rows, boolean allowEditing, String username) {
        if (rows == null || rows.isEmpty() || rows.size() > 20000) {
            throw new ApiException(422, "CSV должен содержать от 1 до 20 000 студентов");
        }
        LocalDate today = LocalDate.now();
        var ids = new HashSet<Integer>();
        var versionedIds = new HashSet<Integer>();
        var datesToCheck = new HashMap<Integer, StudentRequest>();
        for (int i = 0; i < rows.size(); i++) {
            StudentImportRow row = rows.get(i);
            StudentRequest student = row == null ? null : row.student();
            try {
                validator.validate(student);
                if (!ids.add(student.id())) {
                    throw new ApiException(409, "Повтор ИСУ в CSV: " + student.id());
                }
                if (allowEditing && row.revision() != null && !row.revision().isEmpty()) {
                    if (!row.revision().matches("[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")) {
                        throw new ApiException(422, "Некорректная ревизия студента");
                    }
                    versionedIds.add(student.id());
                }
                LocalDate date = student.moveinDate();
                if (date != null && (date.isBefore(today) || date.isAfter(today.plusMonths(6)))) {
                    if (!allowEditing) checkMoveinDate(date);
                    datesToCheck.put(student.id(), student);
                }
            } catch (ApiException error) {
                throw new ApiException(error.getStatus(),
                        "Запись " + (i + 2) + ": " + error.getMessage(), error.getDetails());
            }
        }
        if (!versionedIds.isEmpty() || !datesToCheck.isEmpty()) {
            // Lock existing rows in upsert order and keep versioned students from being deleted during import.
            for (Student existing : repository.lockBatch(ids)) {
                versionedIds.remove(existing.getId());
                if (!datesToCheck.containsKey(existing.getId())) continue;
                if (Objects.equals(existing.getMoveinDate(), datesToCheck.get(existing.getId()).moveinDate())) {
                    datesToCheck.remove(existing.getId());
                }
            }
            if (!versionedIds.isEmpty()) {
                throw importConflict(versionedIds.stream().sorted().limit(10).toList());
            }
            if (!datesToCheck.isEmpty()) {
                throw new ApiException(422, "Дата заселения вне допустимого диапазона, ИСУ: "
                        + datesToCheck.keySet().stream().min(Integer::compareTo).orElseThrow());
            }
        }
        String batch = jsonb.toJson(rows);
        int saved = repository.saveBatch(batch, allowEditing);
        if (saved != rows.size()) {
            if (!allowEditing) {
                throw new ApiException(409, "Конфликт ИСУ: один или несколько студентов уже существуют. Импорт отменён целиком.");
            }
            List<Integer> conflicts = repository.findUnappliedImportIds(batch);
            if (!conflicts.isEmpty()) {
                throw importConflict(conflicts);
            }
        }
        if (saved > 0) {
            audit.imported("student", saved, username);
        }
        return saved;
    }

    private static ApiException importConflict(List<Integer> ids) {
        return new ApiException(409, "Студент удалён или изменён. ИСУ (до 10): "
                + String.join(", ", ids.stream().map(String::valueOf).toList())
                + ". Импорт отменён целиком.");
    }

    @Transactional
    public StudentResponse replace(int id, StudentRequest request, String username) {
        return update(lockExisting(id), request, username);
    }

    @Transactional
    public StudentResponse replaceFromCsv(int id, StudentRequest request, String username, String revision) {
        Student student = repository.lock(id)
                .filter(row -> row.getRevision().equals(revision))
                .orElseThrow(() -> new ApiException(409, "Запись изменена или удалена после экспорта"));
        return update(student, request, username);
    }

    @Transactional
    public StudentResponse patch(int id, JsonObject changes, String username) {
        Student student = lockExisting(id);
        JsonObject current = jsonb.fromJson(jsonb.toJson(StudentResponse.from(student)), JsonObject.class);
        JsonObject fields = Json.createObjectBuilder(current).remove("revision").build();
        String merged = Json.createMergePatch(changes).apply(fields).toString();
        return update(student, jsonb.fromJson(merged, StudentRequest.class), username);
    }

    @Transactional
    public void delete(int id, String username) {
        repository.delete(lockExisting(id));
        audit.student("deleted", id, username);
        log.info("Пользователь {} удалил студента {}", username, id);
    }

    private StudentResponse update(Student student, StudentRequest request, String username) {
        validator.validate(request);
        if (!student.getId().equals(request.id())) {
            throw new ApiException(422, "Данные не прошли проверку", Map.of("id", "ИСУ студента изменить нельзя"));
        }
        if (!Objects.equals(request.moveinDate(), student.getMoveinDate())) {
            checkMoveinDate(request.moveinDate());
        }
        copy(request, student);
        student.renewRevision();
        audit.student("updated", student.getId(), username);
        log.info("Пользователь {} изменил студента {}", username, student.getId());
        return StudentResponse.from(student);
    }

    private Student lockExisting(int id) {
        return repository.lock(id)
                .orElseThrow(() -> new ApiException(404, "Студент с ИСУ " + id + " не найден"));
    }

    private Student findExisting(int id) {
        return repository.findById(id)
                .orElseThrow(() -> new ApiException(404, "Студент с ИСУ " + id + " не найден"));
    }

    private static void checkMoveinDate(LocalDate date) {
        LocalDate today = LocalDate.now();
        if (date != null && (date.isBefore(today) || date.isAfter(today.plusMonths(6)))) {
            throw new ApiException(422, "Данные не прошли проверку", Map.of("moveinDate",
                    "Дата заселения: не раньше сегодняшней и не позже чем через 6 месяцев"));
        }
    }

    private static void copy(StudentRequest request, Student student) {
        student.setName(request.name());
        student.setGroupName(request.group());
        student.setDormitory(request.dormitory());
        student.setRoom(request.room());
        student.setMoveinDate(request.moveinDate());
        student.setCountry(request.country());
        student.setNotes(request.notes());
    }
}
