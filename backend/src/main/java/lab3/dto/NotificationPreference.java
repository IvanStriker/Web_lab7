package lab3.dto;

import jakarta.validation.constraints.NotNull;

public record NotificationPreference(@NotNull(message = "Укажите, включены ли уведомления") Boolean enabled) {}
