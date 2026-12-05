package lab3.api;

import jakarta.annotation.security.RolesAllowed;
import jakarta.inject.Inject;
import jakarta.ws.rs.*;
import jakarta.ws.rs.core.Context;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;
import jakarta.ws.rs.core.SecurityContext;
import lab3.service.ApiException;
import lab3.service.TelegramFiles;
import org.eclipse.microprofile.config.inject.ConfigProperty;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.sql.SQLException;
import java.util.List;
import java.util.Map;

@Path("/telegram-files")
@RolesAllowed("ADMIN")
@Produces(MediaType.APPLICATION_JSON)
public class TelegramFileResource {
    @Inject TelegramFiles files;
    @Inject @ConfigProperty(name = "JOURNAL_RELAY_SECRET", defaultValue = "lab6-local-only")
    String relaySecret;
    @Context SecurityContext security;

    @GET
    public TelegramFiles.Page list(@QueryParam("page") @DefaultValue("1") int page,
                                   @QueryParam("size") @DefaultValue("20") int size,
                                   @QueryParam("uploadedBy") List<String> uploaders,
                                   @QueryParam("search") String search,
                                   @QueryParam("sort") @DefaultValue("uploadedAt") String sort,
                                   @QueryParam("direction") @DefaultValue("desc") String direction)
            throws SQLException {
        return files.find(page, size, uploaders, search, sort, direction);
    }

    @GET
    @Path("/internal/entry")
    public Map<String, Boolean> entry(@HeaderParam("X-Journal-Secret") String secret, @QueryParam("key") String key)
            throws SQLException {
        requireRelay(secret);
        return Map.of("present", files.contains(key));
    }

    @POST
    @Path("/internal/events")
    @Consumes(MediaType.APPLICATION_JSON)
    public Response event(@HeaderParam("X-Journal-Secret") String secret, TelegramFiles.CatalogEvent event)
            throws SQLException {
        requireRelay(secret);
        files.record(event, security.getUserPrincipal().getName());
        return Response.noContent().build();
    }

    @GET
    @Path("/internal/migration")
    public Map<String, Boolean> migration(@HeaderParam("X-Journal-Secret") String secret) throws SQLException {
        requireRelay(secret);
        return Map.of("complete", files.migrationComplete());
    }

    @POST
    @Path("/internal/migration")
    @Consumes(MediaType.APPLICATION_JSON)
    public Response importBatch(@HeaderParam("X-Journal-Secret") String secret, TelegramFiles.MigrationBatch batch)
            throws SQLException {
        requireRelay(secret);
        files.importBatch(batch);
        return Response.noContent().build();
    }

    private void requireRelay(String secret) {
        if (secret == null || !MessageDigest.isEqual(relaySecret.getBytes(StandardCharsets.UTF_8),
                secret.getBytes(StandardCharsets.UTF_8))) {
            throw new ApiException(403, "Требуется служебная авторизация");
        }
    }
}
