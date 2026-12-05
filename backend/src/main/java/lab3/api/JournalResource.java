package lab3.api;

import jakarta.annotation.security.PermitAll;
import jakarta.annotation.security.RolesAllowed;
import jakarta.inject.Inject;
import jakarta.ws.rs.*;
import jakarta.ws.rs.core.Context;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.SecurityContext;
import jakarta.ws.rs.core.StreamingOutput;
import jakarta.ws.rs.core.UriInfo;

import lab3.dto.AuditQuery;
import lab3.dto.StudentImportRow;
import lab3.dto.UserImportRow;
import lab3.service.ApiException;
import lab3.service.AuditJournal;
import lab3.service.CsvExport;
import lab3.service.JwtService;
import lab3.service.StudentService;
import lab3.service.UserService;

import org.eclipse.microprofile.config.inject.ConfigProperty;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.List;
import java.util.Map;

@Path("/journal-support")
public class JournalResource {
    @Inject CsvExport export;
    @Inject JwtService jwt;
    @Inject AuditJournal audit;
    @Inject StudentService students;
    @Inject UserService users;
    @Inject @ConfigProperty(name = "JOURNAL_RELAY_SECRET", defaultValue = "lab6-local-only") String journalSecret;
    @Context SecurityContext security;

    @GET
    @Path("/verification-key")
    @PermitAll
    @Produces(MediaType.TEXT_PLAIN)
    public String key() {
        return jwt.verificationKey();
    }

    @GET
    @Path("/history")
    @RolesAllowed("ADMIN")
    @Produces(MediaType.APPLICATION_JSON)
    public List<AuditJournal.Event> history(@QueryParam("before") @DefaultValue("9223372036854775807") long before) {
        return audit.history(before);
    }

    @GET
    @Path("/history/page")
    @RolesAllowed("ADMIN")
    @Produces(MediaType.APPLICATION_JSON)
    public AuditJournal.Page historyPage(@Context UriInfo uri) {
        return audit.find(AuditQuery.parse(uri.getQueryParameters()));
    }

    @GET
    @Path("/csv")
    @RolesAllowed({"ADMIN", "USER"})
    @Produces("application/x-ndjson")
    public StreamingOutput exportStudents() {
        return output -> export.write(CsvExport.Catalog.STUDENTS, output);
    }

    @GET
    @Path("/users-csv")
    @RolesAllowed("ADMIN")
    @Produces("application/x-ndjson")
    public StreamingOutput exportUsers() {
        return output -> export.write(CsvExport.Catalog.USERS, output);
    }

    @POST
    @Path("/csv")
    @RolesAllowed("ADMIN")
    @Consumes(MediaType.APPLICATION_JSON)
    @Produces(MediaType.APPLICATION_JSON)
    public Map<String, Integer> importStudents(List<StudentImportRow> rows,
                                               @HeaderParam("X-Journal-Secret") String secret,
                                               @QueryParam("allowEditing") boolean allowEditing) {
        verifyJournal(secret);
        return Map.of("saved", students.importStudents(rows, allowEditing, security.getUserPrincipal().getName()));
    }

    @POST
    @Path("/users-csv")
    @RolesAllowed("ADMIN")
    @Consumes(MediaType.APPLICATION_JSON)
    @Produces(MediaType.APPLICATION_JSON)
    public Map<String, Integer> importUsers(List<UserImportRow> rows, @HeaderParam("X-Journal-Secret") String secret,
                                            @QueryParam("allowEditing") boolean allowEditing) {
        verifyJournal(secret);
        return Map.of("saved", users.importUsers(rows, allowEditing, security.getUserPrincipal().getName()));
    }

    private void verifyJournal(String secret) {
        if (secret == null || !MessageDigest.isEqual(journalSecret.getBytes(StandardCharsets.UTF_8),
                secret.getBytes(StandardCharsets.UTF_8))) {
            throw new ApiException(403, "Требуется служебная авторизация");
        }
    }
}
