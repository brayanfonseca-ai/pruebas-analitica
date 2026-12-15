package io.datasense.web;

import io.datasense.engine.direct.DirectQueryService;
import io.datasense.engine.direct.DirectTables;
import io.datasense.repo.AppRepository;
import io.datasense.repo.TableRepository;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Estado de la consulta directa: contadores de caché y consultas, tablas en este modo y vaciado de la caché. */
@RestController
@RequestMapping("/api/v1/apps/{appId}/direct")
public class DirectController {

    private final AppRepository apps;
    private final TableRepository tables;
    private final DirectTables direct;
    private final DirectQueryService service;

    public DirectController(AppRepository apps, TableRepository tables, DirectTables direct, DirectQueryService service) {
        this.apps = apps;
        this.tables = tables;
        this.direct = direct;
        this.service = service;
    }

    private void requireApp(String appId) {
        apps.getApp(appId).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "App no encontrada: " + appId));
    }

    /** {@code {stats, tables:[{name, connection, from, columns, partitions}]}}. Las cifras de {@code stats} son del servidor entero. */
    @GetMapping("/stats")
    public Map<String, Object> stats(@PathVariable String appId) {
        requireApp(appId);
        List<Map<String, Object>> list = new ArrayList<>();
        for (Map<String, Object> t : tables.listTables(appId)) {
            String id = (String) t.get("id");
            if (!direct.isDirect(appId, id)) continue;
            DirectTables.Meta m = direct.meta(appId, id);
            if (m == null) continue;
            Map<String, Object> o = new LinkedHashMap<>();
            o.put("name", t.get("name"));
            o.put("connection", m.connection());
            o.put("from", m.from());
            o.put("columns", m.columns().size());
            o.put("rows", m.rows());
            o.put("rows_at", m.rowsAt());
            o.put("partitions", m.partitions());
            list.add(o);
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("stats", service.stats());
        out.put("tables", list);
        return out;
    }

    /** Vacía la caché de resultados (la siguiente consulta de cada objeto irá a Athena). */
    @DeleteMapping("/cache")
    public Map<String, Object> clear(@PathVariable String appId) {
        requireApp(appId);
        service.clearCache();
        return Map.of("ok", true);
    }
}
