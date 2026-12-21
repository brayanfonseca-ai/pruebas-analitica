package io.datasense.engine.connect;

/**
 * Traducción a SQL (DuckDB) del paso «Mapear valores» de Preparar datos ({@code type: "map"}, el {@code ApplyMap} de Qlik).
 * <p>
 * Semántica: busca el valor de una columna clave en una tabla de mapeo de dos columnas y trae su valor. Nunca multiplica
 * filas: el mapa se reduce a una fila por clave con {@code ANY_VALUE} (ignora vacíos) antes de unirse. Sin coincidencia
 * queda el valor por defecto (o vacío si no hay).
 * <p>
 * Cómo engancharlo en {@code ScriptSqlEdit} (nuevo {@code case "map"} junto a {@code case "merge"}), una vez resueltos
 * {@code with} (nombre de la tabla de mapeo) y los nombres de columna:
 * <pre>{@code
 * case "map": {
 *     String col = str(p, "column"), with = env.tableName(str(p, "with_table")), key = str(p, "key"), val = str(p, "value");
 *     boolean replace = Boolean.TRUE.equals(p.get("replace"));
 *     String as = replace ? col : str(p, "as");
 *     if (!cols().contains(col)) throw new IllegalArgumentException("No existe la columna «" + col + "».");
 *     List<String> rc = env.columnsOf(with);
 *     if (!rc.contains(key) || !rc.contains(val)) throw new IllegalArgumentException("La tabla «" + with + "» no tiene esas columnas.");
 *     MappingSql.Result m = MappingSql.translate("l." + id(col), with, key, val, str(p, "default"), as, "m" + stages.size());
 *     Stage g = fresh();
 *     g.items.clear();
 *     g.items.add(Item.star(replace ? m.starReplace("l") : "l.*"));
 *     if (!replace) g.items.add(new Item(m.expression(), as));
 *     g.from = id(table) + " AS l " + m.join();
 *     g.hasJoin = true;
 *     if (!replace) known.add(as);
 *     return;
 * }
 * }</pre>
 */
public final class MappingSql {

    private MappingSql() {}

    /**
     * @param expression expresión SELECT sin alias ({@code COALESCE(m."v", 'x')} o {@code m."v"})
     * @param selectItem item SELECT completo: {@code expression AS "as"}
     * @param join       fragmento {@code LEFT JOIN (SELECT … GROUP BY …) AS alias ON …} que va a continuación del FROM
     * @param as         nombre de la columna resultante
     */
    public record Result(String expression, String selectItem, String join, String as) {
        /** Item para reemplazar la columna en su sitio: {@code l.* REPLACE (expr AS "col")}. */
        public String starReplace(String starAlias) { return starAlias + ".* REPLACE (" + selectItem + ")"; }
    }

    /**
     * @param keyExpr  expresión SQL de la columna clave de la tabla actual (p. ej. {@code l."id_prod"})
     * @param mapTable nombre de la tabla de mapeo (sin comillas)
     * @param keyCol   columna clave del mapa
     * @param valueCol columna de valor del mapa
     * @param dflt     valor por defecto sin coincidencia (texto; {@code null} o vacío = sin valor por defecto)
     * @param as       nombre de la columna que resulta
     * @param alias    alias SQL del mapa (único dentro de la consulta, p. ej. {@code m1})
     */
    public static Result translate(String keyExpr, String mapTable, String keyCol, String valueCol, String dflt, String as, String alias) {
        if (keyExpr == null || keyExpr.isBlank()) throw new IllegalArgumentException("Falta la columna clave.");
        if (mapTable == null || mapTable.isBlank() || keyCol == null || keyCol.isBlank() || valueCol == null || valueCol.isBlank())
            throw new IllegalArgumentException("Falta la tabla de mapeo, su clave o su valor.");
        if (as == null || as.isBlank()) throw new IllegalArgumentException("Falta el nombre de la columna nueva.");
        String a = alias == null || alias.isBlank() ? "m" : alias;
        String sub = "(SELECT CAST(" + q(keyCol) + " AS VARCHAR) AS k, ANY_VALUE(" + q(valueCol) + ") AS v FROM " + q(mapTable)
                + " WHERE " + q(keyCol) + " IS NOT NULL GROUP BY CAST(" + q(keyCol) + " AS VARCHAR))";
        String join = "LEFT JOIN " + sub + " AS " + a + " ON " + a + ".k = CAST(" + keyExpr + " AS VARCHAR)";
        String v = a + ".v";
        String expr = dflt == null || dflt.isEmpty() ? v : "COALESCE(" + v + ", '" + dflt.replace("'", "''") + "')";
        return new Result(expr, expr + " AS " + q(as.strip()), join, as.strip());
    }

    private static String q(String n) { return "\"" + n.replace("\"", "\"\"") + "\""; }
}
