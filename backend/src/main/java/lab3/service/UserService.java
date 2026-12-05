package lab3.service;

import jakarta.enterprise.context.ApplicationScoped;
import jakarta.inject.Inject;
import jakarta.json.bind.Jsonb;
import jakarta.persistence.PersistenceException;
import jakarta.transaction.Transactional;
import lab3.dto.UserCreateRequest;
import lab3.dto.UserImportRow;
import lab3.dto.UserPage;
import lab3.dto.UserQuery;
import lab3.dto.UserResponse;
import lab3.dto.UserUpdateRequest;
import lab3.model.Role;
import lab3.model.User;
import lab3.repository.RefreshTokenRepository;
import lab3.repository.UserRepository;
import org.mindrot.jbcrypt.BCrypt;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.function.Function;
import java.util.stream.Collectors;
import java.util.Map;
import java.util.TreeMap;

@ApplicationScoped
public class UserService {

    private static final Logger log = LoggerFactory.getLogger(UserService.class);

    @Inject
    private UserRepository users;

    @Inject
    private AuditJournal audit;

    @Inject
    private RefreshTokenRepository refreshTokens;

    @Inject
    private RequestValidator validator;

    @Inject
    private Jsonb jsonb;

    public record ImportChange(Long existingId, String username, String email, Role role, String passwordHash) {}

    @Transactional
    public int importUsers(List<UserImportRow> rows, boolean allowEditing, String actor) {
        if (rows == null || rows.isEmpty() || rows.size() > 100) {
            throw new ApiException(422, "CSV должен содержать от 1 до 100 пользователей");
        }
        var names = new HashSet<String>();
        for (int i = 0; i < rows.size(); i++) {
            UserImportRow row = rows.get(i);
            if (row == null || row.username() == null || row.email() == null || row.role() == null) {
                throw new ApiException(422, "Запись " + (i + 2) + ": требуются имя, почта и роль");
            }
            if (!names.add(row.username())) {
                throw new ApiException(409, "Повтор имени в CSV: " + row.username());
            }
        }
        var existing = users.lockByUsernames(names).stream()
                .collect(Collectors.toMap(User::getUsername, Function.identity()));
        if (!allowEditing && !existing.isEmpty()) {
            throw new ApiException(409, "Учётная запись уже существует: "
                    + existing.keySet().stream().sorted().findFirst().orElseThrow());
        }

        var changes = new ArrayList<ImportChange>();
        var revoke = new ArrayList<User>();
        var emails = new HashSet<String>();
        for (int i = 0; i < rows.size(); i++) {
            UserImportRow row = rows.get(i);
            User user = existing.get(row.username());
            String email;
            boolean passwordChanged = row.password() != null;
            boolean roleChanged = user != null && user.getRole() != row.role();
            try {
                if (user == null) {
                    var request = new UserCreateRequest(row.username(), row.email(), row.password(), row.role());
                    validator.validate(request);
                    email = request.email();
                } else {
                    var request = new UserUpdateRequest(row.username(), row.email(), row.role(), row.password());
                    validator.validate(request);
                    email = request.email();
                    if (roleChanged && user.getUsername().equals(actor)) {
                        throw new ApiException(422, "Нельзя снять роль ADMIN с самого себя");
                    }
                }
                if (!emails.add(email)) throw new ApiException(409, "Адрес почты повторяется внутри CSV");
                if (passwordChanged) validator.checkPasswordBytes(row.password());
            } catch (ApiException error) {
                throw new ApiException(error.getStatus(),
                        "Запись " + (i + 2) + ": " + error.getMessage(), error.getDetails());
            }

            if (user != null && !roleChanged && !passwordChanged && email.equals(user.getEmail())) continue;
            String hash = passwordChanged ? BCrypt.hashpw(row.password(), BCrypt.gensalt(12)) : user.getPasswordHash();
            changes.add(new ImportChange(user == null ? null : user.getId(), row.username(), email, row.role(), hash));
            if (user != null && (roleChanged || passwordChanged)) revoke.add(user);
        }
        if (changes.isEmpty()) return 0;
        try {
            if (users.saveImport(jsonb.toJson(changes)) != changes.size()) {
                throw new ApiException(409, "Список учётных записей изменился во время импорта");
            }
        } catch (PersistenceException error) {
            throw new ApiException(409, "Имя пользователя или почта уже заняты. Импорт отменён целиком.");
        }
        revoke.forEach(refreshTokens::deleteByUser);
        audit.imported("user", changes.size(), actor);
        return changes.size();
    }

    public UserPage find(UserQuery query) {
        List<UserResponse> items = users.find(query).stream().map(UserResponse::from).toList();
        return UserPage.of(items, query.page(), query.size(), users.count(query));
    }

    @Transactional
    public void delete(long id, String currentUsername) {
        User user = users.findById(id)
                .orElseThrow(() -> new ApiException(404, "Пользователь с id " + id + " не найден"));
        if (user.getRole() == Role.ADMIN && users.countByRole(Role.ADMIN) == 1) {
            throw new ApiException(422, "Нельзя удалить последнего администратора");
        }
        users.delete(user);
        audit.user("deleted", user.getUsername(), currentUsername);
        log.info("Пользователь {} удалил учетную запись {} (id {})", currentUsername, user.getUsername(), id);
    }

    @Transactional
    public UserResponse create(UserCreateRequest request, String currentUsername) {
        validator.validate(request);
        validator.checkPasswordBytes(request.password());

        Map<String, String> taken = new TreeMap<>();
        if (users.findByUsername(request.username()).isPresent()) {
            taken.put("username", "Имя пользователя уже занято");
        }
        if (users.existsByEmail(request.email())) {
            taken.put("email", "Почта уже используется");
        }
        if (!taken.isEmpty()) {
            throw new ApiException(409, "Пользователь уже существует", taken);
        }

        String hash = BCrypt.hashpw(request.password(), BCrypt.gensalt(12));
        User user = new User(request.username(), request.email(), hash, request.role());
        try {
            users.save(user);
        } catch (PersistenceException e) {
            throw new ApiException(409, "Пользователь с таким именем или почтой уже существует");
        }
        audit.user("created", user.getUsername(), currentUsername);
        log.info("Пользователь {} создал учетную запись {} с ролью {}", currentUsername, user.getUsername(), user.getRole());
        return UserResponse.from(user);
    }

    @Transactional
    public UserResponse update(long id, UserUpdateRequest request, String currentUsername) {
        validator.validate(request);
        User user = users.findById(id)
                .orElseThrow(() -> new ApiException(404, "Пользователь с id " + id + " не найден"));

        boolean usernameChanged = request.username() != null && !request.username().equals(user.getUsername());
        boolean emailChanged = request.email() != null && !request.email().equals(user.getEmail());
        boolean roleChanged = request.role() != null && request.role() != user.getRole();

        if (roleChanged && user.getUsername().equals(currentUsername)) {
            throw new ApiException(422, "Данные не прошли проверку",
                    Map.of("role", "Нельзя снять роль ADMIN с самого себя"));
        }
        if (request.password() != null) {
            validator.checkPasswordBytes(request.password());
        }

        Map<String, String> taken = new TreeMap<>();
        if (usernameChanged && users.findByUsername(request.username()).isPresent()) {
            taken.put("username", "Имя пользователя уже занято");
        }
        if (emailChanged && users.existsByEmail(request.email())) {
            taken.put("email", "Почта уже используется");
        }
        if (!taken.isEmpty()) {
            throw new ApiException(409, "Пользователь уже существует", taken);
        }

        if (usernameChanged) {
            user.setUsername(request.username());
        }
        if (emailChanged) {
            user.setEmail(request.email());
        }
        if (roleChanged) {
            user.setRole(request.role());
        }
        if (request.password() != null) {
            user.setPasswordHash(BCrypt.hashpw(request.password(), BCrypt.gensalt(12)));
        }
        try {
            users.flush();
        } catch (PersistenceException e) {
            throw new ApiException(409, "Пользователь с таким именем или почтой уже существует");
        }

        if (usernameChanged || roleChanged || request.password() != null) {
            refreshTokens.deleteByUser(user);
        }
        if (usernameChanged || emailChanged || roleChanged || request.password() != null) {
            audit.user("updated", user.getUsername(), currentUsername);
        }
        log.info("Пользователь {} изменил учетную запись {} (id {})", currentUsername, user.getUsername(), id);
        return UserResponse.from(user);
    }
}
