package io.datasense.gateway;

import io.datasense.repo.Ids;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * Gateways de datos (tabla {@code data_gateways}). De cada token solo se guarda el hash SHA-256: el valor en claro
 * se entrega una única vez al crearlo (o al regenerarlo) y no se puede volver a consultar.
 */
@Repository
public class GatewayRepository {

    public static final String TOKEN_PREFIX = "gwt_";

    /** Fila de un gateway (sin el hash del token). */
    public record Gateway(String id, String ownerId, String name, String tokenHint, String publicKey, String version,
                          String hostInfo, String lastSeenAt, String createdAt, String revokedAt) {
        public boolean revoked() { return revokedAt != null; }
    }

    private final JdbcTemplate jdbc;
    private final SecureRandom random = new SecureRandom();

    public GatewayRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    private static final String COLS = "id, owner_id, name, token_hint, public_key, version, host_info, last_seen_at, created_at, revoked_at";

    private static Gateway map(java.sql.ResultSet rs) throws java.sql.SQLException {
        return new Gateway(rs.getString("id"), rs.getString("owner_id"), rs.getString("name"), rs.getString("token_hint"),
                rs.getString("public_key"), rs.getString("version"), rs.getString("host_info"), rs.getString("last_seen_at"),
                rs.getString("created_at"), rs.getString("revoked_at"));
    }

    public static String hash(String token) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(token.getBytes(StandardCharsets.UTF_8)));
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private String newToken() {
        byte[] b = new byte[32];
        random.nextBytes(b);
        return TOKEN_PREFIX + Base64.getUrlEncoder().withoutPadding().encodeToString(b);
    }

    private static String hint(String token) {
        return token.substring(0, TOKEN_PREFIX.length() + 4) + "…" + token.substring(token.length() - 4);
    }

    /** Crea el gateway y devuelve {gateway, token}: el token en claro solo existe en esta respuesta. */
    public Map<String, Object> create(String ownerId, String name) {
        String id = Ids.newId();
        String token = newToken();
        jdbc.update("INSERT INTO data_gateways (id, owner_id, name, token_hash, token_hint, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                id, ownerId, name, hash(token), hint(token), Ids.now());
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("gateway", get(id).orElseThrow());
        out.put("token", token);
        return out;
    }

    /** Nuevo token (el anterior deja de valer) y se reactiva un gateway revocado. */
    public Optional<String> regenerateToken(String id) {
        if (get(id).isEmpty()) return Optional.empty();
        String token = newToken();
        jdbc.update("UPDATE data_gateways SET token_hash = ?, token_hint = ?, revoked_at = NULL WHERE id = ?", hash(token), hint(token), id);
        return Optional.of(token);
    }

    public Optional<Gateway> get(String id) {
        return jdbc.query("SELECT " + COLS + " FROM data_gateways WHERE id = ?", (rs, i) -> map(rs), id).stream().findFirst();
    }

    public Optional<Gateway> byToken(String token) {
        return jdbc.query("SELECT " + COLS + " FROM data_gateways WHERE token_hash = ?", (rs, i) -> map(rs), hash(token)).stream().findFirst();
    }

    public List<Gateway> listFor(String ownerId) {
        return jdbc.query("SELECT " + COLS + " FROM data_gateways WHERE owner_id = ? ORDER BY created_at DESC", (rs, i) -> map(rs), ownerId);
    }

    public void touch(String id, String version, String hostInfo, String publicKey, String now) {
        jdbc.update("UPDATE data_gateways SET last_seen_at = ?, version = COALESCE(?, version), host_info = COALESCE(?, host_info), "
                + "public_key = COALESCE(?, public_key) WHERE id = ?", now, version, hostInfo, publicKey, id);
    }

    public void rename(String id, String name) {
        jdbc.update("UPDATE data_gateways SET name = ? WHERE id = ?", name, id);
    }

    public void revoke(String id) {
        jdbc.update("UPDATE data_gateways SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL", Ids.now(), id);
    }

    public boolean delete(String id) {
        return jdbc.update("DELETE FROM data_gateways WHERE id = ?", id) > 0;
    }

    /** Cuántas conexiones usan el gateway (config_json con su id). */
    public int connectionsUsing(String id) {
        Integer n = jdbc.queryForObject("SELECT COUNT(*) FROM data_connections WHERE config_json LIKE ?", Integer.class,
                "%\"gatewayId\":\"" + id.replaceAll("[^A-Za-z0-9_-]", "") + "\"%");
        return n == null ? 0 : n;
    }
}
