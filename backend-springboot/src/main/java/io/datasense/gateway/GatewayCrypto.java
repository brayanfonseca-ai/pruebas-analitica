package io.datasense.gateway;

import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.OAEPParameterSpec;
import javax.crypto.spec.PSource;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.PublicKey;
import java.security.SecureRandom;
import java.security.spec.MGF1ParameterSpec;
import java.security.spec.X509EncodedKeySpec;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Cifrado híbrido de los secretos que viajan hacia un gateway: una clave AES-256-GCM aleatoria cifra el contenido y se
 * envuelve con la clave pública RSA (OAEP, SHA-256) que el gateway generó y guarda solo él. Aunque el canal HTTPS lo
 * terminara un proxy intermedio, únicamente el gateway puede abrir la contraseña de la base de datos.
 */
final class GatewayCrypto {

    private static final SecureRandom RANDOM = new SecureRandom();

    private GatewayCrypto() {}

    static PublicKey parsePublicKey(String pem) throws Exception {
        String b64 = pem.replaceAll("-----[A-Z ]+-----", "").replaceAll("\\s", "");
        return KeyFactory.getInstance("RSA").generatePublic(new X509EncodedKeySpec(Base64.getDecoder().decode(b64)));
    }

    /** Sobre {alg, ek, iv, ct} (todo en base64) que solo abre el dueño de la clave privada. */
    static Map<String, Object> seal(String publicKeyPem, String plain) throws Exception {
        byte[] aes = new byte[32];
        byte[] iv = new byte[12];
        RANDOM.nextBytes(aes);
        RANDOM.nextBytes(iv);
        Cipher gcm = Cipher.getInstance("AES/GCM/NoPadding");
        gcm.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(aes, "AES"), new GCMParameterSpec(128, iv));
        byte[] ct = gcm.doFinal(plain.getBytes(StandardCharsets.UTF_8));
        Cipher rsa = Cipher.getInstance("RSA/ECB/OAEPPadding");
        rsa.init(Cipher.ENCRYPT_MODE, parsePublicKey(publicKeyPem),
                new OAEPParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA256, PSource.PSpecified.DEFAULT));
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("alg", "RSA-OAEP-256+A256GCM");
        out.put("ek", Base64.getEncoder().encodeToString(rsa.doFinal(aes)));
        out.put("iv", Base64.getEncoder().encodeToString(iv));
        out.put("ct", Base64.getEncoder().encodeToString(ct));
        return out;
    }
}
