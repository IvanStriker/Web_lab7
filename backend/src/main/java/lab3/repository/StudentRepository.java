package lab3.repository;

import jakarta.enterprise.context.ApplicationScoped;
import jakarta.persistence.EntityManager;
import jakarta.persistence.PersistenceContext;
import jakarta.persistence.criteria.CriteriaBuilder;
import jakarta.persistence.criteria.CriteriaQuery;
import jakarta.persistence.criteria.Order;
import jakarta.persistence.criteria.Path;
import jakarta.persistence.criteria.Predicate;
import jakarta.persistence.criteria.Root;
import lab3.dto.StudentQuery;
import lab3.model.Student;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;

@ApplicationScoped
public class StudentRepository {

    @PersistenceContext
    private EntityManager em;

    public Optional<Student> findById(int id) {
        return Optional.ofNullable(em.find(Student.class, id));
    }

    public Optional<Student> lock(int id) {
        return Optional.ofNullable(em.find(Student.class, id, jakarta.persistence.LockModeType.PESSIMISTIC_WRITE,
                java.util.Map.of("jakarta.persistence.cache.retrieveMode", jakarta.persistence.CacheRetrieveMode.BYPASS)));
    }

    public List<Student> lockBatch(Set<Integer> ids) {
        return em.createQuery("SELECT s FROM Student s WHERE s.id IN :ids ORDER BY s.id", Student.class)
                .setParameter("ids", ids)
                .setLockMode(jakarta.persistence.LockModeType.PESSIMISTIC_WRITE)
                .getResultList();
    }

    private static final String IMPORT_ROWS = """
            WITH incoming AS (
                SELECT row.id, row.name, row."group" AS group_name, row.dormitory, row.room,
                       row."moveinDate" AS movein_date, row.country, row.notes, NULLIF(batch.revision, '') AS revision
                FROM jsonb_to_recordset(CAST(? AS jsonb)) AS batch(student JSONB, revision TEXT)
                CROSS JOIN LATERAL jsonb_to_record(batch.student) AS row(
                    id INTEGER, name TEXT, "group" TEXT, dormitory INTEGER, room INTEGER,
                    "moveinDate" DATE, country TEXT, notes TEXT)
            )
            """;

    public int saveBatch(String students, boolean allowEditing) {
        String statement = """
                INSERT INTO students (id, name, group_name, dormitory, room, movein_date, country, notes)
                SELECT id, name, group_name, dormitory, room, movein_date, country, notes
                FROM incoming
                ORDER BY id
                ON CONFLICT (id)
                """;
        String conflict = allowEditing ? """
                DO UPDATE SET
                    name = EXCLUDED.name, group_name = EXCLUDED.group_name,
                    dormitory = EXCLUDED.dormitory, room = EXCLUDED.room,
                    movein_date = EXCLUDED.movein_date, country = EXCLUDED.country,
                    notes = EXCLUDED.notes, revision = EXCLUDED.revision
                WHERE (students.name, students.group_name, students.dormitory, students.room,
                       students.movein_date, students.country, students.notes)
                    IS DISTINCT FROM
                      (EXCLUDED.name, EXCLUDED.group_name, EXCLUDED.dormitory, EXCLUDED.room,
                       EXCLUDED.movein_date, EXCLUDED.country, EXCLUDED.notes)
                  AND (EXCLUDED.id IN (SELECT id FROM incoming WHERE revision IS NULL)
                    OR (EXCLUDED.id, students.revision) IN (SELECT id, revision FROM incoming))
                """ : "DO NOTHING";
        return em.createNativeQuery(IMPORT_ROWS + statement + conflict).setParameter(1, students).executeUpdate();
    }

    public List<Integer> findUnappliedImportIds(String students) {
        // The upsert keeps conflicting rows locked, including rows skipped by its WHERE clause.
        List<?> ids = em.createNativeQuery(IMPORT_ROWS + """
                SELECT i.id
                FROM incoming i
                LEFT JOIN students s ON s.id = i.id
                WHERE s.id IS NULL
                   OR (s.name, s.group_name, s.dormitory, s.room, s.movein_date, s.country, s.notes)
                      IS DISTINCT FROM
                      (i.name, i.group_name, i.dormitory, i.room, i.movein_date, i.country, i.notes)
                ORDER BY i.id LIMIT 10
                """).setParameter(1, students).getResultList();
        return ids.stream().map(id -> ((Number) id).intValue()).toList();
    }

    public List<Student> find(StudentQuery query) {
        CriteriaBuilder cb = em.getCriteriaBuilder();
        CriteriaQuery<Student> criteria = cb.createQuery(Student.class);
        Root<Student> root = criteria.from(Student.class);

        Path<Object> sortField = field(root, query.sort());
        List<Order> order = new ArrayList<>();
        order.add(query.descending() ? cb.desc(sortField) : cb.asc(sortField));
        if (!query.sort().equals("id")) {
            order.add(cb.asc(root.get("id")));
        }
        criteria.where(conditions(cb, root, query)).orderBy(order);

        return em.createQuery(criteria)
                .setFirstResult(query.offset())
                .setMaxResults(query.size())
                .getResultList();
    }

    public long count(StudentQuery query) {
        CriteriaBuilder cb = em.getCriteriaBuilder();
        CriteriaQuery<Long> criteria = cb.createQuery(Long.class);
        Root<Student> root = criteria.from(Student.class);
        criteria.select(cb.count(root)).where(conditions(cb, root, query));
        return em.createQuery(criteria).getSingleResult();
    }

    public void save(Student student) {
        em.persist(student);
        em.flush();
    }

    public void delete(Student student) {
        em.remove(student);
    }

    private static Predicate[] conditions(CriteriaBuilder cb, Root<Student> root, StudentQuery query) {
        List<Predicate> conditions = new ArrayList<>();
        query.filters().forEach((name, values) -> conditions.add(field(root, name).in(values)));

        if (query.search() != null) {
            String pattern = "%" + escapeLike(query.search().toLowerCase(Locale.ROOT)) + "%";
            conditions.add(cb.or(
                    cb.like(cb.lower(root.get("name")), pattern, '\\'),
                    cb.like(cb.lower(root.get("groupName")), pattern, '\\')));
        }
        return conditions.toArray(new Predicate[0]);
    }

    private static String escapeLike(String value) {
        return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_");
    }

    private static Path<Object> field(Root<Student> root, String name) {
        return root.get(name.equals("group") ? "groupName" : name);
    }
}
