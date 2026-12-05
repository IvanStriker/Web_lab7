package lab3.api;

import jakarta.annotation.security.PermitAll;
import jakarta.enterprise.context.RequestScoped;
import jakarta.inject.Inject;
import jakarta.ws.rs.Consumes;
import jakarta.ws.rs.DELETE;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.PATCH;
import jakarta.ws.rs.POST;
import jakarta.ws.rs.PUT;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.Produces;
import jakarta.ws.rs.core.Context;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;
import jakarta.ws.rs.core.SecurityContext;
import lab3.dto.CurrentUserResponse;
import lab3.dto.LoginRequest;
import lab3.dto.NotificationPreference;
import lab3.dto.ProfileUpdateRequest;
import lab3.dto.RefreshRequest;
import lab3.dto.RegisterRequest;
import lab3.dto.TokenResponse;
import lab3.service.AuthService;
import org.eclipse.microprofile.openapi.annotations.Operation;
import org.eclipse.microprofile.openapi.annotations.security.SecurityRequirement;
import org.eclipse.microprofile.openapi.annotations.tags.Tag;

@Path("/auth")
@RequestScoped
@Produces(MediaType.APPLICATION_JSON)
@Consumes(MediaType.APPLICATION_JSON)
@Tag(name = "Авторизация")
public class AuthResource {

    @Inject
    private AuthService authService;

    @Context
    private SecurityContext securityContext;

    @POST
    @Path("/register")
    @PermitAll
    @Operation(summary = "Регистрация пользователя с ролью USER")
    public Response register(RegisterRequest request) {
        return Response.status(201).entity(authService.register(request)).build();
    }

    @POST
    @Path("/login")
    @PermitAll
    @Operation(summary = "Вход: выдаёт access- и refresh-токены")
    public TokenResponse login(LoginRequest request) {
        return authService.login(request);
    }

    @POST
    @Path("/refresh")
    @PermitAll
    @Operation(summary = "Новая пара токенов по refresh-токену")
    public TokenResponse refresh(RefreshRequest request) {
        return authService.refresh(request);
    }

    @POST
    @Path("/logout")
    @PermitAll
    @Operation(summary = "Выход: отзывает refresh-токен")
    public void logout(RefreshRequest request) {
        authService.logout(request);
    }

    @GET
    @Path("/me")
    @SecurityRequirement(name = "bearer")
    @Operation(summary = "Текущий пользователь")
    public CurrentUserResponse me() {
        return authService.getUser(securityContext.getUserPrincipal().getName());
    }

    @PUT
    @Path("/me/notifications")
    @SecurityRequirement(name = "bearer")
    @Operation(summary = "Сохранить настройку отображения уведомлений текущего пользователя")
    public CurrentUserResponse setNotifications(NotificationPreference preference) {
        return authService.setNotificationPreference(securityContext.getUserPrincipal().getName(), preference);
    }

    @DELETE
    @Path("/me")
    @SecurityRequirement(name = "bearer")
    @Operation(summary = "Удалить свою учетную запись")
    public void deleteMe() {
        authService.deleteProfile(securityContext.getUserPrincipal().getName());
    }

    @PATCH
    @Path("/me")
    @SecurityRequirement(name = "bearer")
    @Operation(summary = "Изменить свои имя, почту или пароль; возвращает новую пару токенов")
    public TokenResponse updateMe(ProfileUpdateRequest request) {
        return authService.updateProfile(securityContext.getUserPrincipal().getName(), request);
    }
}
