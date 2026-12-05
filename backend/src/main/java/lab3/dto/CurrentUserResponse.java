package lab3.dto;

import lab3.model.Role;
import lab3.model.User;

public record CurrentUserResponse(long id, String username, String email, Role role, boolean notificationsEnabled) {

    public static CurrentUserResponse from(User user) {
        return new CurrentUserResponse(user.getId(), user.getUsername(), user.getEmail(), user.getRole(),
                user.isNotificationsEnabled());
    }
}
