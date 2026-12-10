package io.datasense.usage;

import io.datasense.auth.AccessService;
import io.datasense.auth.UserRecord;
import io.datasense.auth.UserRepository;
import io.datasense.model.AppModels.AppOut;
import io.datasense.repo.AppRepository;
import io.datasense.repo.Ids;

import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.*;

/**
 * Uso de los tableros. Cada vez que alguien abre una app (o una de sus hojas) se guarda una visita en
 * {@code app_views}; una misma persona suma como máximo una visita por app/hoja cada {@link #DEDUPE_MIN} minutos
 * (recargar la página no infla las cifras). El tablero de uso de Inicio resume, para las apps que la persona puede
 * ver: visitas y personas del periodo, la tendencia frente al periodo anterior, la serie diaria, las hojas más vistas
 * y los tableros sin uso. Los administradores ven además quién más los usa.
 */
@Service
public class UsageService {

    static final int DEDUPE_MIN = 10;
    private static final ZoneId TZ = ZoneId.of("America/Bogota");
    /** Milisegundos fijos: así las fechas se comparan y ordenan como texto. */
    private static final DateTimeFormatter ISO = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'");

    private final JdbcTemplate jdbc;
    private final AppRepository apps;
    private final AccessService access;
    private final UserRepository users;

    public UsageService(JdbcTemplate jdbc, AppRepository apps, AccessService access, UserRepository users) {
        this.jdbc = jdbc;
        this.apps = apps;
        this.access = access;
        this.users = users;
    }

    private static String iso(OffsetDateTime t) { return t.withOffsetSameInstant(ZoneOffset.UTC).format(ISO); }

    /** Registra que la persona abrió la app (o la hoja). Devuelve si contó como visita nueva. */
    public Map<String, Object> record(UserRecord u, String appId, String sheetId) {
        AppOut app = apps.getApp(appId == null ? "" : appId)
                .filter(a -> access.canSee(u, a))
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "App no encontrada: " + appId));
        String sheet = sheetId == null || sheetId.isBlank() ? null : sheetId;
        if (sheet != null) {
            Integer n = jdbc.queryForObject("SELECT COUNT(*) FROM app_sheets WHERE id = ? AND app_id = ?", Integer.class, sheet, app.id());
            if (n == null || n == 0) sheet = null; // hoja de otra app o borrada: cuenta como visita a la app
        }
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        Integer recent = jdbc.queryForObject(
                "SELECT COUNT(*) FROM app_views WHERE user_id = ? AND app_id = ? AND sheet_id IS NOT DISTINCT FROM ? AND viewed_at >= ?",
                Integer.class, u.id(), app.id(), sheet, iso(now.minusMinutes(DEDUPE_MIN)));
        boolean fresh = recent == null || recent == 0;
        if (fresh) jdbc.update("INSERT INTO app_views (id, app_id, sheet_id, user_id, viewed_at) VALUES (?, ?, ?, ?, ?)",
                Ids.newId(), app.id(), sheet, u.id(), iso(now));
        return Map.of("ok", true, "recorded", fresh);
    }

    /** Tablero de uso de los últimos {@code days} días (7 a 365) para las apps que la persona puede ver. */
    public Map<String, Object> dashboard(UserRecord u, int days) {
        int d = Math.max(7, Math.min(365, days));
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        String since = iso(now.minusDays(d)), prevSince = iso(now.minusDays(2L * d));
        List<AppOut> visible = access.visibleApps(u, apps.listApps());

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("days", d);
        out.put("since", since);
        LocalDate today = now.atZoneSameInstant(TZ).toLocalDate();
        List<String> dates = new ArrayList<>();
        for (int i = d - 1; i >= 0; i--) dates.add(today.minusDays(i).toString());

        if (visible.isEmpty()) {
            out.put("totals", totals(0, 0, 0, 0, 0, 0));
            out.put("daily", dates.stream().map(x -> Map.<String, Object>of("date", x, "views", 0)).toList());
            out.put("apps", List.of());
            out.put("mine", List.of());
            return out;
        }
        List<String> ids = visible.stream().map(AppOut::id).toList();
        String in = String.join(",", Collections.nCopies(ids.size(), "?"));
        Map<String, String> names = new HashMap<>();
        for (UserRecord x : users.list()) names.put(x.id(), x.name());

        // Visitas a la app (sin hoja) del periodo y del anterior, por app.
        Map<String, long[]> cur = counts("SELECT app_id, COUNT(*), COUNT(DISTINCT user_id) FROM app_views WHERE sheet_id IS NULL AND viewed_at >= ? AND app_id IN (" + in + ") GROUP BY app_id",
                args(since, ids));
        Map<String, long[]> prev = counts("SELECT app_id, COUNT(*), COUNT(DISTINCT user_id) FROM app_views WHERE sheet_id IS NULL AND viewed_at >= ? AND viewed_at < ? AND app_id IN (" + in + ") GROUP BY app_id",
                args(prevSince, since, ids));
        // Última visita (de todos los tiempos) y quién la hizo.
        Map<String, String[]> last = new HashMap<>();
        jdbc.query("SELECT DISTINCT ON (app_id) app_id, user_id, viewed_at FROM app_views WHERE sheet_id IS NULL AND app_id IN (" + in + ") ORDER BY app_id, viewed_at DESC",
                rs -> { last.put(rs.getString(1), new String[]{rs.getString(2), rs.getString(3)}); }, ids.toArray());
        // Serie diaria por app (fecha local de Bogotá).
        Map<String, Map<String, Long>> daily = new HashMap<>();
        jdbc.query("SELECT app_id, to_char((viewed_at::timestamptz) AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD'), COUNT(*) FROM app_views "
                        + "WHERE sheet_id IS NULL AND viewed_at >= ? AND app_id IN (" + in + ") GROUP BY 1, 2",
                rs -> { daily.computeIfAbsent(rs.getString(1), k -> new HashMap<>()).put(rs.getString(2), rs.getLong(3)); }, args(since, ids));
        // Hojas más vistas: un visualizador solo ve las publicadas.
        boolean allSheets = !access.visibleSheets(u, List.of(Map.<String, Object>of("visibility", "privada"))).isEmpty();
        Map<String, List<Map<String, Object>>> sheets = new HashMap<>();
        jdbc.query("SELECT v.app_id, v.sheet_id, s.title, COUNT(*) FROM app_views v JOIN app_sheets s ON s.id = v.sheet_id "
                        + "WHERE v.viewed_at >= ? AND v.app_id IN (" + in + ")" + (allSheets ? "" : " AND s.visibility = 'publica'")
                        + " GROUP BY 1, 2, 3 ORDER BY 4 DESC",
                rs -> {
                    List<Map<String, Object>> l = sheets.computeIfAbsent(rs.getString(1), k -> new ArrayList<>());
                    if (l.size() < 3) l.add(Map.of("id", rs.getString(2), "title", rs.getString(3), "views", rs.getLong(4)));
                }, args(since, ids));

        List<Map<String, Object>> rows = new ArrayList<>();
        long views = 0, prevViews = 0;
        int used = 0;
        for (AppOut a : visible) {
            long[] c = cur.getOrDefault(a.id(), new long[2]), p = prev.getOrDefault(a.id(), new long[2]);
            views += c[0];
            prevViews += p[0];
            if (c[0] > 0) used++;
            Map<String, Long> byDay = daily.getOrDefault(a.id(), Map.of());
            String[] l = last.get(a.id());
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("id", a.id());
            m.put("name", a.name());
            m.put("stage", a.stage());
            m.put("owner_name", a.owner_name());
            m.put("sheets", a.sheets());
            m.put("views", c[0]);
            m.put("users", c[1]);
            m.put("prev_views", p[0]);
            m.put("trend_pct", trend(c[0], p[0]));
            m.put("last_viewed_at", l == null ? null : l[1]);
            m.put("last_viewed_by", l == null ? null : names.getOrDefault(l[0], "Usuario eliminado"));
            m.put("daily", dates.stream().map(x -> byDay.getOrDefault(x, 0L)).toList());
            m.put("top_sheets", sheets.getOrDefault(a.id(), List.of()));
            rows.add(m);
        }
        rows.sort((x, y) -> Long.compare((long) y.get("views"), (long) x.get("views")));

        long people = count("SELECT COUNT(DISTINCT user_id) FROM app_views WHERE sheet_id IS NULL AND viewed_at >= ? AND app_id IN (" + in + ")", args(since, ids));
        long prevPeople = count("SELECT COUNT(DISTINCT user_id) FROM app_views WHERE sheet_id IS NULL AND viewed_at >= ? AND viewed_at < ? AND app_id IN (" + in + ")", args(prevSince, since, ids));
        out.put("totals", totals(views, prevViews, people, prevPeople, used, visible.size()));

        Map<String, Long> all = new HashMap<>();
        daily.values().forEach(m -> m.forEach((k, v) -> all.merge(k, v, Long::sum)));
        out.put("daily", dates.stream().map(x -> Map.<String, Object>of("date", x, "views", all.getOrDefault(x, 0L))).toList());
        out.put("apps", rows);

        // Lo que esta persona abrió hace poco (de todos los tiempos), para volver rápido.
        List<Map<String, Object>> mine = new ArrayList<>();
        Map<String, AppOut> byId = new HashMap<>();
        visible.forEach(a -> byId.put(a.id(), a));
        jdbc.query("SELECT app_id, MAX(viewed_at) FROM app_views WHERE user_id = ? AND sheet_id IS NULL AND app_id IN (" + in + ") GROUP BY app_id ORDER BY 2 DESC LIMIT 8",
                rs -> {
                    AppOut a = byId.get(rs.getString(1));
                    if (a != null) mine.add(Map.of("id", a.id(), "name", a.name(), "stage", a.stage(), "last_viewed_at", rs.getString(2)));
                }, args(u.id(), ids));
        out.put("mine", mine);

        if (u.isAdmin()) {
            List<Map<String, Object>> top = new ArrayList<>();
            jdbc.query("SELECT user_id, COUNT(*) FROM app_views WHERE sheet_id IS NULL AND viewed_at >= ? AND app_id IN (" + in + ") GROUP BY user_id ORDER BY 2 DESC LIMIT 5",
                    rs -> { top.add(Map.of("name", names.getOrDefault(rs.getString(1), "Usuario eliminado"), "views", rs.getLong(2))); }, args(since, ids));
            out.put("top_users", top);
        }
        return out;
    }

    private static Map<String, Object> totals(long views, long prevViews, long people, long prevPeople, int used, int apps) {
        Map<String, Object> t = new LinkedHashMap<>();
        t.put("views", views);
        t.put("prev_views", prevViews);
        t.put("views_trend_pct", trend(views, prevViews));
        t.put("users", people);
        t.put("prev_users", prevPeople);
        t.put("apps", apps);
        t.put("apps_used", used);
        t.put("apps_idle", apps - used);
        return t;
    }

    /** Cambio porcentual frente al periodo anterior; {@code null} si antes no había visitas. */
    private static Integer trend(long cur, long prev) {
        if (prev == 0) return cur == 0 ? 0 : null;
        return (int) Math.round((cur - prev) * 100.0 / prev);
    }

    private static Object[] args(Object a, List<String> ids) {
        List<Object> l = new ArrayList<>();
        l.add(a);
        l.addAll(ids);
        return l.toArray();
    }

    private static Object[] args(Object a, Object b, List<String> ids) {
        List<Object> l = new ArrayList<>();
        l.add(a);
        l.add(b);
        l.addAll(ids);
        return l.toArray();
    }

    private Map<String, long[]> counts(String sql, Object[] params) {
        Map<String, long[]> m = new HashMap<>();
        jdbc.query(sql, rs -> { m.put(rs.getString(1), new long[]{rs.getLong(2), rs.getLong(3)}); }, params);
        return m;
    }

    private long count(String sql, Object[] params) {
        Long n = jdbc.queryForObject(sql, Long.class, params);
        return n == null ? 0 : n;
    }
}
