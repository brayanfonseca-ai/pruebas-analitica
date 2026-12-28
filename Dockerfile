# PROTHEO · imagen de la aplicación (backend Spring Boot + frontend estático).
#
# Etapa 1: compila el backend con Maven (Java 21).
# Etapa 2: solo el JRE, el .jar y el frontend. Los metadatos viven en PostgreSQL (servicio «postgres»);
#          los CSV de las tablas cargadas, en /data, que se monta como volumen.

FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /src
# Primero solo el pom: las dependencias quedan en caché y no se bajan en cada cambio de código.
COPY backend-springboot/pom.xml .
RUN mvn -q -B dependency:go-offline
COPY backend-springboot/src ./src
RUN mvn -q -B -DskipTests package && cp target/*.jar /src/app.jar

FROM eclipse-temurin:21-jre
LABEL org.opencontainers.image.title="PROTHEO" org.opencontainers.image.description="Plataforma de analítica PROTHEO"

# Usuario sin privilegios.
RUN groupadd --system app && useradd --system --gid app --create-home --home-dir /home/app app \
    && mkdir -p /app /data && chown -R app:app /app /data
WORKDIR /app

COPY --from=build --chown=app:app /src/app.jar /app/app.jar
COPY --chown=app:app frontend /app/frontend
# Agente gateway para descargarlo desde Conexiones → Gateways (sin node_modules, token, claves ni registros: .dockerignore).
COPY --chown=app:app gateway /app/gateway

ENV DATASENSE_DATA_DIR=/data \
    DATASENSE_FRONTEND_DIR=/app/frontend \
    JAVA_OPTS="-XX:MaxRAMPercentage=75 -Dfile.encoding=UTF-8 -Duser.timezone=America/Bogota"

USER app
VOLUME ["/data"]
EXPOSE 8080
ENTRYPOINT ["sh", "-c", "exec java $JAVA_OPTS -jar /app/app.jar"]
