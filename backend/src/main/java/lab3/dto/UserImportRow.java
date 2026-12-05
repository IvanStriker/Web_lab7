package lab3.dto;

import lab3.model.Role;

public record UserImportRow(String username, String email, Role role, String password) {}
